import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";

function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    databasePath: ":memory:",
    internalApiToken: "test_gym_internal_token",
    encryptionKey: "test_gym_enc_key",
    readOnly: false,
    version: "0.1.0",
    ...overrides,
  };
}

const SAMPLE_WORKOUTS_CSV = `"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_kg","reps","distance_km","duration_seconds","rpe"
"Treino A","10 Mai 2025, 08:00","10 Mai 2025, 08:45","","Agachamento Goblet",,"",0,"normal",20,10,,,
"Treino A","10 Mai 2025, 08:00","10 Mai 2025, 08:45","","Agachamento Goblet",,"",1,"normal",20,10,,,
"Treino A","10 Mai 2025, 08:00","10 Mai 2025, 08:45","","Esteira",,"",0,"normal",,,2.0,900,
"Treino B","12 Mai 2025, 08:00","12 Mai 2025, 08:45","","Levantamento Terra (Halter)",,"",0,"normal",18,10,,,
"Treino B","12 Mai 2025, 08:00","12 Mai 2025, 08:45","","Remada (Corda) Sentado",,"",0,"normal",25,12,,,
"Treino B","12 Mai 2025, 08:00","12 Mai 2025, 08:45","","Rosca Direta na Polia",,"",0,"normal",15,12,,,
"Treino B","12 Mai 2025, 08:00","12 Mai 2025, 08:45","","Puxada Alta na Polia (Máquina)",,"",0,"normal",35,12,,,
"Treino A","15 Mai 2025, 08:00","15 Mai 2025, 08:45","","Tríceps na Polia com Corda",,"Desconforto leve no ombro",0,"normal",15,12,,,
"Treino A","18 Mai 2025, 08:00","18 Mai 2025, 08:45","","Prancha Abdominal",,"",0,"normal",,,,45,`;

const SAMPLE_MEASUREMENTS_CSV = `"date","weight_kg","fat_percent","neck_cm","shoulder_cm","chest_cm","left_bicep_cm","right_bicep_cm","left_forearm_cm","right_forearm_cm","abdomen_cm","waist_cm","hips_cm","left_thigh_cm","right_thigh_cm","left_calf_cm","right_calf_cm"
"01 Mai 2025, 07:30",78.5,,,,,,,,,,,,,,,`;

