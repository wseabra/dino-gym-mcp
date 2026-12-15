const BASE_PATH = window.location.pathname.replace(/\/+$/, "");

const LS_BOOTSTRAP = "gym_bootstrap_cache_v1";
const LS_ACTIVE_WORKOUT = "gym_active_workout_v1";
const LS_OFFLINE_QUEUE = "gym_offline_queue_v1";

const MUSCLE_LABELS = {
  chest: "Peito",
  back: "Costas",
  shoulders: "Ombros",
  biceps: "Bíceps",
  triceps: "Tríceps",
  forearms: "Antebraço",
  quadriceps: "Quadríceps",
  hamstrings: "Posteriores",
  glutes: "Glúteos",
  calves: "Panturrilhas",
  abs: "Abdômen",
  cardio: "Cardio",
  full_body: "Corpo todo",
};

const SET_TYPES = ["normal", "warmup", "dropset", "failure"];
const SET_BADGE_MAP = {
  normal: { label: "N", cls: "" },
  warmup: { label: "A", cls: "warmup" },
  dropset: { label: "D", cls: "dropset" },
  failure: { label: "F", cls: "failure" },
};

const state = {
  exercises: [],
  routines: [],
  recentWorkouts: [],
  lastSetsByExercise: {},
  measurements: [],
  profile: {},
  activeWorkout: null,
  offlineQueue: [],
  wakeLock: null,
  restEndTime: 0,
  restTotalMs: 0,
  restInterval: null,
  workoutClockInterval: null,
  pickerCallback: null,
  editingRoutine: null,
};

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.style.display = "block";
  clearTimeout(el._t);
  el._t = setTimeout(() => {
    el.style.display = "none";
  }, 3000);
}

