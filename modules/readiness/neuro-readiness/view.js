/**
 * Vue SPA native NeuroReadiness 90s (`modules/readiness/neuro-readiness/view.js`).
 * - Protocole unique 90 s (PVT-B 60 s + Stroop Dynamique 30 s) avec mode Focus plein-écran.
 * - Synchronisation `requestAnimationFrame` + compteur live `ms` (`tabular-nums`), WakeLock best-effort.
 * - Chargement & fusion de l'historique Intervals.icu (`/wellness`) avec `neuro_history`,
 *   raccordement `ECOSYSTEM_ACTIVITY_LEDGER_V1` (`snc`, `source: "direct"`), `hubBridge.js`
 *   et fallback `GLOBAL_ATHLETE_VAULT_V1` (`neuro_cfg`).
 */

import { clearEl, h } from "../../../shared/dom.js";
import { fetchWellness } from "../../../shared/intervalsApi.js";
import {
  readIntervalsChartHistory,
  recordConfirmedIntervalsEntry,
} from "../../../shared/testHistorySync.js";
import { mountTestHistoryWidget } from "../../../shared/testHistoryWidget.js";
import {
  commitReadinessMeasurement,
  computeLocalZScore,
  flagFromZScore,
  formatReadinessFeedback,
  pushWellnessToIntervals,
  readLocalArray,
  resolveIntervalsCredentials,
  todayLocalIso,
  writeLocalArray,
} from "../readinessSync.js";

const HISTORY_KEY = "neuro_history";
const LOCAL_CFG_KEY = "neuro_cfg";
const COMBO_PVT_MS = 60000;
const COMBO_STROOP_MS = 30000;
const LAPSE_THRESHOLD_MS = 355;
const MAX_HISTORY_ITEMS = 365;
const INTERVALS_HISTORY_DAYS = 180;

const STROOP_COLORS = [
  { name: "ROUGE", hex: "#ef4444" },
  { name: "VERT", hex: "#22c55e" },
  { name: "BLEU", hex: "#38bdf8" },
  { name: "JAUNE", hex: "#facc15" },
];

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {{ update: () => void, destroy: () => void } | null} */
let activeHistoryWidget = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let pendingTimer = null;
/** @type {number | null} */
let liveRafId = null;
/** @type {{ release?: () => Promise<void> } | null} */
let wakeLockSentinel = null;
/** @type {((active: boolean) => void) | null} */
let activeFocusSetter = null;
let activeMountToken = 0;

function toFinitePos(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function toFiniteNum(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Extrait et normalise les mesures NeuroReadiness (PVT / Stroop / Z-score)
 * depuis une liste d'enregistrements Wellness Intervals.icu ou snapshot Lakehouse.
 * @param {unknown} records
 * @returns {Array<Record<string, unknown>>}
 */
export function extractNeuroEntriesFromIntervalsWellness(records) {
  if (!Array.isArray(records)) return [];
  const out = [];
  for (const row of records) {
    if (!row || typeof row !== "object") continue;
    const rawDate = String(row.id ?? row.date ?? "").trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) continue;

    const pvtMedian = toFinitePos(row.PvtMedian ?? row.pvtMedian ?? row.pvt_median);
    if (pvtMedian === null) continue;

    const pvtLapses = toFiniteNum(row.PvtLapses ?? row.pvtLapses ?? row.pvt_lapses) ?? 0;
    const stroopIES = toFinitePos(row.StroopIES ?? row.stroopIES ?? row.stroop_ies);
    const stroopAcc = toFiniteNum(row.StroopAcc ?? row.stroopAcc ?? row.stroop_acc);
    const pvtSpeed = toFinitePos(row.PvtSpeed ?? row.pvtSpeed ?? row.pvt_speed);
    const z = toFiniteNum(row.CognitiveZ ?? row.cognitiveZ ?? row.cognitive_z ?? row.z);

    const flag =
      pvtLapses >= 2 || pvtMedian >= 285
        ? "RED"
        : pvtLapses >= 1
          ? "AMBER"
          : z !== null
            ? flagFromZScore(z, false)
            : "GREEN";

    out.push({
      date: rawDate,
      protocol: "combo90",
      pvtMedian: Math.round(pvtMedian),
      ...(pvtSpeed !== null ? { pvtSpeed: Math.round(pvtSpeed * 100) / 100 } : {}),
      pvtLapses: Math.max(0, Math.round(pvtLapses)),
      falseStarts: 0,
      ...(stroopIES !== null ? { stroopIES: Math.round(stroopIES) } : {}),
      ...(stroopAcc !== null ? { stroopAcc: Math.round(stroopAcc) } : {}),
      z,
      flag,
      source: "intervals",
    });
  }
  return out;
}

/**
 * Fusionne et déduplique par date (`YYYY-MM-DD`) l'historique local `neuro_history`
 * et les points importés depuis Intervals.icu (tri décroissant par date).
 * @param {Array<Record<string, unknown>>} localEntries
 * @param {Array<Record<string, unknown>>} remoteEntries
 * @param {number} [maxItems=365]
 */
export function mergeNeuroHistory(localEntries = [], remoteEntries = [], maxItems = MAX_HISTORY_ITEMS) {
  /** @type {Map<string, Record<string, unknown>>} */
  const byDate = new Map();

  if (Array.isArray(remoteEntries)) {
    for (const r of remoteEntries) {
      const d = String(r?.date ?? "").trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      if (toFinitePos(r?.pvtMedian) === null) continue;
      byDate.set(d, { ...r, date: d });
    }
  }

  if (Array.isArray(localEntries)) {
    for (const l of localEntries) {
      const d = String(l?.date ?? "").trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      if (toFinitePos(l?.pvtMedian) === null) continue;
      const existing = byDate.get(d);
      if (existing) {
        // Priorité aux détails locaux (ex: pvtSpeed, falseStarts, stroopAcc) tout en complétant depuis Intervals
        byDate.set(d, {
          ...existing,
          ...l,
          date: d,
          stroopIES: l.stroopIES ?? existing.stroopIES,
          stroopAcc: l.stroopAcc ?? existing.stroopAcc,
          z: l.z ?? existing.z,
          pvtLapses: l.pvtLapses ?? existing.pvtLapses ?? 0,
        });
      } else {
        byDate.set(d, { ...l, date: d });
      }
    }
  }

  return Array.from(byDate.values())
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, maxItems);
}

