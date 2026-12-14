/**
 * Vue SPA native NeuroReadiness (`modules/readiness/neuro-readiness/view.js`).
 * - Deux protocoles au choix : PVT-B Rapide (10 essais) ou Combo 90s (PVT-B 60s + Stroop 30s).
 * - Mode Focus épuré pendant le test (masque le chrome secondaire sans overflow:hidden sticky),
 *   synchronisation `requestAnimationFrame` + compteur live ms, WakeLock best-effort.
 * - Persistance `neuro_history`, raccordement `ECOSYSTEM_ACTIVITY_LEDGER_V1` (`snc`, `source: "direct"`),
 *   diffusion `hubBridge.js` et fallback `GLOBAL_ATHLETE_VAULT_V1` (`neuro_cfg`).
 */

import { clearEl, h } from "../../../shared/dom.js";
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
const QUICK_TRIALS = 10;
const COMBO_PVT_MS = 60000;
const COMBO_STROOP_MS = 30000;
const LAPSE_THRESHOLD_MS = 355;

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
  activeContainer = container;
  activeFocusSetter = typeof ctx.setFocusMode === "function" ? ctx.setFocusMode : null;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;

  let history = readLocalArray(HISTORY_KEY, storage);
  let protocolMode = "quick"; // "quick" (10 essais) | "combo" (PVT 60s + Stroop 30s)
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

  const btnModeQuick = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-sm readiness-mode-btn", dataset: { active: "true" } }, "PVT-B Rapide (10)")
  );
  const btnModeCombo = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-sm readiness-mode-btn", dataset: { active: "false" } }, "Combo 90s (PVT + Stroop)")
  );
  const btnAbort = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm", hidden: true }, "✕ Quitter")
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
  const phaseLabel = h("span", { __doc: doc, className: "neuro-phase-title" }, "Prêt");
  const progressText = h("span", { __doc: doc, className: "tabular-nums" }, `0 / ${QUICK_TRIALS} essais`);
  const testHeader = h("div", { __doc: doc, className: "neuro-test-header" }, phaseLabel, progressText, btnAbort);

  const liveCounter = h("span", { __doc: doc, className: "pvt-live-counter tabular-nums" }, "PRÊT");
  const padSubtext = h("span", { __doc: doc, className: "pvt-pad-sub" }, "Appuie pour démarrer le PVT-B (10 essais)");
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

  function applyProtocolMode(nextMode) {
    if (phase !== "idle" && phase !== "done") return;
    protocolMode = nextMode;
    btnModeQuick.dataset.active = String(nextMode === "quick");
    btnModeCombo.dataset.active = String(nextMode === "combo");
    liveCounter.textContent = "PRÊT";
    padSubtext.textContent =
      nextMode === "combo"
        ? "Appuie pour démarrer le Combo 90s (PVT 60s + Stroop 30s)"
        : `Appuie pour démarrer le PVT-B (${QUICK_TRIALS} essais)`;
    progressText.textContent = nextMode === "combo" ? "90 s" : `0 / ${QUICK_TRIALS} essais`;
    setProgressPct(0);
  }

  btnModeQuick.addEventListener("click", () => applyProtocolMode("quick"));
  btnModeCombo.addEventListener("click", () => applyProtocolMode("combo"));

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
    phaseLabel.textContent = "Prêt";
    applyProtocolMode(protocolMode);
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
    if (protocolMode === "combo") {
      const elapsed = performance.now() - phaseStartedAt;
      if (elapsed >= COMBO_PVT_MS) {
        startStroopTransition();
        return;
      }
      setProgressPct((elapsed / COMBO_PVT_MS) * 50);
      progressText.textContent = `Valides : ${trials.length}`;
    } else {
      setProgressPct((trials.length / QUICK_TRIALS) * 100);
      progressText.textContent = `Essai ${trials.length + 1} / ${QUICK_TRIALS}`;
    }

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
    if (protocolMode === "combo" && stroopTotal > 0) {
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
      protocol: protocolMode,
      pvtMedian: med,
      pvtSpeed,
      pvtLapses: lapses,
      falseStarts,
      ...(stroopIES !== null ? { stroopIES, stroopAcc } : {}),
      z,
      flag,
    };
    history = [entry, ...history.filter((x) => x.date !== dateIso)];
    writeLocalArray(HISTORY_KEY, history, 120, storage);

    liveCounter.textContent = `${med} ms`;
    padSubtext.textContent = `${lapses} lapse(s) · SNC ${flag} — Appuyer pour rejouer`;
    progressText.textContent =
      protocolMode === "combo" ? `${trials.length} PVT · ${stroopTotal} Stroop` : `${trials.length} / ${QUICK_TRIALS} essais`;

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
        protocol: protocolMode,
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
    if (res.ok) retryIcuBtn.hidden = true;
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
    phaseLabel.textContent = protocolMode === "combo" ? "Phase 1/2 : PVT-B (60s)" : "PVT-B Rapide (10 essais)";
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

      if (protocolMode === "quick" && trials.length >= QUICK_TRIALS) {
        finalizeSession().catch(() => {});
      } else {
        pendingTimer = setTimeout(scheduleNextPvtTrial, 420);
      }
    }
  });

  const card = h(
    "article",
    { __doc: doc, className: "section-card native-module-card neuro-focus-card" },
    h(
      "div",
      { __doc: doc, className: "section-head neuro-card-head" },
      h("h2", { __doc: doc, className: "section-title" }, "🧠 NeuroReadiness"),
      h("span", { __doc: doc, className: "section-meta" }, "SNC · Direct")
    ),
    h(
      "div",
      { __doc: doc, className: "readiness-toolbar neuro-setup-bar" },
      h("div", { __doc: doc, className: "readiness-mode-group" }, btnModeQuick, btnModeCombo)
    ),
    baselineLine,
    progressBar,
    testHeader,
    padBtn,
    stroopWordEl,
    stroopPad,
    h("div", { __doc: doc, className: "readiness-status-strip neuro-post-bar" }, icuStatusBadge, btnOpenKeys, retryIcuBtn),
    metricsBox,
    feedbackEl
  );

  const historyChartHost = h("div", {
    __doc: doc,
    className: "native-history-chart-slot neuro-history-card",
  });

  const histDetails = h(
    "details",
    { __doc: doc, className: "section-card native-module-card native-history-details neuro-history-card" },
    h("summary", { __doc: doc, className: "native-history-summary" }, "Historique Neuro (7 derniers jours)"),
    historyList
  );

  clearEl(container);
  container.appendChild(
    h("div", { __doc: doc, className: "native-view-stack native-view-stack-dense" }, card, historyChartHost, histDetails)
  );
  activeHistoryWidget = mountTestHistoryWidget(historyChartHost, {
    title: "📈 Évolution NeuroReadiness — PVT-B",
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
    getData: () => {
      history = readLocalArray(HISTORY_KEY, storage);
      return history;
    },
    getValue: (item) => item?.pvtMedian,
    emptyMessage: "Réalise au moins 2 sessions NeuroReadiness pour suivre la tendance de ton temps de réaction.",
    bridge: ctx.bridge ?? null,
    doc,
  });
  updateIcuBadge();
  renderBaseline();
  renderMetrics();
  renderHistory();
}

export function unmount() {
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
