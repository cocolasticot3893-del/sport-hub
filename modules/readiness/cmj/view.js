/**
 * Vue SPA native CMJ Lab (`modules/readiness/cmj/view.js`).
 * - Saisie rapide temps de vol (ms) ou frames ralenti 240 fps (Pixel 7 1/8x -> h = g*t²/8).
 * - Chrono de repos inter-essais 35s intégré, contrôle qualité (CV %), RSI-mod & ratio FT:CT.
 * - Persistance `cmj_telemetry_sessions_v2`, raccordement `ECOSYSTEM_ACTIVITY_LEDGER_V1`
 *   (`snc` + `tendon` + `updatedAt`, `source: "direct"`), diffusion `hubBridge.js` et fallback
 *   `GLOBAL_ATHLETE_VAULT_V1` pour Intervals.icu (`cmj_intervals_cfg_v1`).
 */

import { clearEl, h } from "../../../shared/dom.js";
import { HUB_EVENTS } from "../../../shared/hubBridge.js";
import {
  readIntervalsChartHistory,
  readTestHistory,
  recordConfirmedIntervalsEntry,
  syncTestHistoryFromIntervals,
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

const STORAGE_KEY = "cmj_telemetry_sessions_v2";
const LOCAL_ICU_KEY = "cmj_intervals_cfg_v1";
const GRAVITY_MS2 = 9.81;
const REST_DEFAULT_SEC = 35;

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {{ update: () => void, destroy: () => void } | null} */
let activeHistoryWidget = null;
/** @type {ReturnType<typeof setInterval> | null} */
let restTimerId = null;
/** @type {(() => void) | null} */
let unsubscribeBridge = null;
let activeMountToken = 0;

function stopRestTimer() {
  if (restTimerId !== null) {
    clearInterval(restTimerId);
    restTimerId = null;
  }
}

function playBeep(freq = 880, durationMs = 180) {
  try {
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof AudioCtx !== "function") return;
    const ac = new AudioCtx();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start();
    setTimeout(() => {
      try {
        osc.stop();
        ac.close();
      } catch {
        // Ignorer si déjà fermé
      }
    }, durationMs);
  } catch {
    // WebAudio indisponible
  }
}

export function flightTimeMsToHeightCm(ftMs) {
  const tSec = Number(ftMs) / 1000;
  if (!Number.isFinite(tSec) || tSec <= 0) return null;
  return Math.round(((GRAVITY_MS2 * tSec * tSec) / 8) * 100 * 10) / 10;
}

export function framesToFlightTimeMs(frames, fps = 240) {
  const f = Number(frames);
  const rate = Number(fps);
  if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(rate) || rate <= 0) return null;
  return Math.round((f * 1000) / rate);
}

export function evaluateCmjQuality(cvPct, trials) {
  if (!trials) return { tone: "muted", label: "En attente d'essais" };
  if (trials < 2) return { tone: "warn", label: "1 essai (3 recommandés)" };
  if (cvPct <= 3.0) return { tone: "ok", label: `QC Fiable (CV ${cvPct.toFixed(1)}%)` };
  if (cvPct <= 5.0) return { tone: "warn", label: `QC Moyen (CV ${cvPct.toFixed(1)}%)` };
  return { tone: "error", label: `QC Instable (CV ${cvPct.toFixed(1)}% > 5%)` };
}