function formatDurationMMSS(totalSec) {
  const s = Math.max(0, Math.floor(totalSec || 0));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function parseMMSS(val) {
  const str = String(val || "").trim();
  if (!str) return null;
  if (str.includes(":")) {
    const [m, s] = str.split(":");
    const mins = Number(m);
    const secs = Number(s);
    if (Number.isFinite(mins) && Number.isFinite(secs)) return Math.round(mins * 60 + secs);
  }
  const n = Number(str);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function formatDateShort(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("pt-BR", { weekday: "short", day: "numeric", month: "short" }).replace(".", "");
}

const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>';

function formatDateBr(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function localIsoNow() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

async function api(path, options = {}) {
  const res = await fetch(`${BASE_PATH}${path}`, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  if (res.status === 401) {
    window.location.href = `/?login=1&next=${encodeURIComponent(window.location.pathname)}`;
    throw new Error("Sessão expirada");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Erro na requisição");
  return data;
}

// --- Offline Queue & Network Status ---

function loadOfflineQueue() {
  try {
    state.offlineQueue = JSON.parse(localStorage.getItem(LS_OFFLINE_QUEUE) || "[]");
  } catch {
    state.offlineQueue = [];
  }
  updateNetworkUi();
}

function saveOfflineQueue() {
  localStorage.setItem(LS_OFFLINE_QUEUE, JSON.stringify(state.offlineQueue));
  updateNetworkUi();
}

function updateNetworkUi() {
  const badge = document.getElementById("netBadge");
  const syncBtn = document.getElementById("btnSyncQueue");
  const online = navigator.onLine;
  badge.textContent = online ? "Online" : "Offline";
  badge.className = `pill ${online ? "pill-green" : "pill-amber"}`;

  if (state.offlineQueue.length > 0) {
    syncBtn.style.display = "inline-flex";
    syncBtn.textContent = `Sincronizar (${state.offlineQueue.length})`;
  } else {
    syncBtn.style.display = "none";
  }
}

async function flushOfflineQueue() {
  if (!navigator.onLine || state.offlineQueue.length === 0) return;
  const remaining = [];
  let synced = 0;
  for (const item of state.offlineQueue) {
    try {
      await api("/api/workouts", { method: "POST", body: JSON.stringify(item) });
      synced++;
    } catch {
      remaining.push(item);
    }
  }
  state.offlineQueue = remaining;
  saveOfflineQueue();
  if (synced > 0) {
    showToast(`${synced} treino(s) sincronizado(s)!`);
    await loadBootstrap();
  }
}

// --- Wake Lock & Rest Timer Audio/Vibrate ---

async function acquireWakeLock() {
  try {
    if ("wakeLock" in navigator && !state.wakeLock) {
      state.wakeLock = await navigator.wakeLock.request("screen");
      state.wakeLock.addEventListener("release", () => {
        state.wakeLock = null;
      });
    }
  } catch {
    // Ignore unsupported devices
  }
}

function releaseWakeLock() {
  if (state.wakeLock) {
    state.wakeLock.release().catch(() => {});
    state.wakeLock = null;
  }
}

function playBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    [0, 0.22].forEach((delay) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.18, ctx.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + delay);
      osc.stop(ctx.currentTime + delay + 0.17);
    });
  } catch {
    // Ignore audio errors
  }
}

function startRestTimer(seconds) {
  if (!seconds || seconds <= 0) return;
  state.restEndTime = Date.now() + seconds * 1000;
  state.restTotalMs = seconds * 1000;
  document.getElementById("restBar").classList.add("visible");
  updateRestDisplay();
  clearInterval(state.restInterval);
  state.restInterval = setInterval(updateRestDisplay, 250);
}

function updateRestDisplay() {
  const remainingSec = Math.ceil((state.restEndTime - Date.now()) / 1000);
  if (remainingSec <= 0) {
    stopRestTimer();
    playBeep();
    if (navigator.vibrate) navigator.vibrate([200, 100, 200, 100, 400]);
    showToast("Descanso finalizado!");
    return;
  }
  document.getElementById("restCountdown").textContent = formatDurationMMSS(remainingSec);
  const frac = Math.min(1, Math.max(0, (state.restEndTime - Date.now()) / Math.max(state.restTotalMs, 1)));
  document.getElementById("restProgress").style.transform = `scaleX(${frac})`;
}

function stopRestTimer() {
  clearInterval(state.restInterval);
  state.restInterval = null;
  state.restEndTime = 0;
  document.getElementById("restBar").classList.remove("visible");
}

// --- Bootstrap & Rendering ---

async function loadBootstrap() {
  try {
    const data = await api("/api/bootstrap");
    localStorage.setItem(LS_BOOTSTRAP, JSON.stringify(data));
    applyBootstrapData(data);
  } catch (err) {
    const cached = localStorage.getItem(LS_BOOTSTRAP);
    if (cached) {
      applyBootstrapData(JSON.parse(cached));
      showToast("Modo offline: dados em cache carregados.");
    } else {
      showToast(err.message || "Falha ao carregar dados.");
    }
  }
}

function applyBootstrapData(data) {
  state.exercises = data.exercises || [];
  state.routines = data.routines || [];
  state.recentWorkouts = data.recentWorkouts || [];
  state.lastSetsByExercise = data.lastSetsByExercise || {};
  state.measurements = data.measurements || [];
  state.profile = data.profile || {};

  renderRoutines();
  renderHistory();
  renderMeasurements();
  renderProfileForm();
  renderCatalog();
  populateProgressExercises();
  loadAnalytics();
}

function setsSummary(re) {
  const n = re.sets.length;
  const s = re.sets[0] || {};
  if (re.category === "distance_duration") {
    return s.targetDurationSeconds ? formatDurationMMSS(s.targetDurationSeconds) : `${n}×`;
  }
  if (re.category === "duration") {
    return `${n}× ${formatDurationMMSS(s.targetDurationSeconds || 0)}`;
  }
  const reps = s.targetReps ?? s.targetRepsMax;
  return reps ? `${n}×${reps}` : `${n}×`;
}

function pickNextRoutine() {
  const routines = state.routines;
  if (routines.length === 0) return { routine: null, last: null };
  const last = state.recentWorkouts[0] || null;
  if (!last) return { routine: routines[0], last: null };
  let idx = routines.findIndex((r) => r.id === last.routineId);
  if (idx === -1) idx = routines.findIndex((r) => r.title.toLowerCase() === (last.title || "").toLowerCase());
  const next = idx === -1 ? routines[0] : routines[(idx + 1) % routines.length];
  return { routine: next, last };
}

function renderNextUp() {
  const el = document.getElementById("nextUp");
  const { routine, last } = pickNextRoutine();
  if (!routine) {
    el.innerHTML = "";
    return;
  }
  const when = last ? `Depois de ${last.title}, ${formatDateShort(last.startTime)}` : "Sua primeira ficha";
  const shown = routine.exercises.slice(0, 6);
  const extra = routine.exercises.length - shown.length;
  el.innerHTML = `
    <div class="next-up">
      <p class="next-up-when">${escapeHtml(when)}</p>
      <h2 class="next-up-title">${escapeHtml(routine.title)}</h2>
      <ul>
        ${shown.map((e) => `<li><span>${escapeHtml(e.exerciseTitle)}</span><span>${escapeHtml(setsSummary(e))}</span></li>`).join("")}
        ${extra > 0 ? `<li><span>e mais ${extra}</span><span></span></li>` : ""}
      </ul>
      <button class="btn btn-chalk" onclick="window.startWorkoutFromRoutine('${routine.id}')">Iniciar treino</button>
    </div>
  `;
}

function renderRoutines() {
  renderNextUp();
  const el = document.getElementById("routinesList");
  if (state.routines.length === 0) {
    el.innerHTML = `<p class="muted">Você ainda não tem fichas. Crie uma ou importe o CSV do Hevy na aba Dados.</p>`;
    return;
  }
  el.innerHTML = state.routines
    .map((r) => {
      const preview = r.exercises.map((e) => e.exerciseTitle).join(", ");
      return `
        <div class="routine-card">
          <div class="space-between">
            <strong>${escapeHtml(r.title)}</strong>
            <div class="row">
              <button class="btn btn-sm" onclick="window.openRoutineEditor('${r.id}')">Editar</button>
              <button class="btn btn-sm btn-primary" onclick="window.startWorkoutFromRoutine('${r.id}')">Iniciar</button>
            </div>
          </div>
          <div class="routine-exercises-preview">${escapeHtml(preview || "Sem exercícios")}</div>
        </div>
      `;
    })
    .join("");
}

function renderHistory() {
  const merged = [...state.offlineQueue.map((q) => ({ ...q, _pending: true })), ...state.recentWorkouts];
  document.getElementById("historyStats").textContent = `${merged.length} treino${merged.length === 1 ? "" : "s"} registrado${merged.length === 1 ? "" : "s"}`;
  const el = document.getElementById("workoutsList");
  if (merged.length === 0) {
    el.innerHTML = `<p class="muted">Nenhum treino registrado ainda. Termine um treino para ele aparecer aqui.</p>`;
    return;
  }
  el.innerHTML = merged
    .map((w) => {
      const mins = Math.round((w.durationSeconds || 0) / 60);
      const exLines = (w.exercises || [])
        .map((ex) => {
          const validSets = (ex.sets || []).filter((s) => s.setType !== "warmup");
          const first = validSets[0] || ex.sets?.[0];
          let best = "";
          if (first?.weightKg != null && first?.reps != null) best = `${first.weightKg}kg × ${first.reps}`;
          else if (first?.distanceKm != null) best = `${first.distanceKm}km`;
          else if (first?.durationSeconds != null) best = formatDurationMMSS(first.durationSeconds);
          return `<div class="history-ex"><span>${ex.sets.length}× ${escapeHtml(ex.exerciseTitle || "")}</span><span>${best}</span></div>`;
        })
        .join("");
      return `
        <div class="card">
          <div class="space-between" style="margin-bottom:6px;">
            <div>
              <h3>${escapeHtml(w.title)}</h3>
              <div class="muted">${escapeHtml(formatDateBr(w.startTime))}, ${mins} min ${w._pending ? `<span class="pill pill-amber" style="margin-left:6px;">Aguardando sincronizar</span>` : ""}</div>
            </div>
            ${!w._pending ? `<button class="btn btn-sm btn-danger" onclick="window.deleteWorkout('${w.id}')">Excluir</button>` : ""}
          </div>
          <div style="margin-top:8px;">${exLines}</div>
        </div>
      `;
    })
    .join("");
}

window.deleteWorkout = async (id) => {
  if (!confirm("Excluir este treino do histórico?")) return;
  try {
    await api(`/api/workouts/${encodeURIComponent(id)}`, { method: "DELETE" });
    showToast("Treino excluído.");
    await loadBootstrap();
  } catch (err) {
    showToast(err.message);
  }
};

// --- Active Workout Engine ---

function saveActiveWorkoutLocal() {
  if (state.activeWorkout) {
    localStorage.setItem(LS_ACTIVE_WORKOUT, JSON.stringify(state.activeWorkout));
  } else {
    localStorage.removeItem(LS_ACTIVE_WORKOUT);
  }
  updateResumeBanner();
}

function updateResumeBanner() {
  const banner = document.getElementById("resumeBanner");
  if (state.activeWorkout) {
    banner.style.display = "block";
    document.getElementById("resumeBannerText").textContent =
      `${state.activeWorkout.title} · ${state.activeWorkout.exercises.length} exercício(s)`;
  } else {
    banner.style.display = "none";
  }
}

window.startWorkoutFromRoutine = (routineId) => {
  const routine = state.routines.find((r) => r.id === routineId);
  if (!routine) return;
  const exercises = routine.exercises.map((re) => {
    const prev = state.lastSetsByExercise[re.exerciseId];
    return {
      exerciseId: re.exerciseId,
      exerciseTitle: re.exerciseTitle,
      category: re.category,
      restSeconds: re.restSeconds ?? 90,
      notes: "",
      sets: re.sets.map((s, idx) => {
        const prevSet = prev?.sets?.[idx];
        return {
          setType: s.setType || "normal",
          weightKg: prevSet?.weightKg ?? s.targetWeightKg ?? null,
          reps: prevSet?.reps ?? s.targetReps ?? s.targetRepsMax ?? null,
          distanceKm: prevSet?.distanceKm ?? s.targetDistanceKm ?? null,
          durationSeconds: prevSet?.durationSeconds ?? s.targetDurationSeconds ?? null,
          rpe: prevSet?.rpe ?? s.targetRpe ?? null,
          done: false,
        };
      }),
    };
  });

  openActiveWorkout({
    clientId: crypto.randomUUID ? crypto.randomUUID() : `cli_${Date.now()}`,
    routineId: routine.id,
    title: routine.title,
    startTimeMs: Date.now(),
    startTime: localIsoNow(),
    exercises,
  });
};

function startEmptyWorkout() {
  openActiveWorkout({
    clientId: crypto.randomUUID ? crypto.randomUUID() : `cli_${Date.now()}`,
    routineId: null,
    title: "Treino Livre",
    startTimeMs: Date.now(),
    startTime: localIsoNow(),
    exercises: [],
  });
}

function openActiveWorkout(workout) {
  state.activeWorkout = workout;
  saveActiveWorkoutLocal();
  document.getElementById("activeWorkoutTitle").textContent = workout.title;
  document.getElementById("workoutOverlay").classList.add("open");
  acquireWakeLock();
  renderActiveWorkout();
  clearInterval(state.workoutClockInterval);
  const updateClock = () => {
    const elapsed = Math.floor((Date.now() - state.activeWorkout.startTimeMs) / 1000);
    document.getElementById("activeWorkoutClock").textContent = formatDurationMMSS(elapsed);
  };
  updateClock();
  state.workoutClockInterval = setInterval(updateClock, 1000);
}

function formatPrevSet(prevSet, category) {
  if (!prevSet) return "—";
  if (category === "distance_duration") {
    return `${prevSet.distanceKm ?? 0} km, ${formatDurationMMSS(prevSet.durationSeconds || 0)}`;
  }
  if (category === "duration") {
    return formatDurationMMSS(prevSet.durationSeconds || 0);
  }
  if (category === "bodyweight_reps") {
    return `${prevSet.reps ?? 0} reps`;
  }
  return `${prevSet.weightKg ?? 0} × ${prevSet.reps ?? 0}`;
}

function renderActiveWorkout() {
  const container = document.getElementById("activeExercisesContainer");
  const w = state.activeWorkout;
  if (!w) return;
  if (w.exercises.length === 0) {
    container.innerHTML = `<p class="muted">Este treino ainda não tem exercícios. Adicione o primeiro abaixo.</p>`;
    return;
  }

  container.innerHTML = w.exercises
    .map((ex, exIdx) => {
      const prev = state.lastSetsByExercise[ex.exerciseId];
      const isCardio = ex.category === "distance_duration";
      const isDuration = ex.category === "duration";
      const gridClass = isCardio ? "set-grid cardio-grid" : isDuration ? "set-grid duration-grid" : "set-grid";

      const headCols = isCardio
        ? `<div>Série</div><div>Anterior</div><div>km</div><div>mm:ss</div><div></div>`
        : isDuration
          ? `<div>Série</div><div>Anterior</div><div>mm:ss</div><div></div>`
          : `<div>Série</div><div>Anterior</div><div>kg</div><div>Reps</div><div></div>`;

      const rows = ex.sets
        .map((s, sIdx) => {
          const badge = SET_BADGE_MAP[s.setType] || SET_BADGE_MAP.normal;
          const prevLabel = formatPrevSet(prev?.sets?.[sIdx], ex.category);
          const inputs = isCardio
            ? `<input class="set-input" type="number" step="0.1" value="${s.distanceKm ?? ""}" onchange="window.updateSetField(${exIdx},${sIdx},'distanceKm',this.value)" placeholder="km" />
               <input class="set-input" type="text" value="${s.durationSeconds != null ? formatDurationMMSS(s.durationSeconds) : ""}" onchange="window.updateSetDuration(${exIdx},${sIdx},this.value)" placeholder="10:00" />`
            : isDuration
              ? `<input class="set-input" type="text" value="${s.durationSeconds != null ? formatDurationMMSS(s.durationSeconds) : ""}" onchange="window.updateSetDuration(${exIdx},${sIdx},this.value)" placeholder="00:45" />`
              : `<input class="set-input" type="number" step="0.5" value="${s.weightKg ?? ""}" onchange="window.updateSetField(${exIdx},${sIdx},'weightKg',this.value)" placeholder="kg" />
                 <input class="set-input" type="number" step="1" value="${s.reps ?? ""}" onchange="window.updateSetField(${exIdx},${sIdx},'reps',this.value)" placeholder="reps" />`;

          return `
            <div class="${gridClass} ${s.done ? "set-row-done" : ""}">
              <button type="button" class="set-badge ${badge.cls}" onclick="window.cycleSetType(${exIdx},${sIdx})">${sIdx + 1}${badge.label === "N" ? "" : badge.label}</button>
              <div class="prev-cell">${escapeHtml(prevLabel)}</div>
              ${inputs}
              <button type="button" class="check-btn ${s.done ? "done" : ""}" aria-label="Concluir série ${sIdx + 1}" onclick="window.toggleSetDone(${exIdx},${sIdx})">${CHECK_SVG}</button>
            </div>
          `;
        })
        .join("");

      return `
        <div class="exercise-block">
          <div class="exercise-head">
            <div>
              <div class="exercise-name">${escapeHtml(ex.exerciseTitle)}</div>
              <div class="muted">Descanso de ${ex.restSeconds}s</div>
            </div>
            <button type="button" class="btn btn-sm btn-quiet" onclick="window.removeWorkoutEx(${exIdx})">Remover</button>
          </div>
          <input class="exercise-note" value="${escapeHtml(ex.notes || "")}" onchange="window.updateExNotes(${exIdx}, this.value)" placeholder="Nota do exercício (ajuste de banco, dor, carga fácil)" />
          <div class="${gridClass} set-grid-head">${headCols}</div>
          ${rows}
          <div class="row" style="margin-top:10px;">
            <button type="button" class="btn btn-sm" style="flex:1;" onclick="window.addWorkoutSet(${exIdx})">Adicionar série</button>
            <button type="button" class="btn btn-sm" onclick="window.removeWorkoutSet(${exIdx})">Remover série</button>
          </div>
        </div>
      `;
    })
    .join("");
}

window.updateSetField = (exIdx, sIdx, field, val) => {
  const n = val === "" ? null : Number(val);
  state.activeWorkout.exercises[exIdx].sets[sIdx][field] = Number.isFinite(n) ? n : null;
  saveActiveWorkoutLocal();
};

window.updateSetDuration = (exIdx, sIdx, val) => {
  state.activeWorkout.exercises[exIdx].sets[sIdx].durationSeconds = parseMMSS(val);
  saveActiveWorkoutLocal();
};

window.updateExNotes = (exIdx, val) => {
  state.activeWorkout.exercises[exIdx].notes = val;
  saveActiveWorkoutLocal();
};

window.cycleSetType = (exIdx, sIdx) => {
  const s = state.activeWorkout.exercises[exIdx].sets[sIdx];
  const next = SET_TYPES[(SET_TYPES.indexOf(s.setType) + 1) % SET_TYPES.length];
  s.setType = next;
  saveActiveWorkoutLocal();
  renderActiveWorkout();
};

window.toggleSetDone = (exIdx, sIdx) => {
  const ex = state.activeWorkout.exercises[exIdx];
  const s = ex.sets[sIdx];
  s.done = !s.done;
  saveActiveWorkoutLocal();
  renderActiveWorkout();
  if (s.done && ex.restSeconds > 0) {
    startRestTimer(ex.restSeconds);
  }
};

window.addWorkoutSet = (exIdx) => {
  const sets = state.activeWorkout.exercises[exIdx].sets;
  const last = sets[sets.length - 1] || {};
  sets.push({
    setType: "normal",
    weightKg: last.weightKg ?? null,
    reps: last.reps ?? null,
    distanceKm: last.distanceKm ?? null,
    durationSeconds: last.durationSeconds ?? null,
    rpe: null,
    done: false,
  });
  saveActiveWorkoutLocal();
  renderActiveWorkout();
};

window.removeWorkoutSet = (exIdx) => {
  const sets = state.activeWorkout.exercises[exIdx].sets;
  if (sets.length <= 1) return;
  sets.pop();
  saveActiveWorkoutLocal();
  renderActiveWorkout();
};

window.removeWorkoutEx = (exIdx) => {
  state.activeWorkout.exercises.splice(exIdx, 1);
  saveActiveWorkoutLocal();
  renderActiveWorkout();
};

async function finishActiveWorkout() {
  const w = state.activeWorkout;
  if (!w) return;
  const payload = {
    clientId: w.clientId,
    routineId: w.routineId,
    title: w.title,
    startTime: w.startTime,
    endTime: localIsoNow(),
    durationSeconds: Math.max(60, Math.floor((Date.now() - w.startTimeMs) / 1000)),
    exercises: w.exercises
      .filter((ex) => ex.sets.length > 0)
      .map((ex) => ({
        exerciseId: ex.exerciseId,
        exerciseTitle: ex.exerciseTitle,
        notes: ex.notes,
        sets: ex.sets.map((s) => ({
          setType: s.setType,
          weightKg: s.weightKg,
          reps: s.reps,
          distanceKm: s.distanceKm,
          durationSeconds: s.durationSeconds,
          rpe: s.rpe,
        })),
      })),
  };

  stopRestTimer();
  clearInterval(state.workoutClockInterval);
  releaseWakeLock();
  document.getElementById("workoutOverlay").classList.remove("open");
  state.activeWorkout = null;
  saveActiveWorkoutLocal();

  try {
    if (!navigator.onLine) throw new Error("offline");
    await api("/api/workouts", { method: "POST", body: JSON.stringify(payload) });
    showToast("Treino salvo com sucesso!");
    await loadBootstrap();
  } catch {
    state.offlineQueue.push(payload);
    saveOfflineQueue();
    renderHistory();
    showToast("Sem sinal: treino salvo na fila offline!");
  }
}

// --- Exercise Picker ---

function openExercisePicker(onSelect) {
  state.pickerCallback = onSelect;
  document.getElementById("pickerSearch").value = "";
  renderPickerList("");
  document.getElementById("exercisePickerModal").classList.add("open");
  document.getElementById("pickerSearch").focus();
}

function renderPickerList(query) {
  const q = query.trim().toLowerCase();
  const filtered = state.exercises.filter(
    (e) =>
      !q ||
      e.title.toLowerCase().includes(q) ||
      (MUSCLE_LABELS[e.primaryMuscle] || "").toLowerCase().includes(q)
  );
  document.getElementById("pickerList").innerHTML = filtered
    .slice(0, 60)
    .map(
      (e) => `
      <div class="routine-card" style="cursor:pointer;" onclick="window.pickExercise('${e.id}')">
        <strong>${escapeHtml(e.title)}</strong>
        <div class="muted">${escapeHtml(MUSCLE_LABELS[e.primaryMuscle] || e.primaryMuscle)}, descanso de ${e.defaultRestSeconds}s</div>
      </div>
    `
    )
    .join("");
}

window.pickExercise = (id) => {
  const ex = state.exercises.find((e) => e.id === id);
  document.getElementById("exercisePickerModal").classList.remove("open");
  if (ex && state.pickerCallback) state.pickerCallback(ex);
};

// --- Routine Editor ---

window.openRoutineEditor = (routineId = null) => {
  const existing = routineId ? state.routines.find((r) => r.id === routineId) : null;
  state.editingRoutine = existing
    ? JSON.parse(JSON.stringify(existing))
    : { id: "", title: "", folder: "", notes: "", exercises: [] };

  document.getElementById("routineModalTitle").textContent = existing ? "Editar ficha" : "Nova ficha";
  document.getElementById("routineEditId").value = state.editingRoutine.id || "";
  document.getElementById("routineEditTitle").value = state.editingRoutine.title || "";
  document.getElementById("routineEditFolder").value = state.editingRoutine.folder || "";
  document.getElementById("routineEditNotes").value = state.editingRoutine.notes || "";
  renderRoutineExercisesEditor();
  document.getElementById("routineModal").classList.add("open");
};

function renderRoutineExercisesEditor() {
  const el = document.getElementById("routineExercisesEditor");
  const list = state.editingRoutine?.exercises || [];
  if (list.length === 0) {
    el.innerHTML = `<p class="muted">Nenhum exercício adicionado à ficha.</p>`;
    return;
  }
  el.innerHTML = list
    .map(
      (ex, idx) => `
      <div class="routine-card">
        <div class="space-between">
          <strong>${escapeHtml(ex.exerciseTitle)}</strong>
          <button type="button" class="btn btn-sm btn-danger" onclick="window.removeRoutineEx(${idx})">Remover</button>
        </div>
        <div class="row" style="margin-top:8px;">
          <div style="flex:1;"><label>Séries</label><input type="number" min="1" max="15" value="${ex.sets.length}" onchange="window.updateRoutineExSets(${idx}, this.value)" /></div>
          <div style="flex:1;"><label>Descanso (s)</label><input type="number" min="0" max="600" value="${ex.restSeconds ?? 90}" onchange="window.updateRoutineExRest(${idx}, this.value)" /></div>
        </div>
      </div>
    `
    )
    .join("");
}

window.removeRoutineEx = (idx) => {
  state.editingRoutine.exercises.splice(idx, 1);
  renderRoutineExercisesEditor();
};

window.updateRoutineExSets = (idx, count) => {
  const n = Math.min(Math.max(Number(count) || 1, 1), 15);
  const sets = state.editingRoutine.exercises[idx].sets;
  while (sets.length < n) sets.push({ setType: "normal", targetReps: 12 });
  while (sets.length > n) sets.pop();
};

window.updateRoutineExRest = (idx, val) => {
  state.editingRoutine.exercises[idx].restSeconds = Math.max(0, Number(val) || 90);
};

// --- Progress & Charts ---

async function loadAnalytics() {
  const days = Number(document.getElementById("analyticsPeriod").value || 365);
  const box = document.getElementById("muscleVolumeBox");
  try {
    const rep = await api(`/api/analytics?days=${days}`);
    if (!rep.muscleVolume || rep.muscleVolume.length === 0) {
      box.innerHTML = `<p class="muted">Sem séries suficientes no período.</p>`;
      return;
    }
    const maxVal = Math.max(...rep.muscleVolume.map((m) => m.weeklyEffectiveSets), 12);
    box.innerHTML = rep.muscleVolume
      .map((m) => {
        const pct = Math.min(100, Math.round((m.weeklyEffectiveSets / maxVal) * 100));
        const cls = m.status === "ótimo" ? "opt" : m.status === "moderado" ? "mod" : m.status === "alto" ? "high" : "";
        return `
          <div class="bar-row">
            <div class="bar-head">
              <strong>${escapeHtml(MUSCLE_LABELS[m.muscle] || m.muscle)}</strong>
              <span class="muted" style="margin:0;">${String(m.weeklyEffectiveSets).replace(".", ",")} séries por semana, volume ${m.status}</span>
            </div>
            <div class="bar-track"><div class="bar-fill ${cls}" style="width:${pct}%"></div></div>
          </div>
        `;
      })
      .join("");
  } catch {
    box.innerHTML = `<p class="muted">Disponível quando online.</p>`;
  }
}

function populateProgressExercises() {
  const sel = document.getElementById("progressExerciseSelect");
  const performedIds = new Set(Object.keys(state.lastSetsByExercise));
  const opts = state.exercises.filter((e) => performedIds.has(e.id));
  if (opts.length === 0) {
    sel.innerHTML = `<option value="">Nenhum exercício executado ainda</option>`;
    document.getElementById("exerciseChartBox").innerHTML = "";
    return;
  }
  sel.innerHTML = opts.map((e) => `<option value="${e.id}">${escapeHtml(e.title)}</option>`).join("");
  loadExerciseChart(opts[0].id);
}

async function loadExerciseChart(exId) {
  const box = document.getElementById("exerciseChartBox");
  if (!exId) return;
  try {
    const data = await api(`/api/exercises/${encodeURIComponent(exId)}/history?limit=15`);
    const pts = [...(data.sessions || [])].reverse().filter((s) => s.bestEstimated1Rm != null || s.bestWeightKg != null);
    if (pts.length === 0) {
      box.innerHTML = `<p class="muted">Sem dados numéricos de carga para gráfico.</p>`;
      return;
    }
    const values = pts.map((p) => p.bestEstimated1Rm ?? p.bestWeightKg ?? 0);
    const minV = Math.min(...values) * 0.9;
    const maxV = Math.max(...values) * 1.05 || 10;
    const w = 320;
    const h = 120;
    const coords = pts.map((p, i) => {
      const x = pts.length === 1 ? w / 2 : 16 + (i * (w - 32)) / (pts.length - 1);
      const y = h - 18 - ((values[i] - minV) / Math.max(maxV - minV, 1)) * (h - 36);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    box.innerHTML = `
      <div class="row" style="gap:28px; margin-bottom:10px;">
        <div><div class="big-number">${data.prs?.maxWeightKg ?? "-"}<small style="font-size:20px;"> kg</small></div><p class="muted" style="margin:0;">Maior carga</p></div>
        <div><div class="big-number">${data.prs?.maxEstimated1Rm ?? "-"}<small style="font-size:20px;"> kg</small></div><p class="muted" style="margin:0;">1RM estimado</p></div>
      </div>
      <div class="chart-box">
        <svg viewBox="0 0 ${w} ${h}" style="width:100%; height:130px; display:block;" role="img" aria-label="Evolução da carga">
          <polyline fill="none" stroke="#15181a" stroke-width="3" stroke-linejoin="round" points="${coords.join(" ")}" />
          ${coords.map((c) => {
            const [cx, cy] = c.split(",");
            return `<circle cx="${cx}" cy="${cy}" r="5" fill="#1b4fb5" />`;
          }).join("")}
        </svg>
      </div>
    `;
  } catch {
    box.innerHTML = `<p class="muted">Histórico indisponível offline.</p>`;
  }
}

function renderMeasurements() {
  const el = document.getElementById("measurementsList");
  if (state.measurements.length === 0) {
    el.innerHTML = `<p class="muted">Nenhuma medição registrada.</p>`;
    return;
  }
  el.innerHTML = state.measurements
    .slice(0, 10)
    .map(
      (m) => `
      <div class="routine-card">
        <div class="space-between">
          <span class="big-number">${m.weightKg != null ? `${String(m.weightKg).replace(".", ",")}<small style="font-size:20px;"> kg</small>` : "Medição"}</span>
          <span class="muted" style="margin:0;">${escapeHtml(formatDateShort(m.measuredAt))}</span>
        </div>
        ${m.fatPercent != null || m.waistCm != null ? `<div class="muted">${m.fatPercent != null ? `Gordura ${m.fatPercent}%` : ""}${m.fatPercent != null && m.waistCm != null ? ", " : ""}${m.waistCm != null ? `cintura ${m.waistCm} cm` : ""}</div>` : ""}
      </div>
    `
    )
    .join("");
}

function renderProfileForm() {
  const p = state.profile || {};
  document.getElementById("profGoal").value = p.goal || "";
  document.getElementById("profDays").value = p.weeklyDays ?? "";
  document.getElementById("profMinutes").value = p.sessionMinutes ?? "";
  document.getElementById("profInjuries").value = p.injuriesRestrictions || "";
  document.getElementById("profEquipment").value = p.availableEquipment || "";
  document.getElementById("profNotes").value = p.coachNotes || "";
}

function renderCatalog(filter = "") {
  const q = filter.trim().toLowerCase();
  const list = state.exercises.filter((e) => !q || e.title.toLowerCase().includes(q));
  document.getElementById("catalogList").innerHTML = list
    .slice(0, 50)
    .map(
      (e) => `
      <div style="padding:9px 0; border-bottom:1.5px solid var(--line);">
        <strong>${escapeHtml(e.title)}</strong>
        <span class="muted" style="margin-left:6px;">${escapeHtml(MUSCLE_LABELS[e.primaryMuscle] || e.primaryMuscle)}</span>
      </div>
    `
    )
    .join("");
}

// --- Event Wiring ---

function initEvents() {
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
      window.scrollTo(0, 0);
    });
  });

  document.getElementById("btnStartEmpty").addEventListener("click", startEmptyWorkout);
  document.getElementById("btnResumeWorkout").addEventListener("click", () => {
    if (state.activeWorkout) openActiveWorkout(state.activeWorkout);
  });
  document.getElementById("btnMinimizeWorkout").addEventListener("click", () => {
    document.getElementById("workoutOverlay").classList.remove("open");
    releaseWakeLock();
  });
  document.getElementById("btnDiscardWorkout").addEventListener("click", () => {
    if (!confirm("Descartar o treino em andamento?")) return;
    stopRestTimer();
    clearInterval(state.workoutClockInterval);
    releaseWakeLock();
    document.getElementById("workoutOverlay").classList.remove("open");
    state.activeWorkout = null;
    saveActiveWorkoutLocal();
  });
  document.getElementById("btnFinishWorkout").addEventListener("click", finishActiveWorkout);

  document.getElementById("btnAddExToWorkout").addEventListener("click", () => {
    openExercisePicker((ex) => {
      const prev = state.lastSetsByExercise[ex.id];
      const firstPrev = prev?.sets?.[0];
      state.activeWorkout.exercises.push({
        exerciseId: ex.id,
        exerciseTitle: ex.title,
        category: ex.category,
        restSeconds: ex.defaultRestSeconds ?? 90,
        notes: "",
        sets: [
          {
            setType: "normal",
            weightKg: firstPrev?.weightKg ?? null,
            reps: firstPrev?.reps ?? null,
            distanceKm: firstPrev?.distanceKm ?? null,
            durationSeconds: firstPrev?.durationSeconds ?? null,
            rpe: null,
            done: false,
          },
        ],
      });
      saveActiveWorkoutLocal();
      renderActiveWorkout();
    });
  });

  document.getElementById("btnRestMinus").addEventListener("click", () => {
    state.restEndTime -= 15000;
    updateRestDisplay();
  });
  document.getElementById("btnRestPlus").addEventListener("click", () => {
    state.restEndTime += 15000;
    state.restTotalMs += 15000;
    updateRestDisplay();
  });
  document.getElementById("btnRestSkip").addEventListener("click", stopRestTimer);

  document.getElementById("btnClosePicker").addEventListener("click", () => {
    document.getElementById("exercisePickerModal").classList.remove("open");
  });
  document.getElementById("pickerSearch").addEventListener("input", (e) => {
    renderPickerList(e.target.value);
  });

  document.getElementById("btnNewRoutine").addEventListener("click", () => window.openRoutineEditor());
  document.getElementById("btnCloseRoutineModal").addEventListener("click", () => {
    document.getElementById("routineModal").classList.remove("open");
  });
  document.getElementById("btnRoutineAddEx").addEventListener("click", () => {
    openExercisePicker((ex) => {
      state.editingRoutine.exercises.push({
        exerciseId: ex.id,
        exerciseTitle: ex.title,
        restSeconds: ex.defaultRestSeconds ?? 90,
        sets: [
          { setType: "normal", targetReps: 12 },
          { setType: "normal", targetReps: 12 },
          { setType: "normal", targetReps: 12 },
        ],
      });
      renderRoutineExercisesEditor();
    });
  });
  document.getElementById("routineForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("routineEditId").value;
    const payload = {
      title: document.getElementById("routineEditTitle").value,
      folder: document.getElementById("routineEditFolder").value,
      notes: document.getElementById("routineEditNotes").value,
      exercises: state.editingRoutine.exercises.map((ex) => ({
        exerciseId: ex.exerciseId,
        restSeconds: ex.restSeconds,
        notes: ex.notes || "",
        sets: ex.sets.map((s) => ({
          setType: s.setType || "normal",
          targetWeightKg: s.targetWeightKg ?? null,
          targetReps: s.targetReps ?? null,
          targetRepsMin: s.targetRepsMin ?? null,
          targetRepsMax: s.targetRepsMax ?? null,
          targetDistanceKm: s.targetDistanceKm ?? null,
          targetDurationSeconds: s.targetDurationSeconds ?? null,
        })),
      })),
    };
    try {
      if (id) await api(`/api/routines/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(payload) });
      else await api("/api/routines", { method: "POST", body: JSON.stringify(payload) });
      document.getElementById("routineModal").classList.remove("open");
      showToast("Ficha salva!");
      await loadBootstrap();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById("btnRefreshAll").addEventListener("click", loadBootstrap);
  document.getElementById("btnSyncQueue").addEventListener("click", flushOfflineQueue);
  document.getElementById("analyticsPeriod").addEventListener("change", loadAnalytics);
  document.getElementById("progressExerciseSelect").addEventListener("change", (e) => {
    loadExerciseChart(e.target.value);
  });

  document.getElementById("btnOpenMeasurement").addEventListener("click", () => {
    document.getElementById("measurementModal").classList.add("open");
  });
  document.getElementById("btnCloseMeasModal").addEventListener("click", () => {
    document.getElementById("measurementModal").classList.remove("open");
  });
  document.getElementById("measurementForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const numOrNull = (id) => {
      const v = document.getElementById(id).value;
      return v === "" ? null : Number(v);
    };
    try {
      await api("/api/measurements", {
        method: "POST",
        body: JSON.stringify({
          measuredAt: localIsoNow(),
          weightKg: numOrNull("measWeight"),
          fatPercent: numOrNull("measFat"),
          waistCm: numOrNull("measWaist"),
          abdomenCm: numOrNull("measAbdomen"),
          notes: document.getElementById("measNotes").value,
        }),
      });
      document.getElementById("measurementModal").classList.remove("open");
      document.getElementById("measurementForm").reset();
      showToast("Medição salva!");
      await loadBootstrap();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById("profileForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/profile", {
        method: "PUT",
        body: JSON.stringify({
          goal: document.getElementById("profGoal").value,
          weeklyDays: document.getElementById("profDays").value ? Number(document.getElementById("profDays").value) : null,
          sessionMinutes: document.getElementById("profMinutes").value ? Number(document.getElementById("profMinutes").value) : null,
          injuriesRestrictions: document.getElementById("profInjuries").value,
          availableEquipment: document.getElementById("profEquipment").value,
          coachNotes: document.getElementById("profNotes").value,
        }),
      });
      showToast("Perfil salvo!");
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById("btnImportHevy").addEventListener("click", async () => {
    const wFile = document.getElementById("csvWorkoutsFile").files[0];
    const mFile = document.getElementById("csvMeasurementsFile").files[0];
    if (!wFile && !mFile) {
      showToast("Selecione ao menos um arquivo CSV.");
      return;
    }
    const workoutsCsv = wFile ? await wFile.text() : undefined;
    const measurementsCsv = mFile ? await mFile.text() : undefined;
    const rebuildRoutines = document.getElementById("csvRebuildRoutines").checked;
    try {
      const res = await api("/api/import/hevy", {
        method: "POST",
        body: JSON.stringify({ workoutsCsv, measurementsCsv, rebuildRoutines }),
      });
      showToast(`Importado: ${res.summary.workoutsCreated} treino(s), ${res.summary.setsImported} série(s).`);
      await loadBootstrap();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById("catalogSearch").addEventListener("input", (e) => {
    renderCatalog(e.target.value);
  });
  document.getElementById("btnAddCustomExercise").addEventListener("click", () => {
    document.getElementById("customExModal").classList.add("open");
  });
  document.getElementById("btnCloseCustomEx").addEventListener("click", () => {
    document.getElementById("customExModal").classList.remove("open");
  });
  document.getElementById("customExForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/exercises", {
        method: "POST",
        body: JSON.stringify({
          title: document.getElementById("custExTitle").value,
          primaryMuscle: document.getElementById("custExMuscle").value,
          category: document.getElementById("custExCategory").value,
          defaultRestSeconds: Number(document.getElementById("custExRest").value || 90),
        }),
      });
      document.getElementById("customExModal").classList.remove("open");
      document.getElementById("customExForm").reset();
      showToast("Exercício criado!");
      await loadBootstrap();
    } catch (err) {
      showToast(err.message);
    }
  });

  window.addEventListener("online", () => {
    updateNetworkUi();
    flushOfflineQueue();
  });
  window.addEventListener("offline", updateNetworkUi);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.activeWorkout) {
      acquireWakeLock();
    }
  });
}

async function bootstrap() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register(`${BASE_PATH}/sw.js`).catch(() => {});
  }
  initEvents();
  loadOfflineQueue();

  try {
    const savedActive = localStorage.getItem(LS_ACTIVE_WORKOUT);
    if (savedActive) {
      state.activeWorkout = JSON.parse(savedActive);
      updateResumeBanner();
    }
  } catch {
    localStorage.removeItem(LS_ACTIVE_WORKOUT);
  }

  await loadBootstrap();
  if (navigator.onLine && state.offlineQueue.length > 0) {
    await flushOfflineQueue();
  }
}

bootstrap();
