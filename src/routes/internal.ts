import express, { type Router } from "express";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import { analyzePerformance, getExerciseHistory, getTrainingOverview } from "../core/analytics.js";
import { timingSafeEqualStr } from "../core/crypto.js";
import { importHevyCsvData } from "../core/hevy-csv.js";
import type { AppDatabase } from "../db/database.js";

export interface InternalToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const READ_TOOLS: InternalToolDefinition[] = [
  {
    name: "get_training_overview",
    description:
      "Retorna o panorama completo de treino do usuário para iniciar qualquer conversa de coaching: perfil do atleta, rotinas ativas, resumo dos últimos 30 dias e 365 dias, volume semanal por grupo muscular, últimos 5 treinos, alertas de dor recentes e última medição corporal.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_athlete_profile",
    description:
      "Consulta o perfil persistente do atleta (objetivo, dias por semana, minutos por sessão, lesões/restrições, equipamentos disponíveis e notas do treinador IA).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_exercises",
    description:
      "Busca exercícios no catálogo por nome parcial, grupo muscular primário, equipamento ou categoria.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Filtro por nome do exercício" },
        primary_muscle: { type: "string", description: "Ex: chest, back, shoulders, biceps, triceps, quadriceps, hamstrings, glutes, calves, abs, cardio" },
        equipment: { type: "string", description: "Ex: barbell, dumbbell, cable, machine, bodyweight, kettlebell, cardio_machine" },
        category: { type: "string", description: "Ex: weight_reps, bodyweight_reps, duration, distance_duration" },
        include_archived: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_routines",
    description:
      "Lista todas as fichas/rotinas de treino configuradas (com exercícios, séries-alvo, cargas/faixas de repetições, descanso e notas técnicas).",
    inputSchema: {
      type: "object",
      properties: {
        include_archived: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_workouts",
    description:
      "Lista o histórico de treinos realizados com filtros opcionais de período (from/to ISO), rotina e limite.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Data inicial ISO (ex: 2026-01-01)" },
        to: { type: "string", description: "Data final ISO (ex: 2026-12-31T23:59:59)" },
        routine_id: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_exercise_history",
    description:
      "Retorna o histórico completo de um exercício específico (séries por sessão, evolução de 1RM estimado, PRs e notas).",
    inputSchema: {
      type: "object",
      properties: {
        exercise: { type: "string", description: "ID ou nome exato do exercício" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      required: ["exercise"],
      additionalProperties: false,
    },
  },
  {
    name: "analyze_performance",
    description:
      "Gera relatório biomecânico e estatístico do período em dias (volume semanal efetivo por músculo, status vs faixas de hipertrofia, candidatos a platô, cardio, PRs e alertas de dor anotados nos treinos).",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "integer", minimum: 1, maximum: 3650, description: "Janela em dias (padrão 30; use 365 para incluir todo o histórico do ano)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_measurements",
    description: "Lista o histórico de peso e medidas corporais registradas.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
  },
];

const WRITE_TOOLS: InternalToolDefinition[] = [
  {
    name: "update_athlete_profile",
    description:
      "Atualiza o perfil persistente do atleta (objetivo, dias/semana, tempo por sessão, lesões/restrições, equipamentos e notas de coaching).",
    inputSchema: {
      type: "object",
      properties: {
        goal: { type: "string" },
        weekly_days: { type: ["integer", "null"], minimum: 1, maximum: 14 },
        session_minutes: { type: ["integer", "null"], minimum: 10, maximum: 240 },
        injuries_restrictions: { type: "string" },
        available_equipment: { type: "string" },
        coach_notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "upsert_exercise",
    description:
      "Cria ou atualiza um exercício no catálogo (grupos musculares, equipamento, categoria, descanso padrão e notas).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string", minLength: 1 },
        category: {
          type: "string",
          enum: ["weight_reps", "bodyweight_reps", "weighted_bodyweight", "assisted_bodyweight", "duration", "distance_duration"],
        },
        primary_muscle: {
          type: "string",
          enum: ["chest", "back", "shoulders", "biceps", "triceps", "forearms", "quadriceps", "hamstrings", "glutes", "calves", "abs", "cardio", "full_body"],
        },
        secondary_muscles: { type: "array", items: { type: "string" } },
        equipment: {
          type: "string",
          enum: ["barbell", "dumbbell", "cable", "machine", "bodyweight", "kettlebell", "band", "cardio_machine", "other"],
        },
        default_rest_seconds: { type: "integer", minimum: 0, maximum: 600 },
        notes: { type: "string" },
        archived: { type: "boolean" },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "save_routine",
    description:
      "Cria (sem id) ou atualiza (com id) uma ficha/rotina completa de treino de forma atômica, ficando imediatamente disponível no PWA Android.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Opcional: informe para atualizar uma ficha existente" },
        title: { type: "string", minLength: 1, description: "Ex: Treino A - Push" },
        folder: { type: "string" },
        notes: { type: "string" },
        sort_order: { type: "integer" },
        archived: { type: "boolean" },
        exercises: {
          type: "array",
          items: {
            type: "object",
            properties: {
              exercise_id: { type: "string" },
              exercise_title: { type: "string" },
              superset_id: { type: ["string", "null"] },
              rest_seconds: { type: "integer", minimum: 0, maximum: 600 },
              notes: { type: "string" },
              sets: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    set_type: { type: "string", enum: ["normal", "warmup", "dropset", "failure"] },
                    target_weight_kg: { type: ["number", "null"] },
                    target_reps: { type: ["integer", "null"] },
                    target_reps_min: { type: ["integer", "null"] },
                    target_reps_max: { type: ["integer", "null"] },
                    target_distance_km: { type: ["number", "null"] },
                    target_duration_seconds: { type: ["integer", "null"] },
                    target_rpe: { type: ["number", "null"] },
                  },
                  additionalProperties: false,
                },
              },
            },
            required: ["sets"],
            additionalProperties: false,
          },
        },
      },
      required: ["title", "exercises"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_routine",
    description: "Arquiva (archive_only=true) ou exclui permanentemente uma ficha/rotina.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        archive_only: { type: "boolean" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "log_workout",
    description:
      "Registra ou atualiza um treino realizado (idempotente se informado client_id ou id).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        client_id: { type: "string" },
        routine_id: { type: ["string", "null"] },
        title: { type: "string", minLength: 1 },
        start_time: { type: "string", description: "ISO datetime (ex: 2026-02-01T18:30:00)" },
        end_time: { type: "string", description: "ISO datetime (ex: 2026-02-01T19:15:00)" },
        description: { type: "string" },
        exercises: {
          type: "array",
          items: {
            type: "object",
            properties: {
              exercise_id: { type: "string" },
              exercise_title: { type: "string" },
              superset_id: { type: ["string", "null"] },
              notes: { type: "string" },
              sets: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    set_type: { type: "string", enum: ["normal", "warmup", "dropset", "failure"] },
                    weight_kg: { type: ["number", "null"] },
                    reps: { type: ["integer", "null"] },
                    distance_km: { type: ["number", "null"] },
                    duration_seconds: { type: ["integer", "null"] },
                    rpe: { type: ["number", "null"] },
                  },
                  additionalProperties: false,
                },
              },
            },
            required: ["sets"],
            additionalProperties: false,
          },
        },
      },
      required: ["title", "start_time", "end_time", "exercises"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_workout",
    description: "Exclui permanentemente um treino registrado pelo ID.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "log_measurement",
    description: "Registra ou atualiza peso, % de gordura e circunferências corporais em uma data.",
    inputSchema: {
      type: "object",
      properties: {
        measured_at: { type: "string", description: "ISO datetime ou data (ex: 2026-02-01T08:00:00)" },
        weight_kg: { type: ["number", "null"] },
        fat_percent: { type: ["number", "null"] },
        neck_cm: { type: ["number", "null"] },
        shoulder_cm: { type: ["number", "null"] },
        chest_cm: { type: ["number", "null"] },
        left_bicep_cm: { type: ["number", "null"] },
        right_bicep_cm: { type: ["number", "null"] },
        left_forearm_cm: { type: ["number", "null"] },
        right_forearm_cm: { type: ["number", "null"] },
        abdomen_cm: { type: ["number", "null"] },
        waist_cm: { type: ["number", "null"] },
        hips_cm: { type: ["number", "null"] },
        left_thigh_cm: { type: ["number", "null"] },
        right_thigh_cm: { type: ["number", "null"] },
        left_calf_cm: { type: ["number", "null"] },
        right_calf_cm: { type: ["number", "null"] },
        notes: { type: "string" },
      },
      required: ["measured_at"],
      additionalProperties: false,
    },
  },
  {
    name: "import_hevy_csv",
    description:
      "Importa de forma idempotente o conteúdo texto dos arquivos exportados do Hevy (workout_data.csv e/ou measurement_data.csv) e opcionalmente gera as fichas automaticamente.",
    inputSchema: {
      type: "object",
      properties: {
        workouts_csv: { type: "string" },
        measurements_csv: { type: "string" },
        rebuild_routines: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
];

export function buildGymManifest(config: AppConfig) {
  return {
    id: "gym",
    name: "Gym Tracker & AI Coach",
    description:
      "Tracking pessoal de treinos (PWA Android offline-first), fichas/rotinas, histórico Hevy e análise biomecânica via MCP.",
    version: config.version,
    readOnly: config.readOnly,
    hasDashboard: true,
    tools: config.readOnly ? READ_TOOLS : [...READ_TOOLS, ...WRITE_TOOLS],
  };
}

export function createInternalRouter(db: AppDatabase, config: AppConfig): Router {
  const router = express.Router();

  router.use((req, res, next) => {
    if (!config.internalApiToken) {
      next();
      return;
    }
    const provided = req.header("x-internal-token") || "";
    if (!provided || !timingSafeEqualStr(provided, config.internalApiToken)) {
      res.status(401).json({ error: "Unauthorized: invalid X-Internal-Token" });
      return;
    }
    next();
  });

  router.get("/manifest", (_req, res) => {
    res.json(buildGymManifest(config));
  });

  router.post("/tools/:toolName", (req, res) => {
    const toolName = req.params.toolName;
    const body = (req.body || {}) as { args?: Record<string, unknown> };
    const rawArgs = body.args && typeof body.args === "object" ? body.args : {};

    try {
      let result: unknown;

      switch (toolName) {
        case "get_training_overview": {
          result = getTrainingOverview(db);
          break;
        }
        case "get_athlete_profile": {
          result = db.getAthleteProfile();
          break;
        }
        case "list_exercises": {
          const args = z
            .object({
              query: z.string().optional(),
              primary_muscle: z.string().optional(),
              equipment: z.string().optional(),
              category: z.string().optional(),
              include_archived: z.boolean().optional(),
            })
            .strict()
            .parse(rawArgs);
          result = {
            exercises: db.listExercises({
              query: args.query,
              primaryMuscle: args.primary_muscle,
              equipment: args.equipment,
              category: args.category,
              includeArchived: args.include_archived,
            }),
          };
          break;
        }
        case "list_routines": {
          const args = z
            .object({ include_archived: z.boolean().optional() })
            .strict()
            .parse(rawArgs);
          result = { routines: db.listRoutines(Boolean(args.include_archived)) };
          break;
        }
        case "list_workouts": {
          const args = z
            .object({
              from: z.string().optional(),
              to: z.string().optional(),
              routine_id: z.string().optional(),
              limit: z.number().int().min(1).max(500).optional(),
            })
            .strict()
            .parse(rawArgs);
          result = {
            workouts: db.listWorkouts({
              from: args.from,
              to: args.to,
              routineId: args.routine_id,
              limit: args.limit,
            }),
          };
          break;
        }
        case "get_exercise_history": {
          const args = z
            .object({
              exercise: z.string().min(1),
              limit: z.number().int().min(1).max(200).optional(),
            })
            .strict()
            .parse(rawArgs);
          result = getExerciseHistory(db, args.exercise, args.limit ?? 30);
          break;
        }
        case "analyze_performance": {
          const args = z
            .object({ days: z.number().int().min(1).max(3650).optional() })
            .strict()
            .parse(rawArgs);
          result = analyzePerformance(db, args.days ?? 30);
          break;
        }
        case "list_measurements": {
          const args = z
            .object({ limit: z.number().int().min(1).max(500).optional() })
            .strict()
            .parse(rawArgs);
          result = { measurements: db.listMeasurements(args.limit ?? 100) };
          break;
        }

        // --- Write Tools ---
        case "update_athlete_profile": {
          if (config.readOnly) return rejectReadOnly(res);
          const args = z
            .object({
              goal: z.string().optional(),
              weekly_days: z.number().int().min(1).max(14).nullable().optional(),
              session_minutes: z.number().int().min(10).max(240).nullable().optional(),
              injuries_restrictions: z.string().optional(),
              available_equipment: z.string().optional(),
              coach_notes: z.string().optional(),
            })
            .strict()
            .parse(rawArgs);
          result = db.updateAthleteProfile({
            goal: args.goal,
            weeklyDays: args.weekly_days,
            sessionMinutes: args.session_minutes,
            injuriesRestrictions: args.injuries_restrictions,
            availableEquipment: args.available_equipment,
            coachNotes: args.coach_notes,
          });
          break;
        }
        case "upsert_exercise": {
          if (config.readOnly) return rejectReadOnly(res);
          const args = z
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
              primary_muscle: z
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
              secondary_muscles: z.array(z.string()).optional(),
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
              default_rest_seconds: z.number().int().min(0).max(600).optional(),
              notes: z.string().optional(),
              archived: z.boolean().optional(),
            })
            .strict()
            .parse(rawArgs);
          result = db.upsertExercise({
            id: args.id,
            title: args.title,
            category: args.category,
            primaryMuscle: args.primary_muscle,
            secondaryMuscles: args.secondary_muscles as never,
            equipment: args.equipment,
            defaultRestSeconds: args.default_rest_seconds,
            notes: args.notes,
            archived: args.archived,
          });
          break;
        }
        case "save_routine": {
          if (config.readOnly) return rejectReadOnly(res);
          const args = z
            .object({
              id: z.string().optional(),
              title: z.string().min(1),
              folder: z.string().optional(),
              notes: z.string().optional(),
              sort_order: z.number().int().optional(),
              archived: z.boolean().optional(),
              exercises: z.array(
                z
                  .object({
                    exercise_id: z.string().optional(),
                    exercise_title: z.string().optional(),
                    superset_id: z.string().nullable().optional(),
                    rest_seconds: z.number().int().min(0).max(600).optional(),
                    notes: z.string().optional(),
                    sets: z.array(
                      z
                        .object({
                          set_type: z.enum(["normal", "warmup", "dropset", "failure"]).optional(),
                          target_weight_kg: z.number().nullable().optional(),
                          target_reps: z.number().int().nullable().optional(),
                          target_reps_min: z.number().int().nullable().optional(),
                          target_reps_max: z.number().int().nullable().optional(),
                          target_distance_km: z.number().nullable().optional(),
                          target_duration_seconds: z.number().int().nullable().optional(),
                          target_rpe: z.number().nullable().optional(),
                        })
                        .strict()
                    ),
                  })
                  .strict()
              ),
            })
            .strict()
            .parse(rawArgs);
          result = db.saveRoutine({
            id: args.id,
            title: args.title,
            folder: args.folder,
            notes: args.notes,
            sortOrder: args.sort_order,
            archived: args.archived,
            exercises: args.exercises.map((e) => ({
              exerciseId: e.exercise_id,
              exerciseTitle: e.exercise_title,
              supersetId: e.superset_id,
              restSeconds: e.rest_seconds,
              notes: e.notes,
              sets: e.sets.map((s) => ({
                setType: s.set_type,
                targetWeightKg: s.target_weight_kg,
                targetReps: s.target_reps,
                targetRepsMin: s.target_reps_min,
                targetRepsMax: s.target_reps_max,
                targetDistanceKm: s.target_distance_km,
                targetDurationSeconds: s.target_duration_seconds,
                targetRpe: s.target_rpe,
              })),
            })),
          });
          break;
        }
        case "delete_routine": {
          if (config.readOnly) return rejectReadOnly(res);
          const args = z
            .object({ id: z.string().min(1), archive_only: z.boolean().optional() })
            .strict()
            .parse(rawArgs);
          result = { deleted: db.deleteRoutine(args.id, Boolean(args.archive_only)) };
          break;
        }
        case "log_workout": {
          if (config.readOnly) return rejectReadOnly(res);
          const args = z
            .object({
              id: z.string().optional(),
              client_id: z.string().optional(),
              routine_id: z.string().nullable().optional(),
              title: z.string().min(1),
              start_time: z.string().min(1),
              end_time: z.string().min(1),
              description: z.string().optional(),
              exercises: z.array(
                z
                  .object({
                    exercise_id: z.string().optional(),
                    exercise_title: z.string().optional(),
                    superset_id: z.string().nullable().optional(),
                    notes: z.string().optional(),
                    sets: z.array(
                      z
                        .object({
                          set_type: z.enum(["normal", "warmup", "dropset", "failure"]).optional(),
                          weight_kg: z.number().nullable().optional(),
                          reps: z.number().int().nullable().optional(),
                          distance_km: z.number().nullable().optional(),
                          duration_seconds: z.number().int().nullable().optional(),
                          rpe: z.number().nullable().optional(),
                        })
                        .strict()
                    ),
                  })
                  .strict()
              ),
            })
            .strict()
            .parse(rawArgs);
          result = db.saveWorkout({
            id: args.id,
            clientId: args.client_id,
            routineId: args.routine_id,
            title: args.title,
            startTime: args.start_time,
            endTime: args.end_time,
            description: args.description,
            source: "mcp",
            exercises: args.exercises.map((e) => ({
              exerciseId: e.exercise_id,
              exerciseTitle: e.exercise_title,
              supersetId: e.superset_id,
              notes: e.notes,
              sets: e.sets.map((s) => ({
                setType: s.set_type,
                weightKg: s.weight_kg,
                reps: s.reps,
                distanceKm: s.distance_km,
                durationSeconds: s.duration_seconds,
                rpe: s.rpe,
              })),
            })),
          });
          break;
        }
        case "delete_workout": {
          if (config.readOnly) return rejectReadOnly(res);
          const args = z.object({ id: z.string().min(1) }).strict().parse(rawArgs);
          result = { deleted: db.deleteWorkout(args.id) };
          break;
        }
        case "log_measurement": {
          if (config.readOnly) return rejectReadOnly(res);
          const args = z
            .object({
              measured_at: z.string().min(1),
              weight_kg: z.number().nullable().optional(),
              fat_percent: z.number().nullable().optional(),
              neck_cm: z.number().nullable().optional(),
              shoulder_cm: z.number().nullable().optional(),
              chest_cm: z.number().nullable().optional(),
              left_bicep_cm: z.number().nullable().optional(),
              right_bicep_cm: z.number().nullable().optional(),
              left_forearm_cm: z.number().nullable().optional(),
              right_forearm_cm: z.number().nullable().optional(),
              abdomen_cm: z.number().nullable().optional(),
              waist_cm: z.number().nullable().optional(),
              hips_cm: z.number().nullable().optional(),
              left_thigh_cm: z.number().nullable().optional(),
              right_thigh_cm: z.number().nullable().optional(),
              left_calf_cm: z.number().nullable().optional(),
              right_calf_cm: z.number().nullable().optional(),
              notes: z.string().optional(),
            })
            .strict()
            .parse(rawArgs);
          result = db.upsertMeasurement({
            measuredAt: args.measured_at,
            weightKg: args.weight_kg,
            fatPercent: args.fat_percent,
            neckCm: args.neck_cm,
            shoulderCm: args.shoulder_cm,
            chestCm: args.chest_cm,
            leftBicepCm: args.left_bicep_cm,
            rightBicepCm: args.right_bicep_cm,
            leftForearmCm: args.left_forearm_cm,
            rightForearmCm: args.right_forearm_cm,
            abdomenCm: args.abdomen_cm,
            waistCm: args.waist_cm,
            hipsCm: args.hips_cm,
            leftThighCm: args.left_thigh_cm,
            rightThighCm: args.right_thigh_cm,
            leftCalfCm: args.left_calf_cm,
            rightCalfCm: args.right_calf_cm,
            notes: args.notes,
          });
          break;
        }
        case "import_hevy_csv": {
          if (config.readOnly) return rejectReadOnly(res);
          const args = z
            .object({
              workouts_csv: z.string().optional(),
              measurements_csv: z.string().optional(),
              rebuild_routines: z.boolean().optional(),
            })
            .strict()
            .parse(rawArgs);
          result = importHevyCsvData(db, {
            workoutsCsv: args.workouts_csv,
            measurementsCsv: args.measurements_csv,
            rebuildRoutines: args.rebuild_routines,
          });
          break;
        }
        default: {
          res.status(404).json({
            content: [{ type: "text", text: `Tool '${toolName}' não encontrada no serviço gym.` }],
            isError: true,
          });
          return;
        }
      }

      db.addAuditLog("mcp", toolName, "ok");
      res.json({
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        isError: false,
      });
    } catch (err) {
      const message =
        err instanceof z.ZodError
          ? `Parâmetros inválidos: ${err.issues.map((i) => `${i.path.join(".") || "args"}: ${i.message}`).join("; ")}`
          : err instanceof Error
            ? err.message
            : "Erro ao executar tool";
      db.addAuditLog("mcp", toolName, "error", message);
      res.status(200).json({
        content: [{ type: "text", text: message }],
        isError: true,
      });
    }
  });

  return router;
}

function rejectReadOnly(res: express.Response) {
  res.status(403).json({
    content: [{ type: "text", text: "Serviço configurado em modo READ_ONLY." }],
    isError: true,
  });
}