describe("Gym MCP Service & PWA", () => {
  it("enforces X-Internal-Token on /internal/* and exposes 16 tools in manifest", async () => {
    const cfg = makeTestConfig();
    const { app, db } = createApp(cfg);
    const server = app.listen(0);
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const health = await fetch(`${base}/health`);
      assert.equal(health.status, 200);
      const hJson = (await health.json()) as { status: string };
      assert.equal(hJson.status, "ok");

      const unauth = await fetch(`${base}/internal/manifest`);
      assert.equal(unauth.status, 401);

      const auth = await fetch(`${base}/internal/manifest`, {
        headers: { "X-Internal-Token": cfg.internalApiToken },
      });
      assert.equal(auth.status, 200);
      const manifest = (await auth.json()) as {
        id: string;
        hasDashboard: boolean;
        tools: Array<{ name: string }>;
      };
      assert.equal(manifest.id, "gym");
      assert.equal(manifest.hasDashboard, true);
      assert.equal(manifest.tools.length, 16);
    } finally {
      server.close();
      db.close();
    }
  });

  it("imports Hevy CSV idempotently, builds routines, runs MCP tools, and serves PWA assets", async () => {
    const cfg = makeTestConfig();
    const { app, db } = createApp(cfg);
    const server = app.listen(0);
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    const headers = {
      "Content-Type": "application/json",
      "X-Internal-Token": cfg.internalApiToken,
    };

    const callTool = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await fetch(`${base}/internal/tools/${name}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ args }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { isError: boolean; content: Array<{ text: string }> };
      assert.equal(body.isError, false, `Tool ${name} failed: ${body.content[0]?.text}`);
      return JSON.parse(body.content[0].text);
    };

    try {
      // 1. First import
      const imp1 = await callTool("import_hevy_csv", {
        workouts_csv: SAMPLE_WORKOUTS_CSV,
        measurements_csv: SAMPLE_MEASUREMENTS_CSV,
        rebuild_routines: true,
      });
      assert.equal(imp1.workoutsCreated, 4);
      assert.equal(imp1.measurementsCreated, 1);
      assert.ok(imp1.routinesCreatedOrUpdated.includes("Treino A"));
      assert.ok(imp1.routinesCreatedOrUpdated.includes("Treino B"));

      // 2. Idempotent second import
      const imp2 = await callTool("import_hevy_csv", {
        workouts_csv: SAMPLE_WORKOUTS_CSV,
        measurements_csv: SAMPLE_MEASUREMENTS_CSV,
        rebuild_routines: true,
      });
      assert.equal(imp2.workoutsCreated, 0);
      assert.equal(imp2.workoutsUpdated, 4);

      // 3. Analytics & pain alerts
      const perf = await callTool("analyze_performance", { days: 730 });
      assert.equal(perf.totalWorkouts, 4);
      assert.ok(perf.muscleVolume.length > 0);
      assert.ok(
        perf.painAlerts.some((a: { note: string }) => a.note.includes("Desconforto leve no ombro"))
      );

      // 4. Exercise history
      const hist = await callTool("get_exercise_history", { exercise: "Agachamento Goblet" });
      assert.equal(hist.prs.maxWeightKg, 20);

      // 5. Athlete profile & overview
      await callTool("update_athlete_profile", {
        goal: "Hipertrofia",
        weekly_days: 4,
        injuries_restrictions: "Atenção ao ombro direito",
      });
      const overview = await callTool("get_training_overview");
      assert.equal(overview.profile.goal, "Hipertrofia");
      assert.equal(overview.activeRoutinesCount, 2);
      assert.equal(overview.latestMeasurement.weightKg, 78.5);

      // 6. Save routine via MCP
      const savedRoutine = await callTool("save_routine", {
        title: "Treino C - Lower",
        folder: "AI Coach",
        exercises: [
          {
            exercise_title: "Agachamento Goblet",
            rest_seconds: 90,
            sets: [{ set_type: "normal", target_weight_kg: 14, target_reps_min: 10, target_reps_max: 12 }],
          },
        ],
      });
      assert.equal(savedRoutine.title, "Treino C - Lower");

      // 7. PWA REST idempotent workout save + bootstrap + CSV export
      const pwaWorkout = {
        clientId: "offline-uuid-123",
        title: "Treino C - Lower",
        startTime: "2025-05-20T18:00:00",
        endTime: "2025-05-20T18:45:00",
        exercises: [
          {
            exerciseTitle: "Agachamento Goblet",
            sets: [{ setType: "normal", weightKg: 14, reps: 12 }],
          },
        ],
      };
      const w1 = await fetch(`${base}/api/workouts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pwaWorkout),
      });
      assert.equal(w1.status, 201);

      const w2 = await fetch(`${base}/api/workouts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pwaWorkout),
      });
      assert.equal(w2.status, 200);

      const boot = await fetch(`${base}/api/bootstrap`);
      assert.equal(boot.status, 200);
      const bootJson = (await boot.json()) as { routines: unknown[]; lastSetsByExercise: Record<string, unknown> };
      assert.equal(bootJson.routines.length, 3);
      assert.ok(Object.keys(bootJson.lastSetsByExercise).length > 0);

      const csvRes = await fetch(`${base}/api/export/workouts.csv`);
      assert.equal(csvRes.status, 200);
      const csvText = await csvRes.text();
      assert.ok(csvText.includes("Agachamento Goblet"));

      // 8. Static PWA assets
      for (const asset of ["/manifest.webmanifest", "/sw.js", "/icons/icon-192.png", "/styles.css", "/app.js"]) {
        const res = await fetch(`${base}${asset}`);
        assert.equal(res.status, 200, `Asset ${asset} failed`);
      }
    } finally {
      server.close();
      db.close();
    }
  });
});