/**
 * Charge l'historique NeuroReadiness depuis l'API Wellness Intervals.icu,
 * fusionne/déduplique avec `neuro_history` et persiste localement.
 */
export async function syncNeuroHistoryFromIntervals({
  storageImpl = null,
  fetchImpl = globalThis.fetch,
  navigatorImpl = typeof navigator !== "undefined" ? navigator : null,
  days = INTERVALS_HISTORY_DAYS,
  now = new Date(),
  bundleDaily = null,
} = {}) {
  let local = readLocalArray(HISTORY_KEY, storageImpl);

  // Enrichissement instantané hors-réseau depuis le snapshot Lakehouse si disponible
  if (Array.isArray(bundleDaily) && bundleDaily.length > 0) {
    const fromBundle = extractNeuroEntriesFromIntervalsWellness(bundleDaily);
    if (fromBundle.length > 0) {
      local = mergeNeuroHistory(local, fromBundle, MAX_HISTORY_ITEMS);
      writeLocalArray(HISTORY_KEY, local, MAX_HISTORY_ITEMS, storageImpl);
    }
  }

  const creds = resolveIntervalsCredentials({ localConfigKey: LOCAL_CFG_KEY, storageImpl });
  if (!creds.configured || typeof fetchImpl !== "function") {
    return {
      ok: false,
      skipped: true,
      offline: false,
      imported: 0,
      entries: local,
      message: "Intervals.icu non configuré (historique local).",
    };
  }
  if (navigatorImpl && navigatorImpl.onLine === false) {
    return {
      ok: false,
      skipped: true,
      offline: true,
      imported: 0,
      entries: local,
      message: "Hors-ligne : historique local affiché.",
    };
  }

  const newest = todayLocalIso(now);
  const oldestDate = new Date(now.getTime() - Math.max(14, Number(days) || INTERVALS_HISTORY_DAYS) * 86_400_000);
  const oldest = todayLocalIso(oldestDate);

  try {
    const records = await fetchWellness({
      oldest,
      newest,
      athleteId: creds.athleteId,
      apiKey: creds.apiKey,
      storageImpl,
      fetchImpl,
      maxRetries: 1,
    });
    const remote = extractNeuroEntriesFromIntervalsWellness(records);
    for (const r of remote) {
      recordConfirmedIntervalsEntry("neuro", r, storageImpl);
    }
    const merged = mergeNeuroHistory(local, remote, MAX_HISTORY_ITEMS);
    writeLocalArray(HISTORY_KEY, merged, MAX_HISTORY_ITEMS, storageImpl);
    return {
      ok: true,
      skipped: false,
      offline: false,
      imported: remote.length,
      entries: merged,
      message:
        remote.length > 0
          ? `Historique Intervals.icu synchronisé (${remote.length} mesure${remote.length > 1 ? "s" : ""}).`
          : "Intervals.icu connecté (aucune mesure Neuro sur la période).",
    };
  } catch {
    return {
      ok: false,
      skipped: false,
      offline: false,
      imported: 0,
      entries: local,
      message: "Historique Intervals.icu indisponible (local affiché).",
    };
  }
}