export async function mount(container, ctx = {}) {
  unmount();
  activeMountToken += 1;
  const myMountToken = activeMountToken;
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;

  let sessions = readTestHistory("cmj", storage);
  let inputMode = "ms"; // "ms" | "frames240"
  let restSec = REST_DEFAULT_SEC;
  let lastSavedPayload = null;
  let lastSavedDate = todayLocalIso();

  const ft1 = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "cmjFt1", type: "number", inputMode: "decimal", step: "1", min: "1", max: "950", placeholder: "550 ms" })
  );
  const ft2 = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "cmjFt2", type: "number", inputMode: "decimal", step: "1", min: "1", max: "950", placeholder: "558 ms" })
  );
  const ft3 = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "cmjFt3", type: "number", inputMode: "decimal", step: "1", min: "1", max: "950", placeholder: "554 ms" })
  );
  const tttInput = /** @type {HTMLInputElement} */ (
    h("input", {
      __doc: doc,
      id: "cmjTtt",
      type: "number",
      inputMode: "decimal",
      step: "10",
      min: "150",
      max: "1500",
      placeholder: "opt. 680 ms",
    })
  );

  const lbl1 = h("label", { __doc: doc, for: "cmjFt1" }, "Essai 1 (ms)");
  const lbl2 = h("label", { __doc: doc, for: "cmjFt2" }, "Essai 2 (ms)");
  const lbl3 = h("label", { __doc: doc, for: "cmjFt3" }, "Essai 3 (ms)");

  const btnModeMs = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-sm readiness-mode-btn", dataset: { active: "true" } }, "Vol (ms)")
  );
  const btnModeFrames = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-sm readiness-mode-btn", dataset: { active: "false" } }, "Frames 240fps")
  );

  const restDisplay = h("span", { __doc: doc, className: "rest-timer-val tabular-nums" }, `${REST_DEFAULT_SEC}s`);
  const btnRestToggle = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-sm" }, "⏱ Repos 35s")
  );
  const btnRestReset = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm", title: "Réinitialiser le chrono 35s" }, "↺")
  );

  const qcBadge = h("span", { __doc: doc, className: "readiness-qc-pill", dataset: { tone: "muted" } }, "En attente d'essais");
  const icuStatusBadge = h("span", { __doc: doc, className: "readiness-icu-pill" });
  const btnSyncHistory = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "↻ Sync Intervals")
  );
  const btnOpenKeys = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "⚙ Clés")
  );

  const metricsBox = h("div", { __doc: doc, className: "native-kpi-row native-kpi-row-compact" });
  const submitBtn = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "submit", className: "btn btn-primary" }, "Enregistrer & Synchroniser")
  );
  const retryIcuBtn = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-sm", hidden: true }, "🔄 Renvoyer Intervals")
  );
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const historyList = h("ul", { __doc: doc, className: "native-history-list" });

  function updateIcuBadge() {
    const creds = resolveIntervalsCredentials({ localConfigKey: LOCAL_ICU_KEY, storageImpl: storage });
    if (creds.configured) {
      const originLabel = creds.source === "vault" ? "Coffre-fort" : creds.source === "local" ? "Config locale" : "Mixte";
      icuStatusBadge.dataset.tone = "ok";
      icuStatusBadge.textContent = `Intervals : prêt (${originLabel})`;
    } else {
      icuStatusBadge.dataset.tone = "warn";
      icuStatusBadge.textContent = "Intervals : local seul";
    }
  }

  function applyInputMode(nextMode) {
    inputMode = nextMode;
    btnModeMs.dataset.active = String(nextMode === "ms");
    btnModeFrames.dataset.active = String(nextMode === "frames240");
    const isFrames = nextMode === "frames240";
    lbl1.textContent = isFrames ? "Essai 1 (frames)" : "Essai 1 (ms)";
    lbl2.textContent = isFrames ? "Essai 2 (frames)" : "Essai 2 (ms)";
    lbl3.textContent = isFrames ? "Essai 3 (frames)" : "Essai 3 (ms)";
    ft1.placeholder = isFrames ? "ex: 132 f" : "550 ms";
    ft2.placeholder = isFrames ? "ex: 134 f" : "558 ms";
    ft3.placeholder = isFrames ? "ex: 133 f" : "554 ms";
    renderPreview();
  }

  btnModeMs.addEventListener("click", () => applyInputMode("ms"));
  btnModeFrames.addEventListener("click", () => applyInputMode("frames240"));

  btnOpenKeys.addEventListener("click", () => {
    if (typeof ctx.openSettings === "function") {
      ctx.openSettings();
    } else {
      feedbackEl.dataset.tone = "warn";
      feedbackEl.textContent = "Ouvre ⚙ Paramètres dans la barre haute pour configurer Intervals.icu.";
    }
  });

  async function refreshIntervalsHistory({ announce = false } = {}) {
    btnSyncHistory.disabled = true;
    const bundle = typeof ctx.getBundle === "function" ? ctx.getBundle() : null;
    const res = await syncTestHistoryFromIntervals("cmj", {
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
      bundleDaily: bundle?.cockpit_today?.daily_28d ?? null,
      localConfigKey: LOCAL_ICU_KEY,
      bridge: ctx.bridge ?? null,
    });
    if (myMountToken !== activeMountToken) return res;
    btnSyncHistory.disabled = false;
    sessions = res.entries;
    updateIcuBadge();
    renderPreview();
    renderHistory();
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

  function updateRestUi() {
    restDisplay.textContent = `${restSec}s`;
    btnRestToggle.textContent = restTimerId !== null ? "⏸ Pause" : restSec === REST_DEFAULT_SEC ? "⏱ Repos 35s" : "▶ Reprendre";
  }

  btnRestToggle.addEventListener("click", () => {
    if (restTimerId !== null) {
      stopRestTimer();
      updateRestUi();
      return;
    }
    if (restSec <= 0) restSec = REST_DEFAULT_SEC;
    restTimerId = setInterval(() => {
      restSec -= 1;
      if (restSec <= 0) {
        restSec = 0;
        stopRestTimer();
        playBeep(920, 220);
        feedbackEl.dataset.tone = "ok";
        feedbackEl.textContent = "Repos 35s terminé — prêt pour le saut suivant.";
      }
      updateRestUi();
    }, 1000);
    updateRestUi();
  });

  btnRestReset.addEventListener("click", () => {
    stopRestTimer();
    restSec = REST_DEFAULT_SEC;
    updateRestUi();
  });

  function readFlightTimesMs() {
    return [ft1.value, ft2.value, ft3.value]
      .map((raw) => {
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) return null;
        return inputMode === "frames240" ? framesToFlightTimeMs(n, 240) : n;
      })
      .filter((v) => v !== null && v >= 120 && v <= 1000);
  }

  function computeMetrics() {
    const fts = readFlightTimesMs();
    const heights = fts.map((ft) => flightTimeMsToHeightCm(ft)).filter((v) => v !== null);
    if (heights.length === 0) return null;

    const mean = heights.reduce((a, b) => a + b, 0) / heights.length;
    const jhMean = Math.round(mean * 10) / 10;
    const ftMeanMs = Math.round(fts.reduce((a, b) => a + b, 0) / fts.length);
    let cvPct = 0;
    if (heights.length >= 2) {
      const variance = heights.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (heights.length - 1);
      cvPct = Math.round((Math.sqrt(variance) / mean) * 1000) / 10;
    }
    const tttMs = Number(tttInput.value);
    const hasCt = Number.isFinite(tttMs) && tttMs > 100;
    const rsiMod = hasCt ? Math.round(((jhMean / 100) / (tttMs / 1000)) * 100) / 100 : null;
    const ftCt = hasCt ? Math.round((ftMeanMs / tttMs) * 100) / 100 : null;

    const prevMeans = sessions
      .slice(0, 28)
      .map((s) => Number(s?.jhMean))
      .filter((n) => Number.isFinite(n));
    const z = computeLocalZScore(jhMean, prevMeans);
    const flag = flagFromZScore(z, false);
    const qc = evaluateCmjQuality(cvPct, heights.length);
    return { jhMean, ftMeanMs, cvPct, rsiMod, ftCt, z, flag, trials: heights.length, qc };
  }

  function renderPreview() {
    clearEl(metricsBox);
    const m = computeMetrics();
    const qc = m ? m.qc : evaluateCmjQuality(0, 0);
    qcBadge.dataset.tone = qc.tone;
    qcBadge.textContent = qc.label;

    const cards = [
      ["Hauteur moy.", m ? `${m.jhMean.toFixed(1)} cm` : "—", null],
      ["CV essais", m ? `${m.cvPct.toFixed(1)} %` : "—", null],
      ["Vol moy.", m ? `${m.ftMeanMs} ms` : "—", null],
      ["RSI-mod / FT:CT", m && m.rsiMod !== null ? `${m.rsiMod.toFixed(2)} · ${m.ftCt?.toFixed(2)}` : "—", null],
      ["Z-score (28j)", m && m.z !== null ? `${m.z >= 0 ? "+" : ""}${m.z.toFixed(2)}` : "n/a", null],
      ["SNC / Tendon", m ? m.flag : "—", m ? m.flag : null],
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
    if (sessions.length === 0) {
      historyList.appendChild(
        h("li", { __doc: doc, className: "native-empty" }, "Aucune session CMJ enregistrée.")
      );
      return;
    }
    for (const item of sessions.slice(0, 7)) {
      historyList.appendChild(
        h(
          "li",
          { __doc: doc, className: "native-history-item" },
          h("span", { __doc: doc }, String(item.date ?? "")),
          h(
            "strong",
            { __doc: doc, className: "tabular-nums" },
            `${Number(item.jhMean ?? 0).toFixed(1)} cm · CV ${Number(item.cvPct ?? 0).toFixed(1)}%${item.rsiMod ? ` · RSI ${item.rsiMod}` : ""}${item.flag ? ` · ${item.flag}` : ""}`
          )
        )
      );
    }
  }

  retryIcuBtn.addEventListener("click", async () => {
    if (!lastSavedPayload) return;
    retryIcuBtn.disabled = true;
    feedbackEl.dataset.tone = "pending";
    feedbackEl.textContent = `Envoi Intervals.icu en cours (${lastSavedDate})…`;
    const res = await pushWellnessToIntervals(lastSavedPayload, {
      dateIso: lastSavedDate,
      localConfigKey: LOCAL_ICU_KEY,
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
    });
    retryIcuBtn.disabled = false;
    feedbackEl.dataset.tone = res.ok ? "ok" : res.offline || res.skipped ? "warn" : "error";
    feedbackEl.textContent = res.message;
    if (res.ok) {
      retryIcuBtn.hidden = true;
      const latestEntry = sessions.find((s) => s.date === lastSavedDate);
      if (latestEntry) {
        recordConfirmedIntervalsEntry("cmj", latestEntry, storage);
        activeHistoryWidget?.update();
      }
      refreshIntervalsHistory({ announce: false }).catch(() => {});
    }
  });

  for (const el of [ft1, ft2, ft3, tttInput]) {
    el.addEventListener("input", renderPreview);
  }

  const form = h(
    "form",
    {
      __doc: doc,
      className: "native-form native-form-dense",
      onSubmit: async (ev) => {
        ev.preventDefault();
        const m = computeMetrics();
        if (!m) {
          feedbackEl.dataset.tone = "error";
          feedbackEl.textContent =
            inputMode === "frames240"
              ? "Renseigne au moins un nombre de frames valide (ex: 132 à 240fps)."
              : "Renseigne au moins un temps de vol valide en ms (120–1000 ms).";
          return;
        }
        submitBtn.disabled = true;
        feedbackEl.dataset.tone = "pending";
        feedbackEl.textContent = "Enregistrement local, ledger & synchro en cours…";

        const dateIso = todayLocalIso();
        const entry = {
          date: dateIso,
          jhMean: m.jhMean,
          ftMeanMs: m.ftMeanMs,
          cvPct: m.cvPct,
          rsiMod: m.rsiMod,
          ftCt: m.ftCt,
          z: m.z,
          flag: m.flag,
          trials: m.trials,
        };
        sessions = [entry, ...sessions.filter((s) => s.date !== dateIso)];
        writeLocalArray(STORAGE_KEY, sessions, 120, storage);

        const intervalsPatch = {
          CMJHeight: m.jhMean,
          CmjHeightCm: m.jhMean,
          CmjCvPct: m.cvPct,
          CmjFtMs: m.ftMeanMs,
          ...(m.rsiMod !== null ? { CmjRsiMod: m.rsiMod } : {}),
          ...(m.ftCt !== null ? { CmjFtCt: m.ftCt } : {}),
        };
        lastSavedPayload = intervalsPatch;
        lastSavedDate = dateIso;

        const syncRes = await commitReadinessMeasurement({
          sourceModule: "cmj",
          eventType: "cmj",
          dateIso,
          payload: {
            jh_mean_cm: m.jhMean,
            ft_mean_ms: m.ftMeanMs,
            cv_pct: m.cvPct,
            rsi_mod: m.rsiMod,
            ft_ct: m.ftCt,
            z_score: m.z,
            flag: m.flag,
          },
          ledgerFlags: { snc: m.flag, tendon: m.flag },
          intervalsPatch,
          localConfigKey: LOCAL_ICU_KEY,
          dataClient: ctx.dataClient ?? null,
          bridge: ctx.bridge ?? null,
          storageImpl: storage,
          fetchImpl: ctx.fetchImpl,
          navigatorImpl: ctx.navigatorImpl,
        });

        submitBtn.disabled = false;
        const fb = formatReadinessFeedback(`CMJ ${m.jhMean.toFixed(1)} cm (${m.flag})`, syncRes);
        feedbackEl.dataset.tone = fb.tone;
        feedbackEl.textContent = fb.text;
        retryIcuBtn.hidden = Boolean(syncRes.intervals.ok);
        if (syncRes.intervals.ok) {
          recordConfirmedIntervalsEntry("cmj", entry, storage);
          refreshIntervalsHistory({ announce: false }).catch(() => {});
        }
        updateIcuBadge();
        renderPreview();
        renderHistory();
        activeHistoryWidget?.update();
        ctx.onReadinessUpdated?.();
      },
    },
    h(
      "div",
      { __doc: doc, className: "readiness-toolbar" },
      h("div", { __doc: doc, className: "readiness-mode-group" }, btnModeMs, btnModeFrames),
      h("div", { __doc: doc, className: "rest-timer-bar" }, restDisplay, btnRestToggle, btnRestReset)
    ),
    h(
      "div",
      { __doc: doc, className: "native-field-grid native-field-grid-2col" },
      h("div", { __doc: doc, className: "field" }, lbl1, ft1),
      h("div", { __doc: doc, className: "field" }, lbl2, ft2),
      h("div", { __doc: doc, className: "field" }, lbl3, ft3),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "cmjTtt" }, "Contraction CT (ms, opt.)"), tttInput)
    ),
    h("div", { __doc: doc, className: "readiness-status-strip" }, qcBadge, icuStatusBadge, btnSyncHistory, btnOpenKeys),
    metricsBox,
    h("div", { __doc: doc, className: "native-actions" }, submitBtn, retryIcuBtn),
    feedbackEl
  );

  const card = h(
    "article",
    { __doc: doc, className: "section-card native-module-card" },
    h(
      "div",
      { __doc: doc, className: "section-head" },
      h("h2", { __doc: doc, className: "section-title" }, "🦘 CMJ Lab"),
      h("span", { __doc: doc, className: "section-meta" }, "SNC & Tendon · Direct")
    ),
    form
  );

  const historyChartHost = h("div", { __doc: doc, className: "native-history-chart-slot" });

  const histDetails = h(
    "details",
    { __doc: doc, className: "section-card native-module-card native-history-details" },
    h("summary", { __doc: doc, className: "native-history-summary" }, "Historique CMJ (7 derniers jours)"),
    historyList
  );

  clearEl(container);
  container.appendChild(
    h("div", { __doc: doc, className: "native-view-stack native-view-stack-dense" }, card, historyChartHost, histDetails)
  );
  activeHistoryWidget = mountTestHistoryWidget(historyChartHost, {
    title: "📈 Évolution CMJ — Hauteur de saut",
    subtitle: "SNC & Tendon",
    unit: "cm",
    decimals: 1,
    primaryLabel: "Hauteur CMJ",
    primaryColor: "#E56B4E",
    secondaryMetric: {
      label: "CV constance",
      unit: "%",
      decimals: 1,
      getValue: (item) => item?.cvPct,
    },
    getData: () => readIntervalsChartHistory("cmj", storage),
    getValue: (item) => item?.jhMean,
    sourceLabel: "Source : Intervals.icu",
    emptyMessage: "Aucune mesure CMJ sur Intervals.icu. Clique sur « ↻ Sync Intervals » ou configure tes clés.",
    bridge: ctx.bridge ?? null,
    doc,
  });
  updateIcuBadge();
  updateRestUi();
  renderPreview();
  renderHistory();
  refreshIntervalsHistory({ announce: false }).catch(() => {});

  if (ctx.bridge && typeof ctx.bridge.subscribe === "function") {
    unsubscribeBridge = ctx.bridge.subscribe((msg) => {
      if (myMountToken !== activeMountToken) return;
      if (
        msg?.type === HUB_EVENTS.LEDGER_UPDATED ||
        msg?.type === HUB_EVENTS.SNAPSHOT_UPDATED ||
        msg?.type === HUB_EVENTS.VAULT_UPDATED
      ) {
        sessions = readTestHistory("cmj", storage);
        updateIcuBadge();
        renderPreview();
        renderHistory();
      }
    });
  }
}

export function unmount() {
  activeMountToken += 1;
  stopRestTimer();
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
