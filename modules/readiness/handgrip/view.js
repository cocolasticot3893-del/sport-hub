/**
 * Vue SPA native Handgrip (`modules/readiness/handgrip/view.js`, Lot 2).
 * Saisie bilatérale G/D, calcul moyenne/asymétrie/z-score, persistance `handgrip_hist_v1`,
 * mise à jour `ecosystemLedger` (SNC direct) et `enqueueUnifiedEvent`.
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
  resolveIntervalsCredentials,
  todayLocalIso,
  writeLocalArray,
} from "../readinessSync.js";

const HANDGRIP_HIST_SLOT = "handgrip_hist_v1";
const LOCAL_CFG_KEY = "handgrip_cfg";

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {{ update: () => void, destroy: () => void } | null} */
let activeHistoryWidget = null;
/** @type {(() => void) | null} */
let unsubscribeBridge = null;
let activeMountToken = 0;

export async function mount(container, ctx = {}) {
  unmount();
  activeMountToken += 1;
  const myMountToken = activeMountToken;
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;

  let history = readTestHistory("handgrip", storage);
  const last = history[0] || null;

  const inputL = /** @type {HTMLInputElement} */ (
    h("input", {
      __doc: doc,
      id: "hgLeftInput",
      type: "number",
      step: "0.1",
      min: "5",
      max: "120",
      placeholder: "ex: 52.4",
      value: last?.left != null ? String(last.left) : "",
    })
  );
  const inputR = /** @type {HTMLInputElement} */ (
    h("input", {
      __doc: doc,
      id: "hgRightInput",
      type: "number",
      step: "0.1",
      min: "5",
      max: "120",
      placeholder: "ex: 53.8",
      value: last?.right != null ? String(last.right) : "",
    })
  );

  const icuStatusBadge = h("span", { __doc: doc, className: "readiness-icu-pill" });
  const btnSyncHistory = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "↻ Sync Intervals")
  );
  const metricsBox = h("div", { __doc: doc, className: "native-kpi-row" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const historyList = h("ul", { __doc: doc, className: "native-history-list" });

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

  function computeMetrics() {
    const l = Number(inputL.value);
    const r = Number(inputR.value);
    if (!Number.isFinite(l) || !Number.isFinite(r) || l <= 0 || r <= 0) {
      return null;
    }
    const mean = Math.round(((l + r) / 2) * 100) / 100;
    const asymPct = Math.round((Math.abs(l - r) / mean) * 1000) / 10;
    const prevMeans = history
      .map((item) => Number(item?.mean))
      .filter((n) => Number.isFinite(n));
    const z = computeLocalZScore(mean, prevMeans);
    const flag = asymPct > 12 ? "AMBER" : flagFromZScore(z, false);
    return { left: l, right: r, mean, asymPct, z, flag };
  }

  function renderPreview() {
    clearEl(metricsBox);
    const m = computeMetrics();
    const cards = [
      ["Moyenne G/D", m ? `${m.mean.toFixed(1)} kg` : "—"],
      ["Asymétrie", m ? `${m.asymPct.toFixed(1)} %` : "—"],
      ["Z-score local", m && m.z !== null ? `${m.z >= 0 ? "+" : ""}${m.z.toFixed(2)}` : "n/a"],
      ["Drapeau SNC", m ? m.flag : "—"],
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
        h("li", { __doc: doc, className: "native-empty" }, "Aucune mesure Handgrip enregistrée.")
      );
      return;
    }
    for (const item of history.slice(0, 7)) {
      const leftTxt = Number.isFinite(Number(item.left)) ? Number(item.left).toFixed(1) : "—";
      const rightTxt = Number.isFinite(Number(item.right)) ? Number(item.right).toFixed(1) : "—";
      const meanTxt = Number.isFinite(Number(item.mean)) ? Number(item.mean).toFixed(1) : "—";
      historyList.appendChild(
        h(
          "li",
          { __doc: doc, className: "native-history-item" },
          h("span", { __doc: doc }, String(item.date ?? "")),
          h(
            "strong",
            { __doc: doc, className: "tabular-nums" },
            `G ${leftTxt} / D ${rightTxt} kg (moy ${meanTxt})`
          )
        )
      );
    }
  }

  inputL.addEventListener("input", renderPreview);
  inputR.addEventListener("input", renderPreview);

  const form = h(
    "form",
    {
      __doc: doc,
      className: "native-form",
      onSubmit: async (ev) => {
        ev.preventDefault();
        const m = computeMetrics();
        if (!m) {
          feedbackEl.textContent = "Renseigne des valeurs positives (kg) pour la main gauche et la main droite.";
          feedbackEl.dataset.tone = "error";
          return;
        }
        const dateIso = todayLocalIso();
        const entry = {
          date: dateIso,
          left: m.left,
          right: m.right,
          mean: m.mean,
          asymPct: m.asymPct,
          z: m.z,
          flag: m.flag,
        };
        history = [entry, ...history.filter((x) => x.date !== dateIso)];
        writeLocalArray(HANDGRIP_HIST_SLOT, history, 120, storage);

        feedbackEl.dataset.tone = "pending";
        feedbackEl.textContent = "Enregistrement local, ledger & synchro en cours…";

        const syncRes = await commitReadinessMeasurement({
          sourceModule: "handgrip",
          eventType: "morning_readiness",
          dateIso,
          payload: {
            handgrip_left: m.left,
            handgrip_right: m.right,
            handgrip_mean: m.mean,
            handgrip_asym_pct: m.asymPct,
            z_score: m.z,
            flag: m.flag,
          },
          ledgerFlags: { snc: m.flag },
          intervalsPatch: { HandgripGauche: m.left, HandgripDroit: m.right },
          localConfigKey: "handgrip_cfg",
          dataClient: ctx.dataClient ?? null,
          bridge: ctx.bridge ?? null,
          storageImpl: storage,
          fetchImpl: ctx.fetchImpl,
          navigatorImpl: ctx.navigatorImpl,
        });

        if (syncRes.intervals.ok) {
          recordConfirmedIntervalsEntry("handgrip", entry, storage);
          refreshIntervalsHistory({ announce: false }).catch(() => {});
        }
        const fb = formatReadinessFeedback(`Handgrip ${m.mean.toFixed(1)} kg (SNC ${m.flag})`, syncRes);
        feedbackEl.dataset.tone = fb.tone;
        feedbackEl.textContent = fb.text;
        renderPreview();
        renderHistory();
        activeHistoryWidget?.update();
        ctx.onReadinessUpdated?.();
      },
    },
    h(
      "div",
      { __doc: doc, className: "native-field-grid native-field-grid-2col" },
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "hgLeftInput" }, "Main Gauche (kg)"), inputL),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "hgRightInput" }, "Main Droite (kg)"), inputR)
    ),
    h("div", { __doc: doc, className: "readiness-status-strip" }, icuStatusBadge, btnSyncHistory),
    metricsBox,
    h(
      "div",
      { __doc: doc, className: "native-actions" },
      h("button", { __doc: doc, type: "submit", className: "btn btn-primary" }, "Enregistrer & Synchroniser")
    ),
    feedbackEl
  );

  const card = h(
    "article",
    { __doc: doc, className: "section-card native-module-card" },
    h(
      "div",
      { __doc: doc, className: "section-head" },
      h("h2", { __doc: doc, className: "section-title" }, "✊ Handgrip — Force G/D"),
      h("span", { __doc: doc, className: "section-meta" }, "SNC · Direct")
    ),
    form
  );

  const historyChartHost = h("div", { __doc: doc, className: "native-history-chart-slot" });

  const histDetails = h(
    "details",
    { __doc: doc, className: "section-card native-module-card native-history-details" },
    h("summary", { __doc: doc, className: "native-history-summary" }, "Historique Handgrip (7 derniers jours)"),
    historyList
  );

  clearEl(container);
  container.appendChild(
    h("div", { __doc: doc, className: "native-view-stack native-view-stack-dense" }, card, historyChartHost, histDetails)
  );
  activeHistoryWidget = mountTestHistoryWidget(historyChartHost, {
    title: "📈 Évolution Handgrip — Force G/D",
    subtitle: "SNC",
    unit: "kg",
    decimals: 1,
    primaryLabel: "Moyenne G/D",
    primaryColor: "#E56B4E",
    extraSeries: [
      { label: "Gauche", color: "#5FA8EE", getValue: (item) => item?.left },
      { label: "Droite", color: "#34D399", getValue: (item) => item?.right },
    ],
    secondaryMetric: {
      label: "Asymétrie",
      unit: "%",
      decimals: 1,
      getValue: (item) => {
        if (Number.isFinite(Number(item?.asymPct))) return Number(item.asymPct);
        const l = Number(item?.left);
        const r = Number(item?.right);
        return l > 0 && r > 0 ? (Math.abs(l - r) / ((l + r) / 2)) * 100 : null;
      },
    },
    getData: () => readIntervalsChartHistory("handgrip", storage),
    getValue: (item) => item?.mean,
    sourceLabel: "Source : Intervals.icu",
    emptyMessage: "Aucune mesure Handgrip sur Intervals.icu. Clique sur « ↻ Sync Intervals » ou configure tes clés.",
    bridge: ctx.bridge ?? null,
    doc,
  });

  async function refreshIntervalsHistory({ announce = false } = {}) {
    btnSyncHistory.disabled = true;
    const bundle = typeof ctx.getBundle === "function" ? ctx.getBundle() : null;
    const res = await syncTestHistoryFromIntervals("handgrip", {
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
      bundleDaily: bundle?.cockpit_today?.daily_28d ?? null,
      localConfigKey: LOCAL_CFG_KEY,
      bridge: ctx.bridge ?? null,
    });
    if (myMountToken !== activeMountToken) return res;
    btnSyncHistory.disabled = false;
    history = res.entries;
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

  updateIcuBadge();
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
        history = readTestHistory("handgrip", storage);
        updateIcuBadge();
        renderPreview();
        renderHistory();
      }
    });
  }
}

export function unmount() {
  activeMountToken += 1;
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
