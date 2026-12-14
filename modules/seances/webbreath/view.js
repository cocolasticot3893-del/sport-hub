/**
 * Vue SPA native WebBreath (`modules/seances/webbreath/view.js`, Lot 3).
 * - Réutilise `catalog.js`, `engine.js`, `k5Parser.js`, `mdParser.js`, `telemetryFusion.js`.
 * - Délègue le pacer respiratoire au singleton `shared/sessionPlayer.js`.
 * - Enregistre les séances RMT/K5/BOLT dans `ecosystemLedger` (verrou RMT 2h si inspiratoire lourd)
 *   et dans `enqueueUnifiedEvent` (`source_module: "webbreath"`).
 */

import { clearEl, h, safeJsonParse } from "../../../shared/dom.js";
import { recordInterferenceEvent, getActiveInterferenceLocks } from "../../../shared/ecosystemLedger.js";
import { HUB_EVENTS } from "../../../shared/hubBridge.js";
import { formatPlayerClock, getSessionPlayer, PLAYER_STATUS } from "../../../shared/sessionPlayer.js";
import {
  readIntervalsChartHistory,
  syncTestHistoryFromIntervals,
} from "../../../shared/testHistorySync.js";
import { mountTestHistoryWidget } from "../../../shared/testHistoryWidget.js";
import { getAllCatalogExercises } from "./catalog.js";
import { computeSessionMetrics } from "./engine.js";

const WEBBREATH_HIST_KEY = "webbreath_hist_v1";

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {(() => void) | null} */
let unsubscribePlayer = null;
/** @type {(() => void) | null} */
let unsubscribeBridge = null;
/** @type {{ update: () => void, destroy: () => void } | null} */
let activeHistoryWidget = null;
/** @type {ReturnType<typeof setInterval> | null} */
let boltTimerId = null;
let activeMountToken = 0;

function stopBoltTimer() {
  if (boltTimerId !== null) {
    clearInterval(boltTimerId);
    boltTimerId = null;
  }
}

