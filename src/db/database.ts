import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveEncryptionKey } from "../core/crypto.js";
import { SEED_EXERCISES } from "../core/seed-exercises.js";
import type {
  AthleteProfileRecord,
  EquipmentType,
  ExerciseCategory,
  ExerciseRecord,
  LastPerformedSetSummary,
  MeasurementRecord,
  MuscleGroup,
  RoutineExerciseRecord,
  RoutineRecord,
  SetType,
  WorkoutExerciseRecord,
  WorkoutRecord,
} from "../types.js";

function parseJsonArray<T>(raw: unknown, fallback: T[]): T[] {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function toNumberOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export interface SaveRoutineInput {
  id?: string;
  title: string;
  folder?: string;
  notes?: string;
  sortOrder?: number;
  archived?: boolean;
  exercises: Array<{
    exerciseId?: string;
    exerciseTitle?: string;
    supersetId?: string | null;
    restSeconds?: number;
    notes?: string;
    sets: Array<{
      setType?: SetType;
      targetWeightKg?: number | null;
      targetReps?: number | null;
      targetRepsMin?: number | null;
      targetRepsMax?: number | null;
      targetDistanceKm?: number | null;
      targetDurationSeconds?: number | null;
      targetRpe?: number | null;
    }>;
  }>;
}

export interface SaveWorkoutInput {
  id?: string;
  clientId?: string | null;
  routineId?: string | null;
  title: string;
  startTime: string;
  endTime: string;
  durationSeconds?: number;
  description?: string;
  source?: string;
  exercises: Array<{
    exerciseId?: string;
    exerciseTitle?: string;
    supersetId?: string | null;
    notes?: string;
    sets: Array<{
      setType?: SetType;
      weightKg?: number | null;
      reps?: number | null;
      distanceKm?: number | null;
      durationSeconds?: number | null;
      rpe?: number | null;
    }>;
  }>;
}

export class AppDatabase {
  private db: DatabaseSync;
  readonly encryptionKey: Buffer;

  constructor(databasePath: string, encryptionKey = "") {
    if (databasePath !== ":memory:") {
      fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    }
    this.encryptionKey = resolveEncryptionKey(encryptionKey, databasePath);
    this.db = new DatabaseSync(databasePath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
    this.seedInitialExercises();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS exercises (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'weight_reps',
        primary_muscle TEXT NOT NULL DEFAULT 'full_body',
        secondary_muscles TEXT NOT NULL DEFAULT '[]',
        equipment TEXT NOT NULL DEFAULT 'other',
        default_rest_seconds INTEGER NOT NULL DEFAULT 90,
        notes TEXT NOT NULL DEFAULT '',
        is_custom INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_exercises_title_lower ON exercises(lower(title));

      CREATE TABLE IF NOT EXISTS routines (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        folder TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routine_exercises (
        id TEXT PRIMARY KEY,
        routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
        exercise_id TEXT NOT NULL REFERENCES exercises(id) ON DELETE RESTRICT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        superset_id TEXT,
        rest_seconds INTEGER NOT NULL DEFAULT 90,
        notes TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS routine_sets (
        id TEXT PRIMARY KEY,
        routine_exercise_id TEXT NOT NULL REFERENCES routine_exercises(id) ON DELETE CASCADE,
        set_index INTEGER NOT NULL DEFAULT 0,
        set_type TEXT NOT NULL DEFAULT 'normal',
        target_weight_kg REAL,
        target_reps INTEGER,
        target_reps_min INTEGER,
        target_reps_max INTEGER,
        target_distance_km REAL,
        target_duration_seconds INTEGER,
        target_rpe REAL
      );

      CREATE TABLE IF NOT EXISTS workouts (
        id TEXT PRIMARY KEY,
        client_id TEXT UNIQUE,
        routine_id TEXT,
        title TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        duration_seconds INTEGER NOT NULL DEFAULT 0,
        description TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'pwa',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_workouts_start_time ON workouts(start_time DESC);

      CREATE TABLE IF NOT EXISTS workout_exercises (
        id TEXT PRIMARY KEY,
        workout_id TEXT NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
        exercise_id TEXT NOT NULL REFERENCES exercises(id) ON DELETE RESTRICT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        superset_id TEXT,
        notes TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS workout_sets (
        id TEXT PRIMARY KEY,
        workout_exercise_id TEXT NOT NULL REFERENCES workout_exercises(id) ON DELETE CASCADE,
        set_index INTEGER NOT NULL DEFAULT 0,
        set_type TEXT NOT NULL DEFAULT 'normal',
        weight_kg REAL,
        reps INTEGER,
        distance_km REAL,
        duration_seconds INTEGER,
        rpe REAL
      );

      CREATE TABLE IF NOT EXISTS measurements (
        id TEXT PRIMARY KEY,
        measured_at TEXT NOT NULL UNIQUE,
        weight_kg REAL,
        fat_percent REAL,
        neck_cm REAL,
        shoulder_cm REAL,
        chest_cm REAL,
        left_bicep_cm REAL,
        right_bicep_cm REAL,
        left_forearm_cm REAL,
        right_forearm_cm REAL,
        abdomen_cm REAL,
        waist_cm REAL,
        hips_cm REAL,
        left_thigh_cm REAL,
        right_thigh_cm REAL,
        left_calf_cm REAL,
        right_calf_cm REAL,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS athlete_profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        goal TEXT NOT NULL DEFAULT '',
        weekly_days INTEGER,
        session_minutes INTEGER,
        injuries_restrictions TEXT NOT NULL DEFAULT '',
        available_equipment TEXT NOT NULL DEFAULT '',
        coach_notes TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        action TEXT NOT NULL,
        status TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
    `);

    const existingProfile = this.db.prepare("SELECT id FROM athlete_profile WHERE id = 1").get();
    if (!existingProfile) {
      this.db
        .prepare(
          `INSERT INTO athlete_profile (id, goal, weekly_days, session_minutes, injuries_restrictions, available_equipment, coach_notes, updated_at)
           VALUES (1, '', NULL, NULL, '', '', '', ?)`
        )
        .run(new Date().toISOString());
    }
  }

  private seedInitialExercises(): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO exercises (
        id, title, category, primary_muscle, secondary_muscles, equipment,
        default_rest_seconds, notes, is_custom, archived, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', 0, 0, ?, ?)
    `);

    for (const ex of SEED_EXERCISES) {
      stmt.run(
        crypto.randomUUID(),
        ex.title,
        ex.category,
        ex.primaryMuscle,
        JSON.stringify(ex.secondaryMuscles),
        ex.equipment,
        ex.defaultRestSeconds,
        now,
        now
      );
    }
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  // --- Exercises ---

  private mapExercise(row: Record<string, unknown>): ExerciseRecord {
    return {
      id: String(row.id),
      title: String(row.title),
      category: String(row.category) as ExerciseCategory,
      primaryMuscle: String(row.primary_muscle) as MuscleGroup,
      secondaryMuscles: parseJsonArray<MuscleGroup>(row.secondary_muscles, []),
      equipment: String(row.equipment) as EquipmentType,
      defaultRestSeconds: Number(row.default_rest_seconds || 90),
      notes: String(row.notes || ""),
      isCustom: Number(row.is_custom) === 1,
      archived: Number(row.archived) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listExercises(filters?: {
    query?: string;
    primaryMuscle?: string;
    equipment?: string;
    category?: string;
    includeArchived?: boolean;
  }): ExerciseRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (!filters?.includeArchived) {
      clauses.push("archived = 0");
    }
    if (filters?.query?.trim()) {
      clauses.push("lower(title) LIKE ?");
      params.push(`%${filters.query.trim().toLowerCase()}%`);
    }
    if (filters?.primaryMuscle?.trim()) {
      clauses.push("primary_muscle = ?");
      params.push(filters.primaryMuscle.trim());
    }
    if (filters?.equipment?.trim()) {
      clauses.push("equipment = ?");
      params.push(filters.equipment.trim());
    }
    if (filters?.category?.trim()) {
      clauses.push("category = ?");
      params.push(filters.category.trim());
    }

    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM exercises ${where} ORDER BY title COLLATE NOCASE ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapExercise(r));
  }

  getExerciseById(id: string): ExerciseRecord | null {
    const row = this.db.prepare("SELECT * FROM exercises WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapExercise(row) : null;
  }

  getExerciseByTitle(title: string): ExerciseRecord | null {
    const row = this.db
      .prepare("SELECT * FROM exercises WHERE lower(title) = lower(?)")
      .get(title.trim()) as Record<string, unknown> | undefined;
    return row ? this.mapExercise(row) : null;
  }

  upsertExercise(input: {
    id?: string;
    title: string;
    category?: ExerciseCategory;
    primaryMuscle?: MuscleGroup;
    secondaryMuscles?: MuscleGroup[];
    equipment?: EquipmentType;
    defaultRestSeconds?: number;
    notes?: string;
    isCustom?: boolean;
    archived?: boolean;
  }): ExerciseRecord {
    const cleanTitle = input.title.trim();
    const existing =
      (input.id ? this.getExerciseById(input.id) : null) || this.getExerciseByTitle(cleanTitle);
    const now = new Date().toISOString();

    if (existing) {
      this.db
        .prepare(
          `UPDATE exercises
           SET title = ?, category = ?, primary_muscle = ?, secondary_muscles = ?, equipment = ?,
               default_rest_seconds = ?, notes = ?, archived = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          cleanTitle,
          input.category ?? existing.category,
          input.primaryMuscle ?? existing.primaryMuscle,
          JSON.stringify(input.secondaryMuscles ?? existing.secondaryMuscles),
          input.equipment ?? existing.equipment,
          input.defaultRestSeconds ?? existing.defaultRestSeconds,
          input.notes !== undefined ? input.notes : existing.notes,
          input.archived !== undefined ? (input.archived ? 1 : 0) : existing.archived ? 1 : 0,
          now,
          existing.id
        );
      return this.getExerciseById(existing.id)!;
    }

    const id = input.id?.trim() || crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO exercises (
          id, title, category, primary_muscle, secondary_muscles, equipment,
          default_rest_seconds, notes, is_custom, archived, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        cleanTitle,
        input.category ?? "weight_reps",
        input.primaryMuscle ?? "full_body",
        JSON.stringify(input.secondaryMuscles ?? []),
        input.equipment ?? "other",
        input.defaultRestSeconds ?? 90,
        input.notes ?? "",
        input.isCustom === false ? 0 : 1,
        input.archived ? 1 : 0,
        now,
        now
      );
    return this.getExerciseById(id)!;
  }

  resolveOrCreateExercise(ref: {
    exerciseId?: string;
    exerciseTitle?: string;
    inferredCategory?: ExerciseCategory;
  }): ExerciseRecord {
    if (ref.exerciseId) {
      const byId = this.getExerciseById(ref.exerciseId);
      if (byId) return byId;
    }
    if (ref.exerciseTitle?.trim()) {
      const byTitle = this.getExerciseByTitle(ref.exerciseTitle);
      if (byTitle) return byTitle;
      return this.upsertExercise({
        title: ref.exerciseTitle.trim(),
        category: ref.inferredCategory ?? "weight_reps",
        primaryMuscle: "full_body",
        equipment: "other",
        isCustom: true,
      });
    }
    throw new Error("Informe exerciseId ou exerciseTitle válido.");
  }

  // --- Routines ---

  private hydrateRoutine(row: Record<string, unknown>): RoutineRecord {
    const routineId = String(row.id);
    const reRows = this.db
      .prepare(
        `SELECT re.*, e.title AS exercise_title, e.category, e.primary_muscle, e.equipment
         FROM routine_exercises re
         JOIN exercises e ON e.id = re.exercise_id
         WHERE re.routine_id = ?
         ORDER BY re.sort_order ASC`
      )
      .all(routineId) as Array<Record<string, unknown>>;

    const exercises: RoutineExerciseRecord[] = reRows.map((re) => {
      const reId = String(re.id);
      const setRows = this.db
        .prepare("SELECT * FROM routine_sets WHERE routine_exercise_id = ? ORDER BY set_index ASC")
        .all(reId) as Array<Record<string, unknown>>;

      return {
        id: reId,
        exerciseId: String(re.exercise_id),
        exerciseTitle: String(re.exercise_title),
        category: String(re.category) as ExerciseCategory,
        primaryMuscle: String(re.primary_muscle) as MuscleGroup,
        equipment: String(re.equipment) as EquipmentType,
        sortOrder: Number(re.sort_order),
        supersetId: re.superset_id ? String(re.superset_id) : null,
        restSeconds: Number(re.rest_seconds || 90),
        notes: String(re.notes || ""),
        sets: setRows.map((s) => ({
          id: String(s.id),
          setIndex: Number(s.set_index),
          setType: String(s.set_type || "normal") as SetType,
          targetWeightKg: toNumberOrNull(s.target_weight_kg),
          targetReps: toNumberOrNull(s.target_reps),
          targetRepsMin: toNumberOrNull(s.target_reps_min),
          targetRepsMax: toNumberOrNull(s.target_reps_max),
          targetDistanceKm: toNumberOrNull(s.target_distance_km),
          targetDurationSeconds: toNumberOrNull(s.target_duration_seconds),
          targetRpe: toNumberOrNull(s.target_rpe),
        })),
      };
    });

    return {
      id: routineId,
      title: String(row.title),
      folder: String(row.folder || ""),
      notes: String(row.notes || ""),
      sortOrder: Number(row.sort_order || 0),
      archived: Number(row.archived) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      exercises,
    };
  }

  listRoutines(includeArchived = false): RoutineRecord[] {
    const where = includeArchived ? "" : "WHERE archived = 0";
    const rows = this.db
      .prepare(`SELECT * FROM routines ${where} ORDER BY sort_order ASC, title COLLATE NOCASE ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.hydrateRoutine(r));
  }

  getRoutineById(id: string): RoutineRecord | null {
    const row = this.db.prepare("SELECT * FROM routines WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.hydrateRoutine(row) : null;
  }

  getRoutineByTitle(title: string): RoutineRecord | null {
    const row = this.db
      .prepare("SELECT * FROM routines WHERE lower(title) = lower(?) AND archived = 0")
      .get(title.trim()) as Record<string, unknown> | undefined;
    return row ? this.hydrateRoutine(row) : null;
  }

  saveRoutine(input: SaveRoutineInput): RoutineRecord {
    return this.runInTransaction(() => {
      const now = new Date().toISOString();
      const existing = input.id ? this.getRoutineById(input.id) : null;
      const routineId = existing ? existing.id : input.id?.trim() || crypto.randomUUID();

      if (existing) {
        this.db
          .prepare(
            `UPDATE routines
             SET title = ?, folder = ?, notes = ?, sort_order = ?, archived = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(
            input.title.trim(),
            input.folder ?? existing.folder,
            input.notes ?? existing.notes,
            input.sortOrder ?? existing.sortOrder,
            input.archived !== undefined ? (input.archived ? 1 : 0) : existing.archived ? 1 : 0,
            now,
            routineId
          );
        this.db.prepare("DELETE FROM routine_exercises WHERE routine_id = ?").run(routineId);
      } else {
        this.db
          .prepare(
            `INSERT INTO routines (id, title, folder, notes, sort_order, archived, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            routineId,
            input.title.trim(),
            input.folder ?? "",
            input.notes ?? "",
            input.sortOrder ?? 0,
            input.archived ? 1 : 0,
            now,
            now
          );
      }

      const insertEx = this.db.prepare(
        `INSERT INTO routine_exercises (id, routine_id, exercise_id, sort_order, superset_id, rest_seconds, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      const insertSet = this.db.prepare(
        `INSERT INTO routine_sets (
          id, routine_exercise_id, set_index, set_type, target_weight_kg, target_reps,
          target_reps_min, target_reps_max, target_distance_km, target_duration_seconds, target_rpe
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      input.exercises.forEach((exInput, exIdx) => {
        const exercise = this.resolveOrCreateExercise({
          exerciseId: exInput.exerciseId,
          exerciseTitle: exInput.exerciseTitle,
        });
        const reId = crypto.randomUUID();
        insertEx.run(
          reId,
          routineId,
          exercise.id,
          exIdx,
          exInput.supersetId ?? null,
          exInput.restSeconds ?? exercise.defaultRestSeconds ?? 90,
          exInput.notes ?? ""
        );

        const sets = exInput.sets.length > 0 ? exInput.sets : [{}];
        sets.forEach((s, setIdx) => {
          insertSet.run(
            crypto.randomUUID(),
            reId,
            setIdx,
            s.setType ?? "normal",
            s.targetWeightKg ?? null,
            s.targetReps ?? null,
            s.targetRepsMin ?? null,
            s.targetRepsMax ?? null,
            s.targetDistanceKm ?? null,
            s.targetDurationSeconds ?? null,
            s.targetRpe ?? null
          );
        });
      });

      return this.getRoutineById(routineId)!;
    });
  }

  deleteRoutine(id: string, archiveOnly = false): boolean {
    if (archiveOnly) {
      const res = this.db
        .prepare("UPDATE routines SET archived = 1, updated_at = ? WHERE id = ?")
        .run(new Date().toISOString(), id);
      return Number(res.changes) > 0;
    }
    const res = this.db.prepare("DELETE FROM routines WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // --- Workouts ---

  private hydrateWorkout(row: Record<string, unknown>): WorkoutRecord {
    const workoutId = String(row.id);
    const weRows = this.db
      .prepare(
        `SELECT we.*, e.title AS exercise_title, e.category, e.primary_muscle, e.equipment
         FROM workout_exercises we
         JOIN exercises e ON e.id = we.exercise_id
         WHERE we.workout_id = ?
         ORDER BY we.sort_order ASC`
      )
      .all(workoutId) as Array<Record<string, unknown>>;

    const exercises: WorkoutExerciseRecord[] = weRows.map((we) => {
      const weId = String(we.id);
      const setRows = this.db
        .prepare("SELECT * FROM workout_sets WHERE workout_exercise_id = ? ORDER BY set_index ASC")
        .all(weId) as Array<Record<string, unknown>>;

      return {
        id: weId,
        exerciseId: String(we.exercise_id),
        exerciseTitle: String(we.exercise_title),
        category: String(we.category) as ExerciseCategory,
        primaryMuscle: String(we.primary_muscle) as MuscleGroup,
        equipment: String(we.equipment) as EquipmentType,
        sortOrder: Number(we.sort_order),
        supersetId: we.superset_id ? String(we.superset_id) : null,
        notes: String(we.notes || ""),
        sets: setRows.map((s) => ({
          id: String(s.id),
          setIndex: Number(s.set_index),
          setType: String(s.set_type || "normal") as SetType,
          weightKg: toNumberOrNull(s.weight_kg),
          reps: toNumberOrNull(s.reps),
          distanceKm: toNumberOrNull(s.distance_km),
          durationSeconds: toNumberOrNull(s.duration_seconds),
          rpe: toNumberOrNull(s.rpe),
        })),
      };
    });

    return {
      id: workoutId,
      clientId: row.client_id ? String(row.client_id) : null,
      routineId: row.routine_id ? String(row.routine_id) : null,
      title: String(row.title),
      startTime: String(row.start_time),
      endTime: String(row.end_time),
      durationSeconds: Number(row.duration_seconds || 0),
      description: String(row.description || ""),
      source: String(row.source || "pwa"),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      exercises,
    };
  }

  listWorkouts(filters?: {
    from?: string;
    to?: string;
    routineId?: string;
    limit?: number;
  }): WorkoutRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filters?.from) {
      clauses.push("start_time >= ?");
      params.push(filters.from);
    }
    if (filters?.to) {
      clauses.push("start_time <= ?");
      params.push(filters.to);
    }
    if (filters?.routineId) {
      clauses.push("routine_id = ?");
      params.push(filters.routineId);
    }

    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(Number(filters?.limit || 50), 1), 500);
    const rows = this.db
      .prepare(`SELECT * FROM workouts ${where} ORDER BY start_time DESC LIMIT ?`)
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.hydrateWorkout(r));
  }

  getWorkoutById(id: string): WorkoutRecord | null {
    const row = this.db.prepare("SELECT * FROM workouts WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.hydrateWorkout(row) : null;
  }

  getWorkoutByClientId(clientId: string): WorkoutRecord | null {
    const row = this.db.prepare("SELECT * FROM workouts WHERE client_id = ?").get(clientId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.hydrateWorkout(row) : null;
  }

  saveWorkout(input: SaveWorkoutInput): { workout: WorkoutRecord; created: boolean } {
    return this.runInTransaction(() => {
      const now = new Date().toISOString();
      const existing =
        (input.id ? this.getWorkoutById(input.id) : null) ||
        (input.clientId ? this.getWorkoutByClientId(input.clientId) : null);

      let durationSeconds = input.durationSeconds ?? 0;
      if (!durationSeconds) {
        const startMs = Date.parse(input.startTime);
        const endMs = Date.parse(input.endTime);
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
          durationSeconds = Math.round((endMs - startMs) / 1000);
        }
      }

      const workoutId = existing ? existing.id : input.id?.trim() || crypto.randomUUID();
      const created = !existing;

      if (existing) {
        this.db
          .prepare(
            `UPDATE workouts
             SET routine_id = ?, title = ?, start_time = ?, end_time = ?, duration_seconds = ?,
                 description = ?, source = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(
            input.routineId !== undefined ? input.routineId : existing.routineId,
            input.title.trim(),
            input.startTime,
            input.endTime,
            durationSeconds,
            input.description ?? existing.description,
            input.source ?? existing.source,
            now,
            workoutId
          );
        this.db.prepare("DELETE FROM workout_exercises WHERE workout_id = ?").run(workoutId);
      } else {
        this.db
          .prepare(
            `INSERT INTO workouts (
              id, client_id, routine_id, title, start_time, end_time, duration_seconds,
              description, source, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            workoutId,
            input.clientId ?? null,
            input.routineId ?? null,
            input.title.trim(),
            input.startTime,
            input.endTime,
            durationSeconds,
            input.description ?? "",
            input.source ?? "pwa",
            now,
            now
          );
      }

      const insertEx = this.db.prepare(
        `INSERT INTO workout_exercises (id, workout_id, exercise_id, sort_order, superset_id, notes)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      const insertSet = this.db.prepare(
        `INSERT INTO workout_sets (
          id, workout_exercise_id, set_index, set_type, weight_kg, reps, distance_km, duration_seconds, rpe
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      input.exercises.forEach((exInput, exIdx) => {
        const firstSet = exInput.sets[0];
        let inferredCategory: ExerciseCategory = "weight_reps";
        if (firstSet?.distanceKm !== null && firstSet?.distanceKm !== undefined) {
          inferredCategory = "distance_duration";
        } else if (
          firstSet?.durationSeconds !== null &&
          firstSet?.durationSeconds !== undefined &&
          (firstSet?.reps === null || firstSet?.reps === undefined)
        ) {
          inferredCategory = "duration";
        } else if (
          firstSet?.reps !== null &&
          firstSet?.reps !== undefined &&
          (firstSet?.weightKg === null || firstSet?.weightKg === undefined)
        ) {
          inferredCategory = "bodyweight_reps";
        }

        const exercise = this.resolveOrCreateExercise({
          exerciseId: exInput.exerciseId,
          exerciseTitle: exInput.exerciseTitle,
          inferredCategory,
        });
        const weId = crypto.randomUUID();
        insertEx.run(
          weId,
          workoutId,
          exercise.id,
          exIdx,
          exInput.supersetId ?? null,
          exInput.notes ?? ""
        );

        exInput.sets.forEach((s, setIdx) => {
          insertSet.run(
            crypto.randomUUID(),
            weId,
            setIdx,
            s.setType ?? "normal",
            s.weightKg ?? null,
            s.reps ?? null,
            s.distanceKm ?? null,
            s.durationSeconds ?? null,
            s.rpe ?? null
          );
        });
      });

      return { workout: this.getWorkoutById(workoutId)!, created };
    });
  }

  deleteWorkout(id: string): boolean {
    const res = this.db.prepare("DELETE FROM workouts WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  getLastPerformedSetsByExerciseIds(exerciseIds?: string[]): Record<string, LastPerformedSetSummary> {
    const filterSet = exerciseIds && exerciseIds.length > 0 ? new Set(exerciseIds) : null;
    const rows = this.db
      .prepare(
        `SELECT we.id AS we_id, we.exercise_id, we.notes, w.id AS workout_id, w.title AS workout_title, w.start_time
         FROM workout_exercises we
         JOIN workouts w ON w.id = we.workout_id
         ORDER BY w.start_time DESC, we.sort_order ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const out: Record<string, LastPerformedSetSummary> = {};
    for (const r of rows) {
      const exId = String(r.exercise_id);
      if (filterSet && !filterSet.has(exId)) continue;
      if (out[exId]) continue;

      const setRows = this.db
        .prepare("SELECT * FROM workout_sets WHERE workout_exercise_id = ? ORDER BY set_index ASC")
        .all(String(r.we_id)) as Array<Record<string, unknown>>;

      out[exId] = {
        exerciseId: exId,
        workoutId: String(r.workout_id),
        workoutTitle: String(r.workout_title),
        startTime: String(r.start_time),
        notes: String(r.notes || ""),
        sets: setRows.map((s) => ({
          setIndex: Number(s.set_index),
          setType: String(s.set_type || "normal") as SetType,
          weightKg: toNumberOrNull(s.weight_kg),
          reps: toNumberOrNull(s.reps),
          distanceKm: toNumberOrNull(s.distance_km),
          durationSeconds: toNumberOrNull(s.duration_seconds),
          rpe: toNumberOrNull(s.rpe),
        })),
      };
    }

    return out;
  }

  // --- Measurements ---

  private mapMeasurement(row: Record<string, unknown>): MeasurementRecord {
    return {
      id: String(row.id),
      measuredAt: String(row.measured_at),
      weightKg: toNumberOrNull(row.weight_kg),
      fatPercent: toNumberOrNull(row.fat_percent),
      neckCm: toNumberOrNull(row.neck_cm),
      shoulderCm: toNumberOrNull(row.shoulder_cm),
      chestCm: toNumberOrNull(row.chest_cm),
      leftBicepCm: toNumberOrNull(row.left_bicep_cm),
      rightBicepCm: toNumberOrNull(row.right_bicep_cm),
      leftForearmCm: toNumberOrNull(row.left_forearm_cm),
      rightForearmCm: toNumberOrNull(row.right_forearm_cm),
      abdomenCm: toNumberOrNull(row.abdomen_cm),
      waistCm: toNumberOrNull(row.waist_cm),
      hipsCm: toNumberOrNull(row.hips_cm),
      leftThighCm: toNumberOrNull(row.left_thigh_cm),
      rightThighCm: toNumberOrNull(row.right_thigh_cm),
      leftCalfCm: toNumberOrNull(row.left_calf_cm),
      rightCalfCm: toNumberOrNull(row.right_calf_cm),
      notes: String(row.notes || ""),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listMeasurements(limit = 100): MeasurementRecord[] {
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    const rows = this.db
      .prepare("SELECT * FROM measurements ORDER BY measured_at DESC LIMIT ?")
      .all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapMeasurement(r));
  }

  upsertMeasurement(input: {
    measuredAt: string;
    weightKg?: number | null;
    fatPercent?: number | null;
    neckCm?: number | null;
    shoulderCm?: number | null;
    chestCm?: number | null;
    leftBicepCm?: number | null;
    rightBicepCm?: number | null;
    leftForearmCm?: number | null;
    rightForearmCm?: number | null;
    abdomenCm?: number | null;
    waistCm?: number | null;
    hipsCm?: number | null;
    leftThighCm?: number | null;
    rightThighCm?: number | null;
    leftCalfCm?: number | null;
    rightCalfCm?: number | null;
    notes?: string;
  }): { measurement: MeasurementRecord; created: boolean } {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare("SELECT * FROM measurements WHERE measured_at = ?")
      .get(input.measuredAt) as Record<string, unknown> | undefined;

    if (existing) {
      const id = String(existing.id);
      this.db
        .prepare(
          `UPDATE measurements
           SET weight_kg = ?, fat_percent = ?, neck_cm = ?, shoulder_cm = ?, chest_cm = ?,
               left_bicep_cm = ?, right_bicep_cm = ?, left_forearm_cm = ?, right_forearm_cm = ?,
               abdomen_cm = ?, waist_cm = ?, hips_cm = ?, left_thigh_cm = ?, right_thigh_cm = ?,
               left_calf_cm = ?, right_calf_cm = ?, notes = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.weightKg ?? toNumberOrNull(existing.weight_kg),
          input.fatPercent ?? toNumberOrNull(existing.fat_percent),
          input.neckCm ?? toNumberOrNull(existing.neck_cm),
          input.shoulderCm ?? toNumberOrNull(existing.shoulder_cm),
          input.chestCm ?? toNumberOrNull(existing.chest_cm),
          input.leftBicepCm ?? toNumberOrNull(existing.left_bicep_cm),
          input.rightBicepCm ?? toNumberOrNull(existing.right_bicep_cm),
          input.leftForearmCm ?? toNumberOrNull(existing.left_forearm_cm),
          input.rightForearmCm ?? toNumberOrNull(existing.right_forearm_cm),
          input.abdomenCm ?? toNumberOrNull(existing.abdomen_cm),
          input.waistCm ?? toNumberOrNull(existing.waist_cm),
          input.hipsCm ?? toNumberOrNull(existing.hips_cm),
          input.leftThighCm ?? toNumberOrNull(existing.left_thigh_cm),
          input.rightThighCm ?? toNumberOrNull(existing.right_thigh_cm),
          input.leftCalfCm ?? toNumberOrNull(existing.left_calf_cm),
          input.rightCalfCm ?? toNumberOrNull(existing.right_calf_cm),
          input.notes !== undefined ? input.notes : String(existing.notes || ""),
          now,
          id
        );
      const updated = this.db.prepare("SELECT * FROM measurements WHERE id = ?").get(id) as Record<
        string,
        unknown
      >;
      return { measurement: this.mapMeasurement(updated), created: false };
    }

    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO measurements (
          id, measured_at, weight_kg, fat_percent, neck_cm, shoulder_cm, chest_cm,
          left_bicep_cm, right_bicep_cm, left_forearm_cm, right_forearm_cm,
          abdomen_cm, waist_cm, hips_cm, left_thigh_cm, right_thigh_cm,
          left_calf_cm, right_calf_cm, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.measuredAt,
        input.weightKg ?? null,
        input.fatPercent ?? null,
        input.neckCm ?? null,
        input.shoulderCm ?? null,
        input.chestCm ?? null,
        input.leftBicepCm ?? null,
        input.rightBicepCm ?? null,
        input.leftForearmCm ?? null,
        input.rightForearmCm ?? null,
        input.abdomenCm ?? null,
        input.waistCm ?? null,
        input.hipsCm ?? null,
        input.leftThighCm ?? null,
        input.rightThighCm ?? null,
        input.leftCalfCm ?? null,
        input.rightCalfCm ?? null,
        input.notes ?? "",
        now,
        now
      );
    const inserted = this.db.prepare("SELECT * FROM measurements WHERE id = ?").get(id) as Record<
      string,
      unknown
    >;
    return { measurement: this.mapMeasurement(inserted), created: true };
  }

  deleteMeasurement(id: string): boolean {
    const res = this.db.prepare("DELETE FROM measurements WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // --- Athlete Profile ---

  getAthleteProfile(): AthleteProfileRecord {
    const row = this.db.prepare("SELECT * FROM athlete_profile WHERE id = 1").get() as Record<
      string,
      unknown
    >;
    return {
      goal: String(row.goal || ""),
      weeklyDays: toNumberOrNull(row.weekly_days),
      sessionMinutes: toNumberOrNull(row.session_minutes),
      injuriesRestrictions: String(row.injuries_restrictions || ""),
      availableEquipment: String(row.available_equipment || ""),
      coachNotes: String(row.coach_notes || ""),
      updatedAt: String(row.updated_at),
    };
  }

  updateAthleteProfile(patch: Partial<Omit<AthleteProfileRecord, "updatedAt">>): AthleteProfileRecord {
    const current = this.getAthleteProfile();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE athlete_profile
         SET goal = ?, weekly_days = ?, session_minutes = ?, injuries_restrictions = ?,
             available_equipment = ?, coach_notes = ?, updated_at = ?
         WHERE id = 1`
      )
      .run(
        patch.goal !== undefined ? patch.goal : current.goal,
        patch.weeklyDays !== undefined ? patch.weeklyDays : current.weeklyDays,
        patch.sessionMinutes !== undefined ? patch.sessionMinutes : current.sessionMinutes,
        patch.injuriesRestrictions !== undefined
          ? patch.injuriesRestrictions
          : current.injuriesRestrictions,
        patch.availableEquipment !== undefined
          ? patch.availableEquipment
          : current.availableEquipment,
        patch.coachNotes !== undefined ? patch.coachNotes : current.coachNotes,
        now
      );
    return this.getAthleteProfile();
  }

  // --- Audit ---

  addAuditLog(source: string, action: string, status: "ok" | "error", detail = ""): void {
    this.db
      .prepare(
        "INSERT INTO audit_logs (id, source, action, status, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run(crypto.randomUUID(), source, action, status, detail.slice(0, 240), new Date().toISOString());
  }

  close(): void {
    this.db.close();
  }
}