function clearTimersAndLocks() {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  if (liveRafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(liveRafId);
    liveRafId = null;
  }
  if (wakeLockSentinel && typeof wakeLockSentinel.release === "function") {
    wakeLockSentinel.release().catch(() => {});
    wakeLockSentinel = null;
  }
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function shuffleArray(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function mount(container, ctx = {}) {
  unmount();
  activeMountToken += 1;
  const myMountToken = activeMountToken;
  activeContainer = container;
  activeFocusSetter = typeof ctx.setFocusMode === "function" ? ctx.setFocusMode : null;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;

  let history = readLocalArray(HISTORY_KEY, storage);
  let phase = "idle"; // idle | pvt_wait | pvt_go | pvt_lock | transition | stroop_active | stroop_lock | done
  let trials = [];
  let falseStarts = 0;
  let stroopRTs = [];
  let stroopErrors = 0;
  let stroopTotal = 0;
  let currentStroopTarget = "";
  let currentStroopMapping = [];
  let phaseStartedAt = 0;
  let stimulusAt = 0;
  let lastIntervalsPatch = null;
  let lastSavedDate = todayLocalIso();

  const btnAbort = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm", hidden: true }, "✕ Quitter")
  );
  const btnSyncHistory = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "↻ Sync Intervals")
  );
  const btnOpenKeys = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "⚙ Clés")
  );
  const retryIcuBtn = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-sm", hidden: true }, "🔄 Renvoyer Intervals")
  );

  const baselineLine = h("p", { __doc: doc, className: "native-meta-line tabular-nums" });
  const icuStatusBadge = h("span", { __doc: doc, className: "readiness-icu-pill" });

  const progressFill = h("div", { __doc: doc, className: "neuro-progress-fill" });
  const progressBar = h("div", { __doc: doc, className: "neuro-progress-bar" }, progressFill);
  const phaseLabel = h("span", { __doc: doc, className: "neuro-phase-title" }, "Prêt — Protocole 90s");
  const progressText = h("span", { __doc: doc, className: "tabular-nums" }, "PVT 60s + Stroop 30s");
  const testHeader = h("div", { __doc: doc, className: "neuro-test-header" }, phaseLabel, progressText, btnAbort);

  const liveCounter = h("span", { __doc: doc, className: "pvt-live-counter tabular-nums" }, "PRÊT");
  const padSubtext = h("span", { __doc: doc, className: "pvt-pad-sub" }, "Appuie pour démarrer (PVT-B 60s + Stroop 30s)");
  const padBtn = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        __doc: doc,
        type: "button",
        className: "pvt-pad",
        dataset: { state: "idle" },
      },
      liveCounter,
      padSubtext
    )
  );

  const stroopWordEl = h("div", { __doc: doc, className: "stroop-word", hidden: true }, "ROUGE");
  const stroopButtons = Array.from({ length: 4 }, (_, idx) =>
    /** @type {HTMLButtonElement} */ (
      h("button", { __doc: doc, type: "button", className: "stroop-btn", dataset: { idx: String(idx) } }, "")
    )
  );
  const stroopPad = h("div", { __doc: doc, className: "stroop-pad", hidden: true }, ...stroopButtons);

  const metricsBox = h("div", { __doc: doc, className: "native-kpi-row native-kpi-row-compact" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const historyList = h("ul", { __doc: doc, className: "native-history-list" });

  function setFocus(active) {
    activeFocusSetter?.(active);
    btnAbort.hidden = !active;
  }

  function setProgressPct(pct) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (progressFill.style) {
      progressFill.style.width = `${clamped}%`;
    }
  }

  function updateIcuBadge() {
    const creds = resolveIntervalsCredentials({ localConfigKey: LOCAL_CFG_KEY, storageImpl: storage });
    if (creds.configured) {
      const originLabel = creds.source === "vault" ? "Coffre-fort" : creds.source === "local" ? "Config locale" : "Mixte";
      icuStatusBadge.dataset.tone = "ok";
      icuStatusBadge.textContent = `Intervals : prêt (${originLabel})`;
    } else {
      icuStatusBadge.dataset.tone = "warn";
      icuStatusBadge.textContent = "Intervals : local seul";
    }
  }

  function renderBaseline() {
    const recent = history.slice(0, 28);
    if (recent.length === 0) {
      baselineLine.textContent = "Baseline 28j : aucune mesure — pouce à 5 mm de l'écran.";
      return;
    }
    const pvtVals = recent.map((r) => Number(r?.pvtMedian)).filter((n) => Number.isFinite(n) && n > 0);
    const iesVals = recent.map((r) => Number(r?.stroopIES)).filter((n) => Number.isFinite(n) && n > 0);
    const pvtBase = pvtVals.length ? `${Math.round(pvtVals.reduce((a, b) => a + b, 0) / pvtVals.length)} ms` : "—";
    const iesBase = iesVals.length ? ` · Stroop IES ${Math.round(iesVals.reduce((a, b) => a + b, 0) / iesVals.length)} ms` : "";
    baselineLine.textContent = `Baseline 28j : PVT ${pvtBase}${iesBase} (${recent.length} j)`;
  }

  function renderMetrics(lastResult = null) {
    clearEl(metricsBox);
    const rec = lastResult || history[0] || null;
    const speedStr = rec?.pvtSpeed != null ? `${Number(rec.pvtSpeed).toFixed(2)} s⁻¹` : "—";
    const stroopStr =
      rec?.stroopIES != null && rec.stroopIES > 0
        ? `${Math.round(rec.stroopIES)} ms (${rec.stroopAcc ?? "—"}%)`
        : "—";
    const cards = [
      ["Médiane PVT", rec?.pvtMedian != null ? `${Math.round(rec.pvtMedian)} ms` : "—", null],
      ["Vitesse 1/RT", speedStr, null],
      ["Lapses / Faux", rec?.pvtLapses != null ? `${rec.pvtLapses} / ${rec.falseStarts ?? 0}` : "—", null],
      ["Stroop IES", stroopStr, null],
      ["Z-score SNC", rec?.z != null ? `${rec.z >= 0 ? "+" : ""}${Number(rec.z).toFixed(2)}` : "n/a", null],
      ["Drapeau SNC", rec?.flag || "—", rec?.flag || null],
    ];
    for (const [label, val, flagTone] of cards) {
      metricsBox.appendChild(
        h(
          "div",
          { __doc: doc, className: "native-kpi-card", dataset: flagTone ? { flag: flagTone } : undefined },
          h("span", { __doc: doc, className: "native-kpi-label" }, label),
          h("strong", { __doc: doc, className: "native-kpi-value" }, val)
        )
      );
    }
  }

  function renderHistory() {
    clearEl(historyList);
    if (history.length === 0) {
      historyList.appendChild(
        h("li", { __doc: doc, className: "native-empty" }, "Aucun test NeuroReadiness enregistré.")
      );
      return;
    }
    for (const item of history.slice(0, 7)) {
      const stroopSuffix = item.stroopIES ? ` · IES ${Math.round(Number(item.stroopIES))}ms` : "";
      historyList.appendChild(
        h(
          "li",
          { __doc: doc, className: "native-history-item" },
          h("span", { __doc: doc }, String(item.date ?? "")),
          h(
            "strong",
            { __doc: doc, className: "tabular-nums" },
            `PVT ${Math.round(Number(item.pvtMedian ?? 0))} ms · ${item.pvtLapses ?? 0} lapse(s)${stroopSuffix} · ${item.flag ?? ""}`
          )
        )
      );
    }
  }

  async function refreshIntervalsHistory({ announce = false } = {}) {
    btnSyncHistory.disabled = true;
    const bundleDaily = ctx.getBundle?.()?.cockpit_today?.daily_28d ?? null;
    const res = await syncNeuroHistoryFromIntervals({
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
      bundleDaily,
    });
    if (activeMountToken !== myMountToken) return;
    btnSyncHistory.disabled = false;
    history = res.entries;
    updateIcuBadge();
    renderBaseline();
    renderMetrics();
    renderHistory();
    activeHistoryWidget?.update();
    if (announce || res.ok) {
      icuStatusBadge.dataset.tone = res.ok ? "ok" : res.offline || res.skipped ? "warn" : "error";
      if (res.ok && res.imported > 0) {
        icuStatusBadge.textContent = `Intervals : ${res.imported} j synchronisé${res.imported > 1 ? "s" : ""}`;
      }
      if (announce) {
        feedbackEl.dataset.tone = res.ok ? "ok" : res.offline || res.skipped ? "warn" : "error";
        feedbackEl.textContent = res.message;
      }
    }
  }

  btnSyncHistory.addEventListener("click", () => {
    refreshIntervalsHistory({ announce: true }).catch(() => {});
  });

  btnOpenKeys.addEventListener("click", () => {
    if (typeof ctx.openSettings === "function") {
      ctx.openSettings();
    } else {
      feedbackEl.dataset.tone = "warn";
      feedbackEl.textContent = "Ouvre ⚙ Paramètres dans la barre haute pour configurer Intervals.icu.";
    }
  });

  function resetToIdle(message = "") {
    clearTimersAndLocks();
    phase = "idle";
    setFocus(false);
    padBtn.hidden = false;
    padBtn.dataset.state = "idle";
    stroopWordEl.hidden = true;
    stroopPad.hidden = true;
    phaseLabel.textContent = "Prêt — Protocole 90s";
    liveCounter.textContent = "PRÊT";
    padSubtext.textContent = "Appuie pour démarrer (PVT-B 60s + Stroop 30s)";
    progressText.textContent = "PVT 60s + Stroop 30s";
    setProgressPct(0);
    if (message) {
      feedbackEl.dataset.tone = "warn";
      feedbackEl.textContent = message;
    }
  }

  btnAbort.addEventListener("click", () => {
    resetToIdle("Test interrompu — aucune mesure enregistrée.");
  });

  function updateLivePvtCounter() {
    if (phase !== "pvt_go") return;
    const elapsed = Math.max(0, Math.round(performance.now() - stimulusAt));
    liveCounter.textContent = String(elapsed);
    if (typeof requestAnimationFrame === "function") {
      liveRafId = requestAnimationFrame(updateLivePvtCounter);
    }
  }

  function scheduleNextPvtTrial() {
    clearTimersAndLocks();
    const elapsed = performance.now() - phaseStartedAt;
    if (elapsed >= COMBO_PVT_MS) {
      startStroopTransition();
      return;
    }
    setProgressPct((elapsed / COMBO_PVT_MS) * 50);
    progressText.textContent = `PVT : ${trials.length} essai${trials.length > 1 ? "s" : ""}`;

    phase = "pvt_wait";
    padBtn.dataset.state = "waiting";
    liveCounter.textContent = "+";
    padSubtext.textContent = "Attends le signal…";

    const delayMs = 1200 + Math.floor(Math.random() * 1900);
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      const trigger = (frameTime) => {
        if (phase !== "pvt_wait") return;
        phase = "pvt_go";
        stimulusAt = typeof frameTime === "number" ? frameTime : performance.now();
        padBtn.dataset.state = "go";
        padSubtext.textContent = "TAPE MAINTENANT !";
        updateLivePvtCounter();
      };
      if (typeof requestAnimationFrame === "function") {
        liveRafId = requestAnimationFrame(trigger);
      } else {
        trigger(performance.now());
      }
    }, delayMs);
  }

  function startStroopTransition() {
    clearTimersAndLocks();
    phase = "transition";
    phaseLabel.textContent = "Phase 2/2 : Stroop Dynamique (30s)";
    padBtn.dataset.state = "idle";
    liveCounter.textContent = "STROOP";
    padSubtext.textContent = "Touche la COULEUR de l'encre (départ 2s)…";
    feedbackEl.textContent = "";

    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      padBtn.hidden = true;
      stroopWordEl.hidden = false;
      stroopPad.hidden = false;
      phaseStartedAt = performance.now();
      scheduleNextStroopTrial();
    }, 1800);
  }

  function scheduleNextStroopTrial() {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    const elapsed = performance.now() - phaseStartedAt;
    if (elapsed >= COMBO_STROOP_MS) {
      finalizeSession().catch(() => {});
      return;
    }
    setProgressPct(50 + (elapsed / COMBO_STROOP_MS) * 50);
    progressText.textContent = `Stroop : ${stroopTotal}`;

    const ink = STROOP_COLORS[Math.floor(Math.random() * STROOP_COLORS.length)];
    const others = STROOP_COLORS.filter((c) => c.name !== ink.name);
    const word = others[Math.floor(Math.random() * others.length)];
    currentStroopTarget = ink.name;
    currentStroopMapping = shuffleArray(STROOP_COLORS);

    stroopButtons.forEach((btn, i) => {
      btn.textContent = currentStroopMapping[i].name;
    });

    if (stroopWordEl.style) stroopWordEl.style.visibility = "hidden";
    phase = "stroop_lock";
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      const reveal = (frameTime) => {
        stroopWordEl.textContent = word.name;
        if (stroopWordEl.style) {
          stroopWordEl.style.color = ink.hex;
          stroopWordEl.style.visibility = "visible";
        }
        stimulusAt = typeof frameTime === "number" ? frameTime : performance.now();
        phase = "stroop_active";
      };
      if (typeof requestAnimationFrame === "function") {
        liveRafId = requestAnimationFrame(reveal);
      } else {
        reveal(performance.now());
      }
    }, 120);
  }

  stroopButtons.forEach((btn, idx) => {
    btn.addEventListener("pointerdown", (ev) => {
      ev.preventDefault?.();
      if (phase !== "stroop_active") return;
      const rt = Math.round(performance.now() - stimulusAt);
      phase = "stroop_lock";
      const chosen = currentStroopMapping[idx]?.name ?? "";
      stroopTotal += 1;
      if (chosen === currentStroopTarget && rt >= 120) {
        stroopRTs.push(rt);
        feedbackEl.dataset.tone = "ok";
        feedbackEl.textContent = `Stroop OK : ${rt} ms`;
      } else {
        stroopErrors += 1;
        feedbackEl.dataset.tone = "error";
        feedbackEl.textContent = "Erreur d'interférence";
      }
      scheduleNextStroopTrial();
    });
  });

  async function finalizeSession() {
    clearTimersAndLocks();
    phase = "done";
    setFocus(false);
    setProgressPct(100);
    padBtn.hidden = false;
    padBtn.dataset.state = "done";
    stroopWordEl.hidden = true;
    stroopPad.hidden = true;
    phaseLabel.textContent = "Terminé";

    const med = Math.round(median(trials));
    const pvtSpeed = trials.length
      ? Math.round((trials.reduce((acc, r) => acc + 1000 / r, 0) / trials.length) * 100) / 100
      : 0;
    const lapses = trials.filter((rt) => rt >= LAPSE_THRESHOLD_MS).length;

    let stroopIES = null;
    let stroopAcc = null;
    if (stroopTotal > 0) {
      const meanCorrect = stroopRTs.length ? stroopRTs.reduce((a, b) => a + b, 0) / stroopRTs.length : 0;
      const safeErr = Math.min(stroopErrors / stroopTotal, 0.75);
      stroopIES = stroopRTs.length ? Math.round(meanCorrect / (1 - safeErr)) : 0;
      stroopAcc = Math.round(((stroopTotal - stroopErrors) / stroopTotal) * 100);
    }

    const prevMedians = history
      .slice(0, 28)
      .map((x) => Number(x?.pvtMedian))
      .filter((n) => Number.isFinite(n) && n > 0);
    const zPvt = computeLocalZScore(med, prevMedians);
    let z = zPvt;
    if (stroopIES !== null && zPvt !== null) {
      const prevIes = history
        .slice(0, 28)
        .map((x) => Number(x?.stroopIES))
        .filter((n) => Number.isFinite(n) && n > 0);
      const zStroopRaw = computeLocalZScore(stroopIES, prevIes);
      if (zStroopRaw !== null) {
        z = Math.round((0.6 * (-zPvt) + 0.4 * (-zStroopRaw)) * 100) / 100;
      }
    }

    const flag =
      lapses >= 2 || med >= 285
        ? "RED"
        : lapses >= 1
          ? "AMBER"
          : stroopIES !== null
            ? flagFromZScore(z, false)
            : flagFromZScore(z, true);
    const dateIso = todayLocalIso();

    const entry = {
      date: dateIso,
      protocol: "combo90",
      pvtMedian: med,
      pvtSpeed,
      pvtLapses: lapses,
      falseStarts,
      ...(stroopIES !== null ? { stroopIES, stroopAcc } : {}),
      z,
      flag,
      source: "local",
    };
    history = mergeNeuroHistory([entry], history, MAX_HISTORY_ITEMS);
    writeLocalArray(HISTORY_KEY, history, MAX_HISTORY_ITEMS, storage);

    liveCounter.textContent = `${med} ms`;
    padSubtext.textContent = `${lapses} lapse(s) · SNC ${flag} — Appuyer pour rejouer`;
    progressText.textContent = `${trials.length} PVT · ${stroopTotal} Stroop`;

    renderBaseline();
    renderMetrics(entry);
    renderHistory();
    activeHistoryWidget?.update();

    feedbackEl.dataset.tone = "pending";
    feedbackEl.textContent = "Enregistrement local, ledger & synchro Intervals.icu en cours…";

    const intervalsPatch = {
      PvtMedian: med,
      PvtLapses: lapses,
      ...(stroopIES !== null ? { StroopIES: stroopIES } : {}),
      ...(z !== null ? { CognitiveZ: Math.round(z * 100) / 100 } : {}),
    };
    lastIntervalsPatch = intervalsPatch;
    lastSavedDate = dateIso;

    const syncRes = await commitReadinessMeasurement({
      sourceModule: "neuro-readiness",
      eventType: "neuro_readiness",
      dateIso,
      payload: {
        protocol: "combo90",
        pvt_median: med,
        pvt_speed: pvtSpeed,
        pvt_lapses: lapses,
        false_starts: falseStarts,
        stroop_ies: stroopIES,
        stroop_acc: stroopAcc,
        cognitive_z: z,
        flag,
      },
      ledgerFlags: { snc: flag },
      intervalsPatch,
      localConfigKey: LOCAL_CFG_KEY,
      dataClient: ctx.dataClient ?? null,
      bridge: ctx.bridge ?? null,
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
    });

    const fb = formatReadinessFeedback(`Neuro ${med} ms (SNC ${flag})`, syncRes);
    feedbackEl.dataset.tone = fb.tone;
    feedbackEl.textContent = fb.text;
    retryIcuBtn.hidden = Boolean(syncRes.intervals.ok);
    if (syncRes.intervals.ok) {
      recordConfirmedIntervalsEntry("neuro", entry, storage);
      activeHistoryWidget?.update();
      refreshIntervalsHistory({ announce: false }).catch(() => {});
    }
    updateIcuBadge();
    ctx.onReadinessUpdated?.();
  }

  retryIcuBtn.addEventListener("click", async () => {
    if (!lastIntervalsPatch) return;
    retryIcuBtn.disabled = true;
    feedbackEl.dataset.tone = "pending";
    feedbackEl.textContent = `Envoi Intervals.icu en cours (${lastSavedDate})…`;
    const res = await pushWellnessToIntervals(lastIntervalsPatch, {
      dateIso: lastSavedDate,
      localConfigKey: LOCAL_CFG_KEY,
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
    });
    retryIcuBtn.disabled = false;
    feedbackEl.dataset.tone = res.ok ? "ok" : res.offline || res.skipped ? "warn" : "error";
    feedbackEl.textContent = res.message;
    if (res.ok) {
      retryIcuBtn.hidden = true;
      const latestEntry = history.find((item) => item.date === lastSavedDate);
      if (latestEntry) {
        recordConfirmedIntervalsEntry("neuro", latestEntry, storage);
        activeHistoryWidget?.update();
      }
      refreshIntervalsHistory({ announce: false }).catch(() => {});
    }
  });

  function startProtocol() {
    trials = [];
    falseStarts = 0;
    stroopRTs = [];
    stroopErrors = 0;
    stroopTotal = 0;
    retryIcuBtn.hidden = true;
    feedbackEl.textContent = "";
    setFocus(true);
    phaseStartedAt = performance.now();
    phaseLabel.textContent = "Phase 1/2 : PVT-B (60s)";
    if (typeof navigator !== "undefined" && navigator.wakeLock?.request) {
      navigator.wakeLock
        .request("screen")
        .then((s) => {
          wakeLockSentinel = s;
        })
        .catch(() => {});
    }
    scheduleNextPvtTrial();
  }

  padBtn.addEventListener("pointerdown", (ev) => {
    ev.preventDefault?.();
    if (phase === "idle" || phase === "done") {
      startProtocol();
      return;
    }
    if (phase === "pvt_wait") {
      clearTimersAndLocks();
      falseStarts += 1;
      phase = "pvt_lock";
      liveCounter.textContent = "FAUX";
      feedbackEl.dataset.tone = "error";
      feedbackEl.textContent = "Faux départ ! Attends le signal vert.";
      pendingTimer = setTimeout(scheduleNextPvtTrial, 600);
      return;
    }
    if (phase === "pvt_go") {
      const rt = Math.round(performance.now() - stimulusAt);
      clearTimersAndLocks();
      phase = "pvt_lock";
      if (rt < 100) {
        falseStarts += 1;
        liveCounter.textContent = `${rt} ms`;
        feedbackEl.dataset.tone = "error";
        feedbackEl.textContent = `Anticipation (${rt} ms) — essai ignoré.`;
        pendingTimer = setTimeout(scheduleNextPvtTrial, 550);
        return;
      }
      trials.push(rt);
      liveCounter.textContent = `${rt} ms`;
      if (rt >= LAPSE_THRESHOLD_MS) {
        feedbackEl.dataset.tone = "warn";
        feedbackEl.textContent = `${rt} ms (Lapse > ${LAPSE_THRESHOLD_MS} ms)`;
      } else {
        feedbackEl.dataset.tone = "ok";
        feedbackEl.textContent = `${rt} ms`;
      }

      pendingTimer = setTimeout(scheduleNextPvtTrial, 420);
    }
  });

  const card = h(
    "article",
    { __doc: doc, className: "section-card native-module-card neuro-focus-card" },
    h(
      "div",
      { __doc: doc, className: "section-head neuro-card-head" },
      h("h2", { __doc: doc, className: "section-title" }, "🧠 NeuroReadiness 90s"),
      h("span", { __doc: doc, className: "section-meta" }, "PVT 60s + Stroop 30s · SNC")
    ),
    baselineLine,
    progressBar,
    testHeader,
    padBtn,
    stroopWordEl,
    stroopPad,
    h(
      "div",
      { __doc: doc, className: "readiness-status-strip neuro-post-bar" },
      icuStatusBadge,
      btnSyncHistory,
      btnOpenKeys,
      retryIcuBtn
    ),
    metricsBox,
    feedbackEl
  );

  const neuroChartConfigs = [
    {
      id: "pvt",
      chip: "⚡ PVT-B (ms)",
      title: "📈 NeuroReadiness — PVT-B Médian",
      subtitle: "Vigilance SNC (plus bas = meilleur)",
      unit: "ms",
      decimals: 0,
      lowerIsBetter: true,
      primaryLabel: "PVT médian",
      primaryColor: "#5FA8EE",
      target: { value: 260, label: "Seuil 260 ms", color: "rgba(52, 211, 153, 0.8)" },
      secondaryMetric: {
        label: "Lapses",
        unit: "",
        decimals: 0,
        getValue: (item) => item?.pvtLapses,
      },
      getValue: (item) => item?.pvtMedian,
      emptyMessage: "Aucune donnée PVT-B sur Intervals.icu. Clique sur « ↻ Sync Intervals » ou configure tes clés.",
    },
    {
      id: "stroop",
      chip: "🎯 Stroop IES (ms)",
      title: "📈 NeuroReadiness — Stroop IES",
      subtitle: "Contrôle exécutif (plus bas = meilleur)",
      unit: "ms",
      decimals: 0,
      lowerIsBetter: true,
      primaryLabel: "Stroop IES",
      primaryColor: "#E56B4E",
      secondaryMetric: {
        label: "Précision",
        unit: "%",
        decimals: 0,
        getValue: (item) => item?.stroopAcc,
      },
      getValue: (item) => item?.stroopIES,
      emptyMessage: "Aucune donnée Stroop IES sur Intervals.icu. Clique sur « ↻ Sync Intervals » ou configure tes clés.",
    },
    {
      id: "cogZ",
      chip: "🧠 Z-score SNC",
      title: "📈 NeuroReadiness — Score Z Cognitif",
      subtitle: "Composite vigilance & exécutif",
      unit: "z",
      decimals: 2,
      lowerIsBetter: false,
      primaryLabel: "Cognitive Z",
      primaryColor: "#34D399",
      target: { value: 0, label: "Baseline 0.00", color: "rgba(95, 168, 238, 0.75)" },
      getValue: (item) => item?.z,
      emptyMessage: "Aucun score Z cognitif sur Intervals.icu. Clique sur « ↻ Sync Intervals » ou configure tes clés.",
    },
  ];

  let selectedNeuroMetricId = "pvt";
  const neuroChartTabs = h("div", {
    __doc: doc,
    className: "cockpit-trend-tabs neuro-history-card",
    role: "tablist",
    "aria-label": "Courbe NeuroReadiness",
  });
  const historyChartHost = h("div", {
    __doc: doc,
    className: "native-history-chart-slot neuro-history-card",
  });

  function mountSelectedNeuroChart(metricId) {
    const cfg = neuroChartConfigs.find((c) => c.id === metricId) ?? neuroChartConfigs[0];
    selectedNeuroMetricId = cfg.id;
    clearEl(neuroChartTabs);
    for (const item of neuroChartConfigs) {
      neuroChartTabs.appendChild(
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            role: "tab",
            className: "cockpit-trend-tab",
            dataset: { active: String(item.id === selectedNeuroMetricId), neuroMetric: item.id },
            onClick: () => mountSelectedNeuroChart(item.id),
          },
          item.chip
        )
      );
    }
    if (activeHistoryWidget) {
      activeHistoryWidget.destroy();
      activeHistoryWidget = null;
    }
    activeHistoryWidget = mountTestHistoryWidget(historyChartHost, {
      ...cfg,
      sourceLabel: "Source : Intervals.icu",
      getData: () => readIntervalsChartHistory("neuro", storage),
      bridge: ctx.bridge ?? null,
      doc,
    });
  }

  const histDetails = h(
    "details",
    { __doc: doc, className: "section-card native-module-card native-history-details neuro-history-card" },
    h("summary", { __doc: doc, className: "native-history-summary" }, "Historique Neuro (7 derniers jours)"),
    historyList
  );

  clearEl(container);
  container.appendChild(
    h(
      "div",
      { __doc: doc, className: "native-view-stack native-view-stack-dense" },
      card,
      h("section", { __doc: doc, className: "cockpit-trends-section neuro-history-card" }, neuroChartTabs, historyChartHost),
      histDetails
    )
  );
  mountSelectedNeuroChart(selectedNeuroMetricId);
  updateIcuBadge();
  renderBaseline();
  renderMetrics();
  renderHistory();
  refreshIntervalsHistory({ announce: false }).catch(() => {});
}

export function unmount() {
  activeMountToken += 1;
  clearTimersAndLocks();
  if (activeHistoryWidget) {
    activeHistoryWidget.destroy();
    activeHistoryWidget = null;
  }
  activeFocusSetter?.(false);
  activeFocusSetter = null;
  if (activeContainer) {
    clearEl(activeContainer);
    activeContainer = null;
  }
}
