import type { AppDatabase, SaveWorkoutInput } from "../db/database.js";
import type { SetType } from "../types.js";

const MONTHS_MAP: Record<string, number> = {
  jan: 1,
  fev: 2,
  feb: 2,
  mar: 3,
  abr: 4,
  apr: 4,
  mai: 5,
  may: 5,
  jun: 6,
  jul: 7,
  ago: 8,
  aug: 8,
  set: 9,
  sep: 9,
  out: 10,
  oct: 10,
  nov: 11,
  dez: 12,
  dec: 12,
};

const PT_MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

/**
 * Parses an RFC-4180 CSV string into rows of string arrays.
 */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (clean[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

/**
 * Parses Hevy date formats such as "30 Jan 2026, 18:36" or "26 Dez 2025, 19:16"
 * into normalized ISO local string "YYYY-MM-DDTHH:mm:ss".
 */
export function parseHevyDate(raw: string): string {
  const s = raw.trim();
  if (!s) throw new Error("Data vazia no CSV.");

  // Already ISO-like
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      return formatIsoLocalFromDate(d);
    }
    return s.length === 10 ? `${s}T00:00:00` : s;
  }

  const m = s.match(/^(\d{1,2})\s+([A-Za-zÀ-ÿ]{3,})\s+(\d{4})(?:,?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) {
    const parsed = new Date(s);
    if (!Number.isNaN(parsed.getTime())) {
      return formatIsoLocalFromDate(parsed);
    }
    throw new Error(`Formato de data inválido no CSV do Hevy: "${raw}"`);
  }

  const day = Number(m[1]);
  const monthKey = m[2].slice(0, 3).toLowerCase();
  const month = MONTHS_MAP[monthKey];
  if (!month) {
    throw new Error(`Mês não reconhecido na data: "${raw}"`);
  }
  const year = Number(m[3]);
  const hour = Number(m[4] || 0);
  const minute = Number(m[5] || 0);
  const second = Number(m[6] || 0);

  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`;
}

function formatIsoLocalFromDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

export function formatHevyDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (m) {
    const year = Number(m[1]);
    const monthIdx = Number(m[2]) - 1;
    const day = Number(m[3]);
    return `${day} ${PT_MONTHS[monthIdx] || "Jan"} ${year}, ${m[4]}:${m[5]}`;
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getDate()} ${PT_MONTHS[d.getMonth()]} ${d.getFullYear()}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function parseOptionalNum(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim().replace(",", ".");
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function normalizeSetType(raw: string | undefined): SetType {
  const v = (raw || "normal").trim().toLowerCase();
  if (v === "warmup" || v === "dropset" || v === "failure") return v;
  return "normal";
}

function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function csvQuoted(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? "" : String(value);
  return `"${str.replace(/"/g, '""')}"`;
}

export interface HevyImportSummary {
  workoutsCreated: number;
  workoutsUpdated: number;
  setsImported: number;
  routinesCreatedOrUpdated: string[];
  measurementsCreated: number;
  measurementsUpdated: number;
}

