import type { AppDatabase } from "../db/database.js";
import type { ExerciseRecord, MuscleGroup, WorkoutRecord } from "../types.js";

export function estimate1Rm(weightKg: number | null, reps: number | null): number | null {
  if (weightKg === null || weightKg <= 0 || reps === null || reps <= 0) return null;
  if (reps === 1) return Math.round(weightKg * 10) / 10;
  if (reps > 15) return Math.round(weightKg * (1 + 15 / 30) * 10) / 10;
  return Math.round(weightKg * (1 + reps / 30) * 10) / 10;
}

function classifyWeeklyVolume(setsPerWeek: number): "baixo" | "moderado" | "ótimo" | "alto" {
  if (setsPerWeek < 6) return "baixo";
  if (setsPerWeek < 12) return "moderado";
  if (setsPerWeek <= 20) return "ótimo";
  return "alto";
}

function getLatestReferenceDate(workouts: WorkoutRecord[]): Date {
  if (workouts.length === 0) return new Date();
  const latestMs = Date.parse(workouts[0].startTime);
  const nowMs = Date.now();
  // If all historical workouts are older than now, anchor relative windows to now,
  // but also expose all-time / recent window cleanly.
  return new Date(Math.max(nowMs, Number.isFinite(latestMs) ? latestMs : nowMs));
}

export interface MuscleVolumeSummary {
  muscle: MuscleGroup;
  totalEffectiveSets: number;
  weeklyEffectiveSets: number;
  status: "baixo" | "moderado" | "ótimo" | "alto";
}

export interface ExercisePrSummary {
  exerciseId: string;
  exerciseTitle: string;
  primaryMuscle: MuscleGroup;
  sessionsCount: number;
  maxWeightKg: number | null;
  maxEstimated1Rm: number | null;
  maxSetVolumeKg: number | null;
  maxSessionVolumeKg: number | null;
  maxDistanceKm: number | null;
  maxDurationSeconds: number | null;
  lastPerformedAt: string;
}

export interface PainOrHealthAlert {
  workoutId: string;
  workoutTitle: string;
  date: string;
  exerciseTitle: string;
  note: string;
}

export interface PerformanceReport {
  periodDays: number;
  fromDate: string;
  toDate: string;
  totalWorkouts: number;
  workoutsPerWeek: number;
  totalDurationMinutes: number;
  avgDurationMinutes: number;
  totalVolumeKg: number;
  totalWorkingSets: number;
  cardioSummary: {
    sessions: number;
    totalMinutes: number;
    totalDistanceKm: number;
  };
  muscleVolume: MuscleVolumeSummary[];
  plateauCandidates: Array<{
    exerciseId: string;
    exerciseTitle: string;
    sessionsInPeriod: number;
    latestBest1Rm: number | null;
    previousBest1Rm: number | null;
    note: string;
  }>;
  painAlerts: PainOrHealthAlert[];
  exercisePrs: ExercisePrSummary[];
}

const PAIN_REGEX = /\b(dor|doendo|desconforto|fisgada|les[aã]o|incomodo|inc[oô]modo|pain|ache|sore|hurt)\b/i;

