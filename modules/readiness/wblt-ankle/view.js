/**
 * Vue SPA native WBLT Cheville (`modules/readiness/wblt-ankle/view.js`, Lot 2).
 * Mesure dorsiflexion G/D (cm), asymétrie, raideur matinale tendon d'Achille (1-5),
 * persistance `wblt_logs`, mise à jour `ecosystemLedger` (Tendon direct) et `enqueueUnifiedEvent`.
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
  formatReadinessFeedback,
  resolveIntervalsCredentials,
  todayLocalIso,
  writeLocalArray,
} from "../readinessSync.js";

const LOGS_KEY = "wblt_logs";
const LOCAL_CFG_KEY = "wblt_cfg";

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {{ update: () => void, destroy: () => void } | null} */
let activeHistoryWidget = null;
/** @type {(() => void) | null} */
let unsubscribeBridge = null;
let activeMountToken = 0;

function evaluateTendonFlag(asymCm, stiffness, minCm) {
  if (stiffness >= 4 || asymCm >= 2.0 || minCm < 8.0) return "RED";
  if (stiffness >= 3 || asymCm >= 1.2 || minCm < 9.5) return "AMBER";
  return "GREEN";
}

export async function mount(container, ctx = {}) {
  unmount();
  activeMountToken += 1;
  const myMountToken = activeMountToken;
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;

  let logs = readTestHistory("wblt", storage);
  const last = logs[0] || null;

  const inputL = /** @type {HTMLInputElement} */ (
    h("input", {
      __doc: doc,
      id: "wbltLeftInput",
      type: "number",
      step: "0.1",
      min: "0",
      max: "25",
      placeholder: "ex: 11.5",
      value: last?.left != null ? String(last.left) : "",
    })
  );
  const inputR = /** @type {HTMLInputElement} */ (
    h("input", {
      __doc: doc,
      id: "wbltRightInput",
      type: "number",
      step: "0.1",
      min: "0",
      max: "25",
      placeholder: "ex: 11.8",
      value: last?.right != null ? String(last.right) : "",
    })
  );
  const inputStiff = /** @type {HTMLInputElement} */ (
    h("input", {
      __doc: doc,
      id: "wbltStiffInput",
      type: "number",
      step: "1",
      min: "1",
      max: "5",
      value: last?.stiffness != null ? String(last.stiffness) : "2",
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
    const stiffness = Math.min(5, Math.max(1, Math.round(Number(inputStiff.value) || 2)));
    if (!Number.isFinite(l) || !Number.isFinite(r) || l <= 0 || r <= 0) {
      return null;
    }
    const asym = Math.round(Math.abs(l - r) * 100) / 100;
    const minCm = Math.min(l, r);
    const prevAsym = logs.map((x) => Number(x?.asym)).filter((n) => Number.isFinite(n));
    const zAsym = computeLocalZScore(asym, prevAsym);
    const flag = evaluateTendonFlag(asym, stiffness, minCm);
    return { left: l, right: r, asym, minCm, stiffness, zAsym, flag };
  }

  function renderPreview() {
    clearEl(metricsBox);
    const m = computeMetrics();
    const cards = [
      ["Minimum G/D", m ? `${m.minCm.toFixed(1)} cm` : "—"],
      ["Asymétrie", m ? `${m.asym.toFixed(1)} cm` : "—"],
      ["Raideur Achille", m ? `${m.stiffness}/5` : "—"],
      ["Drapeau Tendon", m ? m.flag : "—"],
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
    if (logs.length === 0) {
      historyList.appendChild(
        h("li", { __doc: doc, className: "native-empty" }, "Aucune mesure WBLT enregistrée.")
      );
      return;
    }
    for (const item of logs.slice(0, 7)) {
      historyList.appendChild(
        h(
          "li",
          { __doc: doc, className: "native-history-item" },
          h("span", { __doc: doc }, String(item.date ?? "")),
          h(
            "strong",
            { __doc: doc, className: "tabular-nums" },
            `G ${Number(item.left).toFixed(1)} / D ${Number(item.right).toFixed(1)} cm · Δ ${Number(item.asym).toFixed(1)} cm · Raideur ${item.stiffness ?? "—"}/5`
          )
        )
      );
    }
  }

  inputL.addEventListener("input", renderPreview);
  inputR.addEventListener("input", renderPreview);
  inputStiff.addEventListener("input", renderPreview);

  const form = h(
    "form",
    {
      __doc: doc,
      className: "native-form",
      onSubmit: async (ev) => {
        ev.preventDefault();
        const m = computeMetrics();
        if (!m) {
          feedbackEl.textContent = "Saisis des distances WBLT valides en cm (> 0) à gauche et à droite.";
          feedbackEl.dataset.tone = "error";
          return;
        }
        const dateIso = todayLocalIso();
        const entry = {
          date: dateIso,
          left: m.left,
          right: m.right,
          asym: m.asym,
          stiffness: m.stiffness,
          flag: m.flag,
        };
        logs = [entry, ...logs.filter((x) => x.date !== dateIso)];
        writeLocalArray(LOGS_KEY, logs, 120, storage);

        feedbackEl.dataset.tone = "pending";
        feedbackEl.textContent = "Enregistrement local, ledger & synchro en cours…";

        const syncRes = await commitReadinessMeasurement({
          sourceModule: "wblt-ankle",
          eventType: "wblt",
          dateIso,
          payload: {
            wblt_left: m.left,
            wblt_right: m.right,
            wblt_asym: m.asym,
            ankle_stiffness: m.stiffness,
            flag: m.flag,
          },
          ledgerFlags: { tendon: m.flag },
          intervalsPatch: {
            WBLTG: m.left,
            WBLTD: m.right,
            WBLTAsym: m.asym,
            RaideurCheville: m.stiffness,
          },
          localConfigKey: "wblt_cfg",
          dataClient: ctx.dataClient ?? null,
          bridge: ctx.bridge ?? null,
          storageImpl: storage,
          fetchImpl: ctx.fetchImpl,
          navigatorImpl: ctx.navigatorImpl,
        });

        if (syncRes.intervals.ok) {
          recordConfirmedIntervalsEntry("wblt", entry, storage);
          refreshIntervalsHistory({ announce: false }).catch(() => {});
        }
        const fb = formatReadinessFeedback(`WBLT Δ ${m.asym.toFixed(1)} cm (Tendon ${m.flag})`, syncRes);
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
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "wbltLeftInput" }, "Cheville Gauche (cm)"), inputL),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "wbltRightInput" }, "Cheville Droite (cm)"), inputR),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "wbltStiffInput" }, "Raideur Achille (1 = souple, 5 = raide)"), inputStiff)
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
      h("h2", { __doc: doc, className: "section-title" }, "🦶 WBLT Cheville & Achille"),
      h("span", { __doc: doc, className: "section-meta" }, "Tendon · Direct")
    ),
    form
  );

  const historyChartHost = h("div", { __doc: doc, className: "native-history-chart-slot" });

  const histDetails = h(
    "details",
    { __doc: doc, className: "section-card native-module-card native-history-details" },
    h("summary", { __doc: doc, className: "native-history-summary" }, "Historique WBLT (7 derniers jours)"),
    historyList
  );

  clearEl(container);
  container.appendChild(
    h("div", { __doc: doc, className: "native-view-stack native-view-stack-dense" }, card, historyChartHost, histDetails)
  );
  activeHistoryWidget = mountTestHistoryWidget(historyChartHost, {
    title: "📈 Évolution WBLT — Dorsiflexion G/D",
    subtitle: "Mobilité & Tendon d'Achille",
    unit: "cm",
    decimals: 1,
    primaryLabel: "Min G/D",
    primaryColor: "#E56B4E",
    extraSeries: [
      { label: "Gauche", color: "#5FA8EE", getValue: (item) => item?.left },
      { label: "Droite", color: "#34D399", getValue: (item) => item?.right },
    ],
    target: { value: 9.5, label: "Seuil 9.5 cm", color: "rgba(52, 211, 153, 0.8)" },
    secondaryMetric: {
      label: "Asymétrie",
      unit: "cm",
      decimals: 1,
      getValue: (item) => item?.asym,
    },
    getData: () => readIntervalsChartHistory("wblt", storage),
    getValue: (item) => {
      const l = Number(item?.left);
      const r = Number(item?.right);
      return Number.isFinite(l) && Number.isFinite(r) ? Math.min(l, r) : null;
    },
    sourceLabel: "Source : Intervals.icu",
    emptyMessage: "Aucune mesure WBLT sur Intervals.icu. Clique sur « ↻ Sync Intervals » ou configure tes clés.",
    bridge: ctx.bridge ?? null,
    doc,
  });

  async function refreshIntervalsHistory({ announce = false } = {}) {
    btnSyncHistory.disabled = true;
    const bundle = typeof ctx.getBundle === "function" ? ctx.getBundle() : null;
    const res = await syncTestHistoryFromIntervals("wblt", {
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
      bundleDaily: bundle?.cockpit_today?.daily_28d ?? null,
      localConfigKey: LOCAL_CFG_KEY,
      bridge: ctx.bridge ?? null,
    });
    if (myMountToken !== activeMountToken) return res;
    btnSyncHistory.disabled = false;
    logs = res.entries;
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
        logs = readTestHistory("wblt", storage);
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