export function importHevyCsvData(
  db: AppDatabase,
  options: {
    workoutsCsv?: string;
    measurementsCsv?: string;
    rebuildRoutines?: boolean;
  }
): HevyImportSummary {
  const summary: HevyImportSummary = {
    workoutsCreated: 0,
    workoutsUpdated: 0,
    setsImported: 0,
    routinesCreatedOrUpdated: [],
    measurementsCreated: 0,
    measurementsUpdated: 0,
  };

  if (options.workoutsCsv?.trim()) {
    const rows = parseCsv(options.workoutsCsv);
    if (rows.length < 2) {
      throw new Error("CSV de treinos vazio ou sem cabeçalho.");
    }
    const headers = rows[0].map((h) => h.trim());
    const idx = (name: string) => headers.indexOf(name);

    const iTitle = idx("title");
    const iStart = idx("start_time");
    const iEnd = idx("end_time");
    const iDesc = idx("description");
    const iExTitle = idx("exercise_title");
    const iSuperset = idx("superset_id");
    const iExNotes = idx("exercise_notes");
    const iSetType = idx("set_type");
    const iWeight = idx("weight_kg");
    const iReps = idx("reps");
    const iDist = idx("distance_km");
    const iDur = idx("duration_seconds");
    const iRpe = idx("rpe");

    if (iTitle === -1 || iStart === -1 || iExTitle === -1) {
      throw new Error("Cabeçalho inválido para workout_data.csv do Hevy.");
    }

    const grouped = new Map<string, SaveWorkoutInput>();

    for (let r = 1; r < rows.length; r++) {
      const cols = rows[r];
      const title = (cols[iTitle] || "Treino").trim();
      const startIso = parseHevyDate(cols[iStart] || "");
      const endIso = iEnd !== -1 && cols[iEnd]?.trim() ? parseHevyDate(cols[iEnd]) : startIso;
      const clientId = `hevy:${startIso}:${title}`;

      let workout = grouped.get(clientId);
      if (!workout) {
        workout = {
          clientId,
          title,
          startTime: startIso,
          endTime: endIso,
          description: iDesc !== -1 ? (cols[iDesc] || "").trim() : "",
          source: "hevy_import",
          exercises: [],
        };
        grouped.set(clientId, workout);
      }

      const exTitle = (cols[iExTitle] || "").trim();
      if (!exTitle) continue;
      const supersetId = iSuperset !== -1 && cols[iSuperset]?.trim() ? cols[iSuperset].trim() : null;
      const exNotes = iExNotes !== -1 ? (cols[iExNotes] || "").trim() : "";

      const lastEx = workout.exercises[workout.exercises.length - 1];
      let targetEx =
        lastEx &&
        lastEx.exerciseTitle?.toLowerCase() === exTitle.toLowerCase() &&
        (lastEx.supersetId ?? null) === supersetId
          ? lastEx
          : undefined;

      if (!targetEx) {
        targetEx = {
          exerciseTitle: exTitle,
          supersetId,
          notes: exNotes,
          sets: [],
        };
        workout.exercises.push(targetEx);
      } else if (!targetEx.notes && exNotes) {
        targetEx.notes = exNotes;
      }

      targetEx.sets.push({
        setType: normalizeSetType(iSetType !== -1 ? cols[iSetType] : undefined),
        weightKg: iWeight !== -1 ? parseOptionalNum(cols[iWeight]) : null,
        reps: iReps !== -1 ? parseOptionalNum(cols[iReps]) : null,
        distanceKm: iDist !== -1 ? parseOptionalNum(cols[iDist]) : null,
        durationSeconds: iDur !== -1 ? parseOptionalNum(cols[iDur]) : null,
        rpe: iRpe !== -1 ? parseOptionalNum(cols[iRpe]) : null,
      });
      summary.setsImported++;
    }

    const latestWorkoutByTitle = new Map<string, { startTime: string; workoutId: string }>();

    for (const workoutInput of grouped.values()) {
      const saved = db.saveWorkout(workoutInput);
      if (saved.created) summary.workoutsCreated++;
      else summary.workoutsUpdated++;

      const prev = latestWorkoutByTitle.get(saved.workout.title);
      if (!prev || saved.workout.startTime > prev.startTime) {
        latestWorkoutByTitle.set(saved.workout.title, {
          startTime: saved.workout.startTime,
          workoutId: saved.workout.id,
        });
      }
    }

    const shouldRebuildRoutines = options.rebuildRoutines ?? true;
    if (shouldRebuildRoutines) {
      const sortedTitles = [...latestWorkoutByTitle.keys()].sort((a, b) => a.localeCompare(b));
      sortedTitles.forEach((title, idx) => {
        const existingRoutine = db.getRoutineByTitle(title);
        if (existingRoutine) return;

        // Find the most recent workout for this title with >= 4 exercises, fallback to latest
        const candidates = db
          .listWorkouts({ limit: 100 })
          .filter((w) => w.title.toLowerCase() === title.toLowerCase());
        const templateWorkout =
          candidates.find((w) => w.exercises.length >= 4) || candidates[0];
        if (!templateWorkout) return;

        const savedRoutine = db.saveRoutine({
          title,
          folder: "Importadas do Hevy",
          notes: `Gerada automaticamente a partir do treino de ${formatHevyDate(templateWorkout.startTime)}.`,
          sortOrder: idx,
          exercises: templateWorkout.exercises.map((ex) => ({
            exerciseId: ex.exerciseId,
            supersetId: ex.supersetId,
            notes: ex.notes,
            sets: ex.sets.map((s) => ({
              setType: s.setType,
              targetWeightKg: s.weightKg,
              targetReps: s.reps,
              targetDistanceKm: s.distanceKm,
              targetDurationSeconds: s.durationSeconds,
              targetRpe: s.rpe,
            })),
          })),
        });
        summary.routinesCreatedOrUpdated.push(savedRoutine.title);
      });
    }
  }

  if (options.measurementsCsv?.trim()) {
    const rows = parseCsv(options.measurementsCsv);
    if (rows.length < 2) {
      throw new Error("CSV de medidas vazio ou sem cabeçalho.");
    }
    const headers = rows[0].map((h) => h.trim());
    const idx = (name: string) => headers.indexOf(name);
    const iDate = idx("date");
    if (iDate === -1) {
      throw new Error("Cabeçalho inválido para measurement_data.csv do Hevy.");
    }

    for (let r = 1; r < rows.length; r++) {
      const cols = rows[r];
      const rawDate = cols[iDate];
      if (!rawDate?.trim()) continue;
      const measuredAt = parseHevyDate(rawDate);
      const getNum = (col: string) => {
        const c = idx(col);
        return c !== -1 ? parseOptionalNum(cols[c]) : null;
      };

      const res = db.upsertMeasurement({
        measuredAt,
        weightKg: getNum("weight_kg"),
        fatPercent: getNum("fat_percent"),
        neckCm: getNum("neck_cm"),
        shoulderCm: getNum("shoulder_cm"),
        chestCm: getNum("chest_cm"),
        leftBicepCm: getNum("left_bicep_cm"),
        rightBicepCm: getNum("right_bicep_cm"),
        leftForearmCm: getNum("left_forearm_cm"),
        rightForearmCm: getNum("right_forearm_cm"),
        abdomenCm: getNum("abdomen_cm"),
        waistCm: getNum("waist_cm"),
        hipsCm: getNum("hips_cm"),
        leftThighCm: getNum("left_thigh_cm"),
        rightThighCm: getNum("right_thigh_cm"),
        leftCalfCm: getNum("left_calf_cm"),
        rightCalfCm: getNum("right_calf_cm"),
      });
      if (res.created) summary.measurementsCreated++;
      else summary.measurementsUpdated++;
    }
  }

  return summary;
}

