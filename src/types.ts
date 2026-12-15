export type ExerciseCategory =
  | "weight_reps"
  | "bodyweight_reps"
  | "weighted_bodyweight"
  | "assisted_bodyweight"
  | "duration"
  | "distance_duration";

export type MuscleGroup =
  | "chest"
  | "back"
  | "shoulders"
  | "biceps"
  | "triceps"
  | "forearms"
  | "quadriceps"
  | "hamstrings"
  | "glutes"
  | "calves"
  | "abs"
  | "cardio"
  | "full_body";

export type EquipmentType =
  | "barbell"
  | "dumbbell"
  | "cable"
  | "machine"
  | "bodyweight"
  | "kettlebell"
  | "band"
  | "cardio_machine"
  | "other";

export type SetType = "normal" | "warmup" | "dropset" | "failure";

export interface ExerciseRecord {
  id: string;
  title: string;
  category: ExerciseCategory;
  primaryMuscle: MuscleGroup;
  secondaryMuscles: MuscleGroup[];
  equipment: EquipmentType;
  defaultRestSeconds: number;
  notes: string;
  isCustom: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RoutineSetRecord {
  id: string;
  setIndex: number;
  setType: SetType;
  targetWeightKg: number | null;
  targetReps: number | null;
  targetRepsMin: number | null;
  targetRepsMax: number | null;
  targetDistanceKm: number | null;
  targetDurationSeconds: number | null;
  targetRpe: number | null;
}

export interface RoutineExerciseRecord {
  id: string;
  exerciseId: string;
  exerciseTitle: string;
  category: ExerciseCategory;
  primaryMuscle: MuscleGroup;
  equipment: EquipmentType;
  sortOrder: number;
  supersetId: string | null;
  restSeconds: number;
  notes: string;
  sets: RoutineSetRecord[];
}

export interface RoutineRecord {
  id: string;
  title: string;
  folder: string;
  notes: string;
  sortOrder: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  exercises: RoutineExerciseRecord[];
}

export interface WorkoutSetRecord {
  id: string;
  setIndex: number;
  setType: SetType;
  weightKg: number | null;
  reps: number | null;
  distanceKm: number | null;
  durationSeconds: number | null;
  rpe: number | null;
}

export interface WorkoutExerciseRecord {
  id: string;
  exerciseId: string;
  exerciseTitle: string;
  category: ExerciseCategory;
  primaryMuscle: MuscleGroup;
  equipment: EquipmentType;
  sortOrder: number;
  supersetId: string | null;
  notes: string;
  sets: WorkoutSetRecord[];
}

export interface WorkoutRecord {
  id: string;
  clientId: string | null;
  routineId: string | null;
  title: string;
  startTime: string;
  endTime: string;
  durationSeconds: number;
  description: string;
  source: string;
  createdAt: string;
  updatedAt: string;
  exercises: WorkoutExerciseRecord[];
}

export interface MeasurementRecord {
  id: string;
  measuredAt: string;
  weightKg: number | null;
  fatPercent: number | null;
  neckCm: number | null;
  shoulderCm: number | null;
  chestCm: number | null;
  leftBicepCm: number | null;
  rightBicepCm: number | null;
  leftForearmCm: number | null;
  rightForearmCm: number | null;
  abdomenCm: number | null;
  waistCm: number | null;
  hipsCm: number | null;
  leftThighCm: number | null;
  rightThighCm: number | null;
  leftCalfCm: number | null;
  rightCalfCm: number | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface AthleteProfileRecord {
  goal: string;
  weeklyDays: number | null;
  sessionMinutes: number | null;
  injuriesRestrictions: string;
  availableEquipment: string;
  coachNotes: string;
  updatedAt: string;
}

export interface LastPerformedSetSummary {
  exerciseId: string;
  workoutId: string;
  workoutTitle: string;
  startTime: string;
  notes: string;
  sets: Array<{
    setIndex: number;
    setType: SetType;
    weightKg: number | null;
    reps: number | null;
    distanceKm: number | null;
    durationSeconds: number | null;
    rpe: number | null;
  }>;
}
