import express, { type Router } from "express";
import { z } from "zod";
import { analyzePerformance, getExerciseHistory, getTrainingOverview } from "../core/analytics.js";
import {
  exportMeasurementsToHevyCsv,
  exportWorkoutsToHevyCsv,
  importHevyCsvData,
} from "../core/hevy-csv.js";
import type { AppDatabase } from "../db/database.js";

export function createApiRouter(db: AppDatabase): Router {
  const router = express.Router();

  router.get("/bootstrap", (_req, res) => {
    const exercises = db.listExercises({ includeArchived: false });
    const routines = db.listRoutines(false);
    const recentWorkouts = db.listWorkouts({ limit: 50 });
    const lastSetsByExercise = db.getLastPerformedSetsByExerciseIds();
    const measurements = db.listMeasurements(50);
    const profile = db.getAthleteProfile();
    const overview = getTrainingOverview(db);

    res.json({
      exercises,
      routines,
      recentWorkouts,
      lastSetsByExercise,
      measurements,
      latestMeasurement: measurements[0] || null,
      profile,
      overview,
    });
  });

  router.get("/exercises", (req, res) => {
    const query = typeof req.query.q === "string" ? req.query.q : undefined;
    const primaryMuscle = typeof req.query.muscle === "string" ? req.query.muscle : undefined;
    const includeArchived = req.query.archived === "1";
    res.json({ exercises: db.listExercises({ query, primaryMuscle, includeArchived }) });
  });

  router.post("/exercises", (req, res) => {
    try {
      const body = z
        .object({
          id: z.string().optional(),
          title: z.string().min(1),
          category: z
            .enum([
              "weight_reps",
              "bodyweight_reps",
              "weighted_bodyweight",
              "assisted_bodyweight",
              "duration",
              "distance_duration",
            ])
            .optional(),
          primaryMuscle: z
            .enum([
              "chest",
              "back",
              "shoulders",
              "biceps",
              "triceps",
              "forearms",
              "quadriceps",
              "hamstrings",
              "glutes",
              "calves",
              "abs",
              "cardio",
              "full_body",
            ])
            .optional(),
          secondaryMuscles: z.array(z.string()).optional(),
          equipment: z
            .enum([
              "barbell",
              "dumbbell",
              "cable",
              "machine",
              "bodyweight",
              "kettlebell",
              "band",
              "cardio_machine",
              "other",
            ])
            .optional(),
          defaultRestSeconds: z.number().int().min(0).max(600).optional(),
          notes: z.string().optional(),
        })
        .parse(req.body);

      const exercise = db.upsertExercise({
        ...body,
        secondaryMuscles: body.secondaryMuscles as never,
      });
      res.status(201).json({ exercise });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Erro ao salvar exercício" });
    }
  });

  router.get("/exercises/:id/history", (req, res) => {
    try {
      const limit = Number(req.query.limit || 30);
      res.json(getExerciseHistory(db, req.params.id, limit));
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : "Exercício não encontrado" });
    }
  });

  router.get("/routines", (_req, res) => {
    res.json({ routines: db.listRoutines(false) });
  });

  const routineSchema = z.object({
    id: z.string().optional(),
    title: z.string().min(1),
    folder: z.string().optional(),
    notes: z.string().optional(),
    sortOrder: z.number().int().optional(),
    archived: z.boolean().optional(),
    exercises: z.array(
      z.object({
        exerciseId: z.string().optional(),
        exerciseTitle: z.string().optional(),
        supersetId: z.string().nullable().optional(),
        restSeconds: z.number().int().min(0).max(600).optional(),
        notes: z.string().optional(),
        sets: z.array(
          z.object({
            setType: z.enum(["normal", "warmup", "dropset", "failure"]).optional(),
            targetWeightKg: z.number().nullable().optional(),
            targetReps: z.number().int().nullable().optional(),
            targetRepsMin: z.number().int().nullable().optional(),
            targetRepsMax: z.number().int().nullable().optional(),
            targetDistanceKm: z.number().nullable().optional(),
            targetDurationSeconds: z.number().int().nullable().optional(),
            targetRpe: z.number().nullable().optional(),
          })
        ),
      })
    ),
  });

  router.post("/routines", (req, res) => {
    try {
      const parsed = routineSchema.parse(req.body);
      const routine = db.saveRoutine(parsed);
      res.status(201).json({ routine });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Erro ao criar rotina" });
    }
  });

  router.put("/routines/:id", (req, res) => {
    try {
      const parsed = routineSchema.parse({ ...req.body, id: req.params.id });
      const routine = db.saveRoutine(parsed);
      res.json({ routine });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Erro ao atualizar rotina" });
    }
  });

  router.delete("/routines/:id", (req, res) => {
    const ok = db.deleteRoutine(req.params.id, req.query.archive === "1");
    if (!ok) {
      res.status(404).json({ error: "Rotina não encontrada" });
      return;
    }
    res.json({ deleted: true });
  });

  router.get("/workouts", (req, res) => {
    const limit = Number(req.query.limit || 50);
    const from = typeof req.query.from === "string" ? req.query.from : undefined;
    const to = typeof req.query.to === "string" ? req.query.to : undefined;
    res.json({ workouts: db.listWorkouts({ from, to, limit }) });
  });

  router.get("/workouts/:id", (req, res) => {
    const workout = db.getWorkoutById(req.params.id);
    if (!workout) {
      res.status(404).json({ error: "Treino não encontrado" });
      return;
    }
    res.json({ workout });
  });

  router.post("/workouts", (req, res) => {
    try {
      const parsed = z
        .object({
          id: z.string().optional(),
          clientId: z.string().nullable().optional(),
          routineId: z.string().nullable().optional(),
          title: z.string().min(1),
          startTime: z.string().min(1),
          endTime: z.string().min(1),
          durationSeconds: z.number().int().min(0).optional(),
          description: z.string().optional(),
          exercises: z.array(
            z.object({
              exerciseId: z.string().optional(),
              exerciseTitle: z.string().optional(),
              supersetId: z.string().nullable().optional(),
              notes: z.string().optional(),
              sets: z.array(
                z.object({
                  setType: z.enum(["normal", "warmup", "dropset", "failure"]).optional(),
                  weightKg: z.number().nullable().optional(),
                  reps: z.number().int().nullable().optional(),
                  distanceKm: z.number().nullable().optional(),
                  durationSeconds: z.number().int().nullable().optional(),
                  rpe: z.number().nullable().optional(),
                })
              ),
            })
          ),
        })
        .parse(req.body);

      const saved = db.saveWorkout({ ...parsed, source: "pwa" });
      db.addAuditLog("pwa", "save_workout", "ok", saved.workout.title);
      res.status(saved.created ? 201 : 200).json(saved);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Erro ao salvar treino" });
    }
  });

  router.delete("/workouts/:id", (req, res) => {
    const ok = db.deleteWorkout(req.params.id);
    if (!ok) {
      res.status(404).json({ error: "Treino não encontrado" });
      return;
    }
    res.json({ deleted: true });
  });

  router.get("/analytics", (req, res) => {
    const days = Number(req.query.days || 30);
    res.json(analyzePerformance(db, days));
  });

  router.get("/measurements", (req, res) => {
    const limit = Number(req.query.limit || 100);
    res.json({ measurements: db.listMeasurements(limit) });
  });

  router.post("/measurements", (req, res) => {
    try {
      const parsed = z
        .object({
          measuredAt: z.string().min(1),
          weightKg: z.number().nullable().optional(),
          fatPercent: z.number().nullable().optional(),
          neckCm: z.number().nullable().optional(),
          shoulderCm: z.number().nullable().optional(),
          chestCm: z.number().nullable().optional(),
          leftBicepCm: z.number().nullable().optional(),
          rightBicepCm: z.number().nullable().optional(),
          leftForearmCm: z.number().nullable().optional(),
          rightForearmCm: z.number().nullable().optional(),
          abdomenCm: z.number().nullable().optional(),
          waistCm: z.number().nullable().optional(),
          hipsCm: z.number().nullable().optional(),
          leftThighCm: z.number().nullable().optional(),
          rightThighCm: z.number().nullable().optional(),
          leftCalfCm: z.number().nullable().optional(),
          rightCalfCm: z.number().nullable().optional(),
          notes: z.string().optional(),
        })
        .parse(req.body);
      res.status(201).json(db.upsertMeasurement(parsed));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Erro ao registrar medida" });
    }
  });

  router.delete("/measurements/:id", (req, res) => {
    const ok = db.deleteMeasurement(req.params.id);
    if (!ok) {
      res.status(404).json({ error: "Medida não encontrada" });
      return;
    }
    res.json({ deleted: true });
  });

  router.get("/profile", (_req, res) => {
    res.json({ profile: db.getAthleteProfile() });
  });

  router.put("/profile", (req, res) => {
    try {
      const parsed = z
        .object({
          goal: z.string().optional(),
          weeklyDays: z.number().int().min(1).max(14).nullable().optional(),
          sessionMinutes: z.number().int().min(10).max(240).nullable().optional(),
          injuriesRestrictions: z.string().optional(),
          availableEquipment: z.string().optional(),
          coachNotes: z.string().optional(),
        })
        .parse(req.body);
      res.json({ profile: db.updateAthleteProfile(parsed) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Erro ao atualizar perfil" });
    }
  });

  router.post("/import/hevy", (req, res) => {
    try {
      const parsed = z
        .object({
          workoutsCsv: z.string().optional(),
          measurementsCsv: z.string().optional(),
          rebuildRoutines: z.boolean().optional(),
        })
        .parse(req.body);
      const summary = importHevyCsvData(db, parsed);
      db.addAuditLog("pwa", "import_hevy", "ok", `${summary.workoutsCreated} novos`);
      res.json({ ok: true, summary });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Erro ao importar CSV" });
    }
  });

  router.get("/export/workouts.csv", (_req, res) => {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="workout_data.csv"');
    res.send(exportWorkoutsToHevyCsv(db));
  });

  router.get("/export/measurements.csv", (_req, res) => {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="measurement_data.csv"');
    res.send(exportMeasurementsToHevyCsv(db));
  });

  return router;
}