function readBreathHistory(storageImpl) {
  const ls = storageImpl && typeof storageImpl.getItem === "function"
    ? storageImpl
    : typeof globalThis !== "undefined"
      ? globalThis.localStorage ?? null
      : null;
  if (!ls) return [];
  try {
    const raw = ls.getItem(WEBBREATH_HIST_KEY);
    if (!raw) return [];
    const parsed = safeJsonParse(raw, []);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeBreathHistory(list, storageImpl) {
  const ls = storageImpl && typeof storageImpl.setItem === "function"
    ? storageImpl
    : typeof globalThis !== "undefined"
      ? globalThis.localStorage ?? null
      : null;
  if (!ls) return;
  try {
    ls.setItem(WEBBREATH_HIST_KEY, JSON.stringify(list.slice(0, 120)));
  } catch {
    // Quota ou stockage restreint
  }
}

function buildBreathPhases(exercise, sets = 3, repsPerSet = 10) {
  const phases = [];
  const inhale = Number(exercise?.pacer?.inhaleSec ?? 4) || 4;
  const hold = Number(exercise?.pacer?.holdSec ?? 0) || 0;
  const exhale = Number(exercise?.pacer?.exhaleSec ?? 6) || 6;
  const cycleSec = Math.max(4, Math.round(inhale + hold + exhale));
  const workSec = Math.max(20, Math.min(300, cycleSec * Math.max(1, repsPerSet)));
  const restSec = Math.max(15, Number(exercise?.defaultRestSec ?? 45) || 45);
  for (let s = 1; s <= sets; s += 1) {
    phases.push({
      id: `set_${s}`,
      label: `${exercise.name} — Série ${s}/${sets}`,
      kind: "work",
      durationSec: workSec,
      cue: `Inspire ${inhale}s, expire ${exhale}s`,
    });
    if (s < sets) {
      phases.push({
        id: `rest_${s}`,
        label: `Récupération ${s}/${sets}`,
        kind: "rest",
        durationSec: restSec,
        cue: "Respiration nasale calme",
      });
    }
  }
  return phases;
}

export async function mount(container, ctx = {}) {
  unmount();
  activeMountToken += 1;
  const myMountToken = activeMountToken;
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;
  const player = ctx.sessionPlayer || getSessionPlayer();

  const exercises = getAllCatalogExercises();
  let selectedId = exercises[0]?.id ?? null;
  let activeMode = "pacer"; // "pacer" | "bolt" (1 seul mode actif à la fois)
  let boltStartedAt = 0;

  const clockEl = h("div", { __doc: doc, className: "wb-clock tabular-nums" }, "00:00");
  const phaseEl = h("p", { __doc: doc, className: "native-meta-line" }, "Sélectionne un protocole respiratoire ou RMT/K5.");
  const progressFill = h("div", { __doc: doc, className: "seance-progress-fill" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const locksBox = h("div", { __doc: doc, className: "interference-bar" });
  const catalogGrid = h("div", { __doc: doc, className: "seance-grid" });
  const boltClockEl = h("div", { __doc: doc, className: "wb-clock tabular-nums" }, "0 s");

  const inputSets = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "1", max: "10", value: "3" }));
  const inputReps = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "5", max: "40", value: "10" }));
  const inputLoad = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "0", max: "200", value: "0", placeholder: "cmH2O (si K5/RMT)" }));
  const inputBolt = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, id: "wbBoltInput", type: "number", min: "1", max: "120", value: "", placeholder: "ex: 34 s" }));
  const inputDyspnea = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "1", max: "10", value: "5" }));

  const btnModePacer = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-sm readiness-mode-btn", dataset: { active: "true", mode: "pacer" } }, "🫁 Pacer / RMT")
  );
  const btnModeBolt = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-sm readiness-mode-btn", dataset: { active: "false", mode: "bolt" } }, "⏱ Test BOLT")
  );
  const btnSyncHistory = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "↻ Sync Intervals")
  );
  const btnBoltChrono = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-primary" }, "▶ Démarrer chrono BOLT")
  );

  function renderLocks() {
    clearEl(locksBox);
    const locks = getActiveInterferenceLocks(Date.now(), storage);
    for (const lock of locks) {
      locksBox.appendChild(
        h("span", { __doc: doc, className: "seance-badge is-warn" }, `⏳ ${lock.rule} (${lock.remainingHours}h)`)
      );
    }
  }

  async function recordBreathSession(exercise, durationSec) {
    const sets = Math.max(1, Math.round(Number(inputSets.value) || 3));
    const reps = Math.max(1, Math.round(Number(inputReps.value) || 10));
    const loadCmH2o = Math.max(0, Number(inputLoad.value) || 0);
    const boltSec = Number(inputBolt.value);
    const dyspnea = Math.min(10, Math.max(1, Number(inputDyspnea.value) || 5));

    const isHeavyRmt =
      loadCmH2o >= 40 ||
      /k5|rmt|powerbreathe|inspiratoire/i.test(`${exercise?.id || ""} ${exercise?.name || ""} ${exercise?.category || ""}`);

    if (isHeavyRmt) {
      recordInterferenceEvent("rmt_heavy", { exerciseId: exercise?.id || "rmt", loadCmH2o }, storage);
    }

    let metrics = null;
    try {
      metrics = computeSessionMetrics?.({
        exercises: [{ id: exercise?.id, name: exercise?.name, sets, reps, load: loadCmH2o }],
        dyspnea,
        boltSec: Number.isFinite(boltSec) && boltSec > 0 ? boltSec : null,
      });
    } catch {
      metrics = null;
    }

    if (ctx.dataClient && typeof ctx.dataClient.enqueueUnifiedEvent === "function") {
      try {
        await ctx.dataClient.enqueueUnifiedEvent({
          source_module: "webbreath",
          event_type: "breath_session_completed",
          payload: {
            exercise_id: exercise?.id ?? "breath",
            name: exercise?.name ?? "WebBreath",
            duration_s: Math.round(durationSec),
            sets,
            reps,
            load_cmh2o: loadCmH2o,
            bolt_sec: Number.isFinite(boltSec) && boltSec > 0 ? boltSec : null,
            dyspnea,
            heavy_rmt: isHeavyRmt,
            resp_work_j: metrics?.totalWorkJ ?? null,
          },
        });
      } catch {
        // Outbox best-effort
      }
    }

    const nowIso = new Date().toISOString();
    const validBolt = Number.isFinite(boltSec) && boltSec > 0 ? boltSec : null;
    if (validBolt !== null || loadCmH2o > 0) {
      const prevHist = readBreathHistory(storage);
      const entry = {
        date: nowIso.slice(0, 10),
        at: nowIso,
        exerciseId: exercise?.id ?? "breath",
        name: exercise?.name ?? "WebBreath",
        boltSec: validBolt,
        loadCmH2o: loadCmH2o > 0 ? loadCmH2o : null,
        dyspnea,
      };
      writeBreathHistory([entry, ...prevHist], storage);
    }

    renderLocks();
    activeHistoryWidget?.update();
    ctx.bridge?.notifyLedgerUpdated?.({ sourceModule: "webbreath" });
    feedbackEl.dataset.tone = "ok";
    feedbackEl.textContent = isHeavyRmt
      ? `Séance RMT « ${exercise?.name} » enregistrée (verrou RMT 2h activé avant séance clé vélo).`
      : `Séance « ${exercise?.name} » enregistrée.`;
    ctx.onReadinessUpdated?.();
  }

  async function recordBoltOnly() {
    stopBoltTimer();
    btnBoltChrono.textContent = "▶ Démarrer chrono BOLT";
    const boltSec = Math.round(Number(inputBolt.value));
    if (!Number.isFinite(boltSec) || boltSec <= 0) {
      feedbackEl.dataset.tone = "error";
      feedbackEl.textContent = "Renseigne un score BOLT valide (> 0 s) ou utilise le chronomètre.";
      return;
    }
    const nowIso = new Date().toISOString();
    const prevHist = readTestHistory("bolt", storage);
    const entry = {
      date: nowIso.slice(0, 10),
      at: nowIso,
      exerciseId: "bolt_test",
      name: "Test BOLT",
      boltSec,
      loadCmH2o: null,
      dyspnea: null,
    };
    writeBreathHistory([entry, ...prevHist], storage);

    if (ctx.dataClient && typeof ctx.dataClient.enqueueUnifiedEvent === "function") {
      try {
        await ctx.dataClient.enqueueUnifiedEvent({
          source_module: "webbreath",
          event_type: "bolt_test_completed",
          event_date: entry.date,
          payload: { bolt_sec: boltSec },
        });
      } catch {
        // Outbox best-effort
      }
    }

    activeHistoryWidget?.update();
    ctx.bridge?.notifyLedgerUpdated?.({ sourceModule: "webbreath" });
    feedbackEl.dataset.tone = "ok";
    feedbackEl.textContent = `Score BOLT ${boltSec} s enregistré.`;
    ctx.onReadinessUpdated?.();
  }

  btnBoltChrono.addEventListener("click", () => {
    if (boltTimerId !== null) {
      stopBoltTimer();
      const elapsed = Math.max(1, Math.round((Date.now() - boltStartedAt) / 1000));
      boltClockEl.textContent = `${elapsed} s`;
      inputBolt.value = String(elapsed);
      btnBoltChrono.textContent = "▶ Démarrer chrono BOLT";
      feedbackEl.dataset.tone = "ok";
      feedbackEl.textContent = `Chrono arrêté à ${elapsed} s — clique sur « Enregistrer BOLT » pour valider.`;
      return;
    }
    boltStartedAt = Date.now();
    boltClockEl.textContent = "0 s";
    btnBoltChrono.textContent = "■ Stop (1re envie d'inspirer)";
    boltTimerId = setInterval(() => {
      const elapsed = Math.max(0, Math.round((Date.now() - boltStartedAt) / 1000));
      boltClockEl.textContent = `${elapsed} s`;
    }, 250);
  });

  function renderCatalog() {
    clearEl(catalogGrid);
    for (const ex of exercises.slice(0, 12)) {
      const active = ex.id === selectedId;
      catalogGrid.appendChild(
        h(
          "article",
          { __doc: doc, className: `seance-card${active ? " is-active" : ""}` },
          h("strong", { __doc: doc }, ex.name || ex.id),
          h("span", { __doc: doc, className: "native-kpi-label" }, ex.category || ex.objective || "Respiration"),
          h(
            "button",
            {
              __doc: doc,
              type: "button",
              className: active ? "btn btn-primary btn-sm" : "btn btn-sm",
              onClick: () => {
                selectedId = ex.id;
                renderCatalog();
              },
            },
            active ? "Sélectionné" : "Choisir"
          )
        )
      );
    }
  }

  function launchSelected() {
    const ex = exercises.find((e) => e.id === selectedId) || exercises[0];
    if (!ex) return;
    const sets = Math.max(1, Math.round(Number(inputSets.value) || 3));
    const reps = Math.max(5, Math.round(Number(inputReps.value) || 10));
    player.start({
      moduleId: "webbreath",
      title: `WebBreath — ${ex.name || ex.id}`,
      phases: buildBreathPhases(ex, sets, reps),
      audioEnabled: true,
      meta: { exerciseId: ex.id },
      onComplete: (summary) => recordBreathSession(ex, summary.totalDurationSec),
    });
  }

  const historyChartHost = h("div", { __doc: doc, className: "native-history-chart-slot" });
  const modeBodyHost = h("div", { __doc: doc, className: "webbreath-mode-host" });
  const catalogCard = h(
    "article",
    { __doc: doc, className: "section-card" },
    h("h3", { __doc: doc, className: "section-title" }, "Catalogue respiratoire"),
    catalogGrid
  );

  function renderActiveMode() {
    btnModePacer.dataset.active = String(activeMode === "pacer");
    btnModeBolt.dataset.active = String(activeMode === "bolt");
    clearEl(modeBodyHost);

    if (activeMode === "pacer") {
      stopBoltTimer();
      btnBoltChrono.textContent = "▶ Démarrer chrono BOLT";
      catalogCard.hidden = false;
      modeBodyHost.appendChild(
        h(
          "div",
          { __doc: doc, dataset: { activeTest: "pacer" } },
          clockEl,
          phaseEl,
          h("div", { __doc: doc, className: "seance-progress-track" }, progressFill),
          locksBox,
          h(
            "div",
            { __doc: doc, className: "native-field-grid" },
            h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Séries"), inputSets),
            h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Cycles / série"), inputReps),
            h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Charge RMT (cmH2O)"), inputLoad),
            h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Dyspnée (1-10)"), inputDyspnea)
          ),
          h(
            "div",
            { __doc: doc, className: "native-actions" },
            h("button", { __doc: doc, type: "button", className: "btn btn-primary", onClick: launchSelected }, "▶ Lancer le pacer"),
            h(
              "button",
              {
                __doc: doc,
                type: "button",
                className: "btn",
                onClick: () => {
                  const ex = exercises.find((e) => e.id === selectedId) || exercises[0];
                  if (ex) recordBreathSession(ex, 180);
                },
              },
              "✓ Journaliser séance"
            )
          )
        )
      );
    } else {
      catalogCard.hidden = true;
      modeBodyHost.appendChild(
        h(
          "div",
          { __doc: doc, dataset: { activeTest: "bolt" } },
          h(
            "p",
            { __doc: doc, className: "native-meta-line" },
            "Test BOLT (Body Oxygen Level Test) : expire normalement, bloque le nez et chronomètre jusqu'au premier besoin net d'inspirer."
          ),
          boltClockEl,
          h(
            "div",
            { __doc: doc, className: "native-field-grid" },
            h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "wbBoltInput" }, "Score BOLT (s)"), inputBolt)
          ),
          h(
            "div",
            { __doc: doc, className: "native-actions" },
            btnBoltChrono,
            h("button", { __doc: doc, type: "button", className: "btn", onClick: recordBoltOnly }, "✓ Enregistrer BOLT")
          )
        )
      );
    }
  }

  btnModePacer.addEventListener("click", () => {
    activeMode = "pacer";
    renderActiveMode();
  });
  btnModeBolt.addEventListener("click", () => {
    activeMode = "bolt";
    renderActiveMode();
  });

  const root = h(
    "div",
    { __doc: doc, className: "native-view-stack" },
    h(
      "article",
      { __doc: doc, className: "section-card" },
      h(
        "div",
        { __doc: doc, className: "section-head" },
        h("h2", { __doc: doc, className: "section-title" }, "🫁 WebBreath — Respiration & BOLT"),
        h("span", { __doc: doc, className: "section-meta" }, "1 mode actif à la fois")
      ),
      h(
        "div",
        { __doc: doc, className: "readiness-toolbar" },
        h("div", { __doc: doc, className: "readiness-mode-group" }, btnModePacer, btnModeBolt),
        btnSyncHistory
      ),
      modeBodyHost,
      feedbackEl
    ),
    historyChartHost,
    catalogCard
  );

  clearEl(container);
  container.appendChild(root);
  renderActiveMode();
  activeHistoryWidget = mountTestHistoryWidget(historyChartHost, {
    title: "📈 Évolution Test BOLT — Tolérance CO₂",
    subtitle: "Respiration & RMT/K5",
    unit: "s",
    decimals: 0,
    primaryLabel: "Score BOLT",
    primaryColor: "#5FA8EE",
    target: { value: 40, label: "Cible 40 s", color: "rgba(52, 211, 153, 0.8)" },
    secondaryMetric: {
      label: "Charge RMT",
      unit: "cmH₂O",
      decimals: 0,
      getValue: (item) => item?.loadCmH2o,
    },
    getData: () => readIntervalsChartHistory("bolt", storage),
    getValue: (item) => item?.boltSec,
    sourceLabel: "Source : Intervals.icu",
    emptyMessage: "Aucune mesure BOLT sur Intervals.icu. Clique sur « ↻ Sync Intervals » ou configure tes clés.",
    bridge: ctx.bridge ?? null,
    doc,
  });

  async function refreshIntervalsHistory({ announce = false } = {}) {
    btnSyncHistory.disabled = true;
    const bundle = typeof ctx.getBundle === "function" ? ctx.getBundle() : null;
    const res = await syncTestHistoryFromIntervals("bolt", {
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
      bundleDaily: bundle?.cockpit_today?.daily_28d ?? null,
      bridge: ctx.bridge ?? null,
    });
    if (myMountToken !== activeMountToken) return res;
    btnSyncHistory.disabled = false;
    activeHistoryWidget?.update();
    if (announce) {
      feedbackEl.dataset.tone = res.ok ? "ok" : res.offline || res.skipped ? "warn" : "error";
      feedbackEl.textContent = res.message;
    }
    return res;
  }

  btnSyncHistory.addEventListener("click", () => {
    refreshIntervalsHistory({ announce: true }).catch(() => {});
  });

  renderLocks();
  renderCatalog();
  refreshIntervalsHistory({ announce: false }).catch(() => {});

  if (ctx.bridge && typeof ctx.bridge.subscribe === "function") {
    unsubscribeBridge = ctx.bridge.subscribe((msg) => {
      if (myMountToken !== activeMountToken) return;
      if (msg?.type === HUB_EVENTS.LEDGER_UPDATED || msg?.type === HUB_EVENTS.SNAPSHOT_UPDATED) {
        renderLocks();
      }
    });
  }

  unsubscribePlayer = player.subscribe((snap) => {
    const isMine = snap.moduleId === "webbreath" && (snap.status === PLAYER_STATUS.RUNNING || snap.status === PLAYER_STATUS.PAUSED);
    if (isMine && snap.currentPhase) {
      clockEl.textContent = formatPlayerClock(snap.phaseRemainingSec);
      phaseEl.textContent = `${snap.currentPhase.label} — ${snap.currentPhase.cue}`;
      progressFill.style.width = `${Math.round(snap.totalProgress * 100)}%`;
    } else if (snap.status === PLAYER_STATUS.IDLE) {
      clockEl.textContent = "00:00";
      progressFill.style.width = "0%";
    }
  });
}

export function unmount() {
  activeMountToken += 1;
  stopBoltTimer();
  if (unsubscribePlayer) {
    unsubscribePlayer();
    unsubscribePlayer = null;
  }
  if (unsubscribeBridge) {
    try {
      unsubscribeBridge();
    } catch {
      // ignore
    }
    unsubscribeBridge = null;
  }
  if (activeHistoryWidget) {
    activeHistoryWidget.destroy();
    activeHistoryWidget = null;
  }
  if (activeContainer) {
    clearEl(activeContainer);
    activeContainer = null;
  }
}