export function exportWorkoutsToHevyCsv(db: AppDatabase): string {
  const header =
    '"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_kg","reps","distance_km","duration_seconds","rpe"';
  const lines = [header];
  const workouts = db.listWorkouts({ limit: 500 });

  for (const w of workouts) {
    const start = formatHevyDate(w.startTime);
    const end = formatHevyDate(w.endTime);
    for (const ex of w.exercises) {
      for (const s of ex.sets) {
        lines.push(
          [
            csvQuoted(w.title),
            csvQuoted(start),
            csvQuoted(end),
            csvQuoted(w.description),
            csvQuoted(ex.exerciseTitle),
            csvEscape(ex.supersetId),
            csvQuoted(ex.notes),
            String(s.setIndex),
            csvQuoted(s.setType),
            csvEscape(s.weightKg),
            csvEscape(s.reps),
            csvEscape(s.distanceKm),
            csvEscape(s.durationSeconds),
            csvEscape(s.rpe),
          ].join(",")
        );
      }
    }
  }
  return lines.join("\n");
}

export function exportMeasurementsToHevyCsv(db: AppDatabase): string {
  const header =
    '"date","weight_kg","fat_percent","neck_cm","shoulder_cm","chest_cm","left_bicep_cm","right_bicep_cm","left_forearm_cm","right_forearm_cm","abdomen_cm","waist_cm","hips_cm","left_thigh_cm","right_thigh_cm","left_calf_cm","right_calf_cm"';
  const lines = [header];
  const rows = db.listMeasurements(500);
  for (const m of rows) {
    lines.push(
      [
        csvQuoted(formatHevyDate(m.measuredAt)),
        csvEscape(m.weightKg),
        csvEscape(m.fatPercent),
        csvEscape(m.neckCm),
        csvEscape(m.shoulderCm),
        csvEscape(m.chestCm),
        csvEscape(m.leftBicepCm),
        csvEscape(m.rightBicepCm),
        csvEscape(m.leftForearmCm),
        csvEscape(m.rightForearmCm),
        csvEscape(m.abdomenCm),
        csvEscape(m.waistCm),
        csvEscape(m.hipsCm),
        csvEscape(m.leftThighCm),
        csvEscape(m.rightThighCm),
        csvEscape(m.leftCalfCm),
        csvEscape(m.rightCalfCm),
      ].join(",")
    );
  }
  return lines.join("\n");
}