export function analyzePerformance(db: AppDatabase, days = 30): PerformanceReport {
  const safeDays = Math.min(Math.max(days, 1), 3650);
  const allWorkouts = db.listWorkouts({ limit: 500 });
  const refDate = getLatestReferenceDate(allWorkouts);
  const fromDateObj = new Date(refDate.getTime() - safeDays * 24 * 60 * 60 * 1000);
  const fromIso = fromDateObj.toISOString().slice(0, 19);
  const toIso = refDate.toISOString().slice(0, 19);

  const workouts = allWorkouts.filter((w) => w.startTime >= fromIso);
  const exercisesById = new Map<string, ExerciseRecord>(
    db.listExercises({ includeArchived: true }).map((e) => [e.id, e])
  );

  const weeks = Math.max(safeDays / 7, 1);
  let totalDurationSeconds = 0;
  let totalVolumeKg = 0;
  let totalWorkingSets = 0;
  let cardioSessions = 0;
  let cardioSeconds = 0;
  let cardioKm = 0;

  const muscleMap = new Map<MuscleGroup, number>();
  const painAlerts: PainOrHealthAlert[] = [];
  const prMap = new Map<string, ExercisePrSummary>();
  const exerciseTimeline = new Map<
    string,
    Array<{ date: string; best1Rm: number | null; volumeKg: number }>
  >();

  for (const w of workouts) {
    totalDurationSeconds += w.durationSeconds || 0;
    let workoutHadCardio = false;

    if (w.description && PAIN_REGEX.test(w.description)) {
      painAlerts.push({
        workoutId: w.id,
        workoutTitle: w.title,
        date: w.startTime,
        exerciseTitle: "(Geral)",
        note: w.description,
      });
    }

    for (const ex of w.exercises) {
      const meta = exercisesById.get(ex.exerciseId);
      const primary = meta?.primaryMuscle ?? ex.primaryMuscle;
      const secondary = meta?.secondaryMuscles ?? [];

      if (ex.notes && PAIN_REGEX.test(ex.notes)) {
        painAlerts.push({
          workoutId: w.id,
          workoutTitle: w.title,
          date: w.startTime,
          exerciseTitle: ex.exerciseTitle,
          note: ex.notes,
        });
      }

      let exSessionVol = 0;
      let exWorkingSets = 0;
      let exBest1Rm: number | null = null;

      let pr = prMap.get(ex.exerciseId);
      if (!pr) {
        pr = {
          exerciseId: ex.exerciseId,
          exerciseTitle: ex.exerciseTitle,
          primaryMuscle: primary,
          sessionsCount: 0,
          maxWeightKg: null,
          maxEstimated1Rm: null,
          maxSetVolumeKg: null,
          maxSessionVolumeKg: null,
          maxDistanceKm: null,
          maxDurationSeconds: null,
          lastPerformedAt: w.startTime,
        };
        prMap.set(ex.exerciseId, pr);
      }
      pr.sessionsCount += 1;
      if (w.startTime > pr.lastPerformedAt) pr.lastPerformedAt = w.startTime;

      for (const s of ex.sets) {
        if (primary === "cardio" || ex.category === "distance_duration") {
          workoutHadCardio = true;
          if (s.durationSeconds) cardioSeconds += s.durationSeconds;
          if (s.distanceKm) cardioKm += s.distanceKm;
        }

        if (s.distanceKm !== null && (pr.maxDistanceKm === null || s.distanceKm > pr.maxDistanceKm)) {
          pr.maxDistanceKm = s.distanceKm;
        }
        if (
          s.durationSeconds !== null &&
          (pr.maxDurationSeconds === null || s.durationSeconds > pr.maxDurationSeconds)
        ) {
          pr.maxDurationSeconds = s.durationSeconds;
        }

        if (s.setType === "warmup") continue;

        exWorkingSets++;
        totalWorkingSets++;

        if (s.weightKg !== null && s.reps !== null) {
          const setVol = s.weightKg * s.reps;
          exSessionVol += setVol;
          totalVolumeKg += setVol;
          if (pr.maxWeightKg === null || s.weightKg > pr.maxWeightKg) {
            pr.maxWeightKg = s.weightKg;
          }
          if (pr.maxSetVolumeKg === null || setVol > pr.maxSetVolumeKg) {
            pr.maxSetVolumeKg = Math.round(setVol * 10) / 10;
          }
          const est1Rm = estimate1Rm(s.weightKg, s.reps);
          if (est1Rm !== null) {
            if (exBest1Rm === null || est1Rm > exBest1Rm) exBest1Rm = est1Rm;
            if (pr.maxEstimated1Rm === null || est1Rm > pr.maxEstimated1Rm) {
              pr.maxEstimated1Rm = est1Rm;
            }
          }
        }
      }

      if (exSessionVol > 0 && (pr.maxSessionVolumeKg === null || exSessionVol > pr.maxSessionVolumeKg)) {
        pr.maxSessionVolumeKg = Math.round(exSessionVol * 10) / 10;
      }

      if (exWorkingSets > 0 && primary !== "cardio") {
        muscleMap.set(primary, (muscleMap.get(primary) || 0) + exWorkingSets);
        for (const sec of secondary) {
          if (sec !== "cardio") {
            muscleMap.set(sec, (muscleMap.get(sec) || 0) + exWorkingSets * 0.5);
          }
        }
      }

      const tl = exerciseTimeline.get(ex.exerciseId) || [];
      tl.push({ date: w.startTime, best1Rm: exBest1Rm, volumeKg: exSessionVol });
      exerciseTimeline.set(ex.exerciseId, tl);
    }

    if (workoutHadCardio) cardioSessions++;
  }

  const muscleVolume: MuscleVolumeSummary[] = [...muscleMap.entries()]
    .map(([muscle, totalSets]) => {
      const weekly = Math.round((totalSets / weeks) * 10) / 10;
      return {
        muscle,
        totalEffectiveSets: Math.round(totalSets * 10) / 10,
        weeklyEffectiveSets: weekly,
        status: classifyWeeklyVolume(weekly),
      };
    })
    .sort((a, b) => b.weeklyEffectiveSets - a.weeklyEffectiveSets);

  const plateauCandidates: PerformanceReport["plateauCandidates"] = [];
  for (const [exId, points] of exerciseTimeline.entries()) {
    const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
    const with1Rm = sorted.filter((p) => p.best1Rm !== null);
    if (with1Rm.length < 3) continue;
    const latest = with1Rm[with1Rm.length - 1];
    const prevMax = Math.max(...with1Rm.slice(0, -1).map((p) => p.best1Rm!));
    if (latest.best1Rm !== null && latest.best1Rm <= prevMax) {
      const pr = prMap.get(exId);
      plateauCandidates.push({
        exerciseId: exId,
        exerciseTitle: pr?.exerciseTitle || exId,
        sessionsInPeriod: sorted.length,
        latestBest1Rm: latest.best1Rm,
        previousBest1Rm: prevMax,
        note: `Último 1RM estimado (${latest.best1Rm}kg) não superou o pico anterior (${prevMax}kg) nas últimas ${sorted.length} sessões.`,
      });
    }
  }

  const totalWorkouts = workouts.length;
  const totalDurationMinutes = Math.round(totalDurationSeconds / 60);

  return {
    periodDays: safeDays,
    fromDate: fromIso,
    toDate: toIso,
    totalWorkouts,
    workoutsPerWeek: Math.round((totalWorkouts / weeks) * 10) / 10,
    totalDurationMinutes,
    avgDurationMinutes: totalWorkouts > 0 ? Math.round(totalDurationMinutes / totalWorkouts) : 0,
    totalVolumeKg: Math.round(totalVolumeKg * 10) / 10,
    totalWorkingSets,
    cardioSummary: {
      sessions: cardioSessions,
      totalMinutes: Math.round(cardioSeconds / 60),
      totalDistanceKm: Math.round(cardioKm * 100) / 100,
    },
    muscleVolume,
    plateauCandidates,
    painAlerts,
    exercisePrs: [...prMap.values()].sort((a, b) => b.sessionsCount - a.sessionsCount),
  };
}

