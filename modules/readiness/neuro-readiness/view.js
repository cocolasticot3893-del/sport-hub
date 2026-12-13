/**
 * Vue SPA native NeuroReadiness (`modules/readiness/neuro-readiness/view.js`, Lot 2).
 * Protocole PVT-B rapide (10 essais, horloge monotone `performance.now()`), calcul temps médian,
 * lapses (> 355 ms) et z-score SNC, persistance `neuro_history`, `ecosystemLedger` et `enqueueUnifiedEvent`.
 */

import { clearEl, h } from "../../../shared/dom.js";
import {
  commitReadinessMeasurement,
  computeLocalZScore,
  flagFromZScore,
  readLocalArray,
  todayLocalIso,
  writeLocalArray,
} from "../readinessSync.js";

const HISTORY_KEY = "neuro_history";
const TOTAL_TRIALS = 10;
const LAPSE_THRESHOLD_MS = 355;

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let pendingTimer = null;

function clearPendingTimer() {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export async function mount(container, ctx = {}) {
  unmount();
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;

  let history = readLocalArray(HISTORY_KEY, storage);
  let phase = "idle"; // idle | waiting | go | done
  let trials = [];
  let falseStarts = 0;
  let stimulusAt = 0;

  const padBtn = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        __doc: doc,
        type: "button",
        className: "pvt-pad",
        dataset: { state: "idle" },
      },
      "Appuyer pour démarrer le PVT-B (10 essais)"
    )
  );
  const progressText = h("p", { __doc: doc, className: "native-meta-line tabular-nums" }, "0 / 10 essais");
  const metricsBox = h("div", { __doc: doc, className: "native-kpi-row" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const historyList = h("ul", { __doc: doc, className: "native-history-list" });

  function renderMetrics(lastResult = null) {
    clearEl(metricsBox);
    const rec = lastResult || history[0] || null;
    const cards = [
      ["Médiane PVT", rec?.pvtMedian != null ? `${Math.round(rec.pvtMedian)} ms` : "—"],
      ["Lapses (>355ms)", rec?.pvtLapses != null ? String(rec.pvtLapses) : "—"],
      ["Z-score SNC", rec?.z != null ? `${rec.z >= 0 ? "+" : ""}${Number(rec.z).toFixed(2)}` : "n/a"],
      ["Drapeau SNC", rec?.flag || "—"],
    ];
    for (const [label, val] of cards) {
      metricsBox.appendChild(
        h(
          "div",
          { __doc: doc, className: "native-kpi-card" },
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
      historyList.appendChild(
        h(
          "li",
          { __doc: doc, className: "native-history-item" },
          h("span", { __doc: doc }, String(item.date ?? "")),
          h(
            "strong",
            { __doc: doc, className: "tabular-nums" },
            `PVT ${Math.round(Number(item.pvtMedian ?? 0))} ms · ${item.pvtLapses ?? 0} lapse(s) · ${item.flag ?? ""}`
          )
        )
      );
    }
  }

  function scheduleNextTrial() {
    clearPendingTimer();
    phase = "waiting";
    padBtn.dataset.state = "waiting";
    padBtn.textContent = "Attends le signal VERT…";
    progressText.textContent = `Essai ${trials.length + 1} / ${TOTAL_TRIALS}`;
    const delayMs = 1100 + Math.floor(Math.random() * 1900);
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      phase = "go";
      stimulusAt = performance.now();
      padBtn.dataset.state = "go";
      padBtn.textContent = "TAPE MAINTENANT !";
    }, delayMs);
  }

  async function finalizeSession() {
    clearPendingTimer();
    phase = "done";
    padBtn.dataset.state = "done";
    const med = Math.round(median(trials));
    const lapses = trials.filter((rt) => rt >= LAPSE_THRESHOLD_MS).length;
    const prevMedians = history
      .map((x) => Number(x?.pvtMedian))
      .filter((n) => Number.isFinite(n));
    const z = computeLocalZScore(med, prevMedians);
    const flag = lapses >= 2 || med >= 285 ? "RED" : lapses >= 1 ? "AMBER" : flagFromZScore(z, true);
    const dateIso = todayLocalIso();

    const entry = {
      date: dateIso,
      pvtMedian: med,
      pvtLapses: lapses,
      falseStarts,
      z,
      flag,
    };
    history = [entry, ...history.filter((x) => x.date !== dateIso)];
    writeLocalArray(HISTORY_KEY, history, 120, storage);

    padBtn.textContent = `Terminé : ${med} ms (${lapses} lapse) — Rejouer`;
    progressText.textContent = `${TOTAL_TRIALS} / ${TOTAL_TRIALS} essais complétés`;
    renderMetrics(entry);
    renderHistory();

    const syncRes = await commitReadinessMeasurement({
      sourceModule: "neuro-readiness",
      eventType: "neuro_readiness",
      dateIso,
      payload: {
        pvt_median: med,
        pvt_lapses: lapses,
        false_starts: falseStarts,
        cognitive_z: z,
        flag,
      },
      ledgerFlags: { snc: flag },
      intervalsPatch: { PvtMedian: med, PvtLapses: lapses },
      dataClient: ctx.dataClient ?? null,
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
    });

    feedbackEl.dataset.tone = "ok";
    feedbackEl.textContent = `PVT-B enregistré (SNC ${flag}) · Outbox: ${syncRes.outbox.flushed ? "synchronisé PC" : "en file"} · ${syncRes.intervals.message}`;
    ctx.onReadinessUpdated?.();
  }

  padBtn.addEventListener("pointerdown", () => {
    if (phase === "idle" || phase === "done") {
      trials = [];
      falseStarts = 0;
      feedbackEl.textContent = "";
      scheduleNextTrial();
      return;
    }
    if (phase === "waiting") {
      falseStarts += 1;
      feedbackEl.dataset.tone = "error";
      feedbackEl.textContent = "Faux départ ! Attends le signal vert.";
      scheduleNextTrial();
      return;
    }
    if (phase === "go") {
      const rt = Math.round(performance.now() - stimulusAt);
      if (rt < 100) {
        falseStarts += 1;
        scheduleNextTrial();
        return;
      }
      trials.push(rt);
      feedbackEl.dataset.tone = "ok";
      feedbackEl.textContent = `Dernier essai : ${rt} ms`;
      if (trials.length >= TOTAL_TRIALS) {
        finalizeSession().catch(() => {});
      } else {
        scheduleNextTrial();
      }
    }
  });

  const card = h(
    "article",
    { __doc: doc, className: "section-card native-module-card" },
    h(
      "div",
      { __doc: doc, className: "section-head" },
      h("h2", { __doc: doc, className: "section-title" }, "🧠 NeuroReadiness — PVT-B Réflexe"),
      h("span", { __doc: doc, className: "section-meta" }, "Axe SNC · performance.now()")
    ),
    padBtn,
    progressText,
    metricsBox,
    feedbackEl
  );

  const histCard = h(
    "article",
    { __doc: doc, className: "section-card native-module-card" },
    h("h3", { __doc: doc, className: "section-title" }, "Historique récent (7 derniers jours)"),
    historyList
  );

  clearEl(container);
  container.appendChild(h("div", { __doc: doc, className: "native-view-stack" }, card, histCard));
  renderMetrics();
  renderHistory();
}

export function unmount() {
  clearPendingTimer();
  if (activeContainer) {
    clearEl(activeContainer);
    activeContainer = null;
  }
}