export function getExerciseHistory(db: AppDatabase, exerciseIdOrTitle: string, limit = 30) {
  const ex =
    db.getExerciseById(exerciseIdOrTitle) || db.getExerciseByTitle(exerciseIdOrTitle);
  if (!ex) {
    throw new Error(`Exercício não encontrado: "${exerciseIdOrTitle}"`);
  }

  const workouts = db.listWorkouts({ limit: 500 });
  const sessions: Array<{
    workoutId: string;
    workoutTitle: string;
    startTime: string;
    notes: string;
    bestWeightKg: number | null;
    bestEstimated1Rm: number | null;
    totalVolumeKg: number;
    sets: Array<{
      setIndex: number;
      setType: string;
      weightKg: number | null;
      reps: number | null;
      distanceKm: number | null;
      durationSeconds: number | null;
      rpe: number | null;
    }>;
  }> = [];

  let prMaxWeight: number | null = null;
  let prMax1Rm: number | null = null;
  let prMaxVolume: number | null = null;

  for (const w of workouts) {
    const match = w.exercises.find((e) => e.exerciseId === ex.id);
    if (!match) continue;

    let bestWeight: number | null = null;
    let best1Rm: number | null = null;
    let sessionVol = 0;

    for (const s of match.sets) {
      if (s.setType === "warmup") continue;
      if (s.weightKg !== null && (bestWeight === null || s.weightKg > bestWeight)) {
        bestWeight = s.weightKg;
      }
      const est = estimate1Rm(s.weightKg, s.reps);
      if (est !== null && (best1Rm === null || est > best1Rm)) {
        best1Rm = est;
      }
      if (s.weightKg !== null && s.reps !== null) {
        sessionVol += s.weightKg * s.reps;
      }
    }

    if (bestWeight !== null && (prMaxWeight === null || bestWeight > prMaxWeight)) prMaxWeight = bestWeight;
    if (best1Rm !== null && (prMax1Rm === null || best1Rm > prMax1Rm)) prMax1Rm = best1Rm;
    if (sessionVol > 0 && (prMaxVolume === null || sessionVol > prMaxVolume)) {
      prMaxVolume = Math.round(sessionVol * 10) / 10;
    }

    sessions.push({
      workoutId: w.id,
      workoutTitle: w.title,
      startTime: w.startTime,
      notes: match.notes,
      bestWeightKg: bestWeight,
      bestEstimated1Rm: best1Rm,
      totalVolumeKg: Math.round(sessionVol * 10) / 10,
      sets: match.sets,
    });

    if (sessions.length >= limit) break;
  }

  return {
    exercise: ex,
    prs: {
      maxWeightKg: prMaxWeight,
      maxEstimated1Rm: prMax1Rm,
      maxSessionVolumeKg: prMaxVolume,
    },
    sessions,
  };
}

export function getTrainingOverview(db: AppDatabase) {
  const profile = db.getAthleteProfile();
  const routines = db.listRoutines(false);
  const recentWorkouts = db.listWorkouts({ limit: 5 });
  const latestMeasurement = db.listMeasurements(1)[0] || null;
  const performance30d = analyzePerformance(db, 30);
  const performanceAll = analyzePerformance(db, 365);

  return {
    profile,
    activeRoutinesCount: routines.length,
    activeRoutines: routines.map((r) => ({
      id: r.id,
      title: r.title,
      folder: r.folder,
      exercisesCount: r.exercises.length,
      exercises: r.exercises.map((e) => e.exerciseTitle),
    })),
    recentWorkouts: recentWorkouts.map((w) => ({
      id: w.id,
      title: w.title,
      startTime: w.startTime,
      durationMinutes: Math.round(w.durationSeconds / 60),
      exercisesCount: w.exercises.length,
    })),
    latestMeasurement,
    summary30d: {
      totalWorkouts: performance30d.totalWorkouts,
      workoutsPerWeek: performance30d.workoutsPerWeek,
      totalVolumeKg: performance30d.totalVolumeKg,
      muscleVolume: performance30d.muscleVolume,
      painAlerts: performance30d.painAlerts,
    },
    summary365d: {
      totalWorkouts: performanceAll.totalWorkouts,
      totalVolumeKg: performanceAll.totalVolumeKg,
      painAlerts: performanceAll.painAlerts,
    },
  };
}
