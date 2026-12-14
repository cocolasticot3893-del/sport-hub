/**
 * Composant partagé de courbes historiques interactives et métriques synthétiques
 * pour les tests et suivis Sport Hub (`shared/testHistoryWidget.js`).
 *
 * - Zéro `innerHTML` / `outerHTML` / attributs `on*=` (DOM déclaratif via `shared/dom.js`).
 * - S'appuie sur `shared/chartCanvas.js` (Canvas 2D DPR-aware, tactile passif, ResizeObserver).
 * - Mise à jour directe via `.update()` et automatique via `hubBridge.js` (`LEDGER_UPDATED`, `SNAPSHOT_UPDATED`).
 */

import { mountLineChart } from "./chartCanvas.js";
import { clearEl, h } from "./dom.js";
import { HUB_EVENTS } from "./hubBridge.js";

export const HISTORY_WINDOWS = Object.freeze([
  { days: 14, label: "14j" },
  { days: 30, label: "30j" },
  { days: 90, label: "90j" },
  { days: 0, label: "Tout" },
]);

const DAY_MS = 86_400_000;

/**
 * Convertit une date (`YYYY-MM-DD`, ISO complète ou timestamp ms) en timestamp numérique (ms UTC).
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseHistoryTimestamp(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 1e11 ? raw : raw * 1000;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const ts = Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 12, 0, 0);
    return Number.isFinite(ts) ? ts : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Formate un timestamp (ms) en date courte française `JJ/MM` (ou `JJ/MM/AA`).
 * @param {number} ts
 * @param {boolean} [includeYear=false]
 * @returns {string}
 */
export function formatShortDateFr(ts, includeYear = false) {
  if (!Number.isFinite(ts)) return "—";
  const d = new Date(ts);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  if (!includeYear) return `${dd}/${mm}`;
  const yy = String(d.getUTCFullYear()).slice(-2);
  return `${dd}/${mm}/${yy}`;
}

/**
 * Normalise et trie chronologiquement (ancien -> récent) une liste brute d'entrées de test.
 * @param {Array<Record<string, unknown>>} rawItems
 * @param {{ getValue: (item: any) => number | null | undefined, getDate?: (item: any) => unknown }} options
 * @returns {Array<{ ts: number, dateLabel: string, value: number, raw: any }>}
 */
export function normalizeHistoryEntries(rawItems, { getValue, getDate } = {}) {
  if (!Array.isArray(rawItems) || typeof getValue !== "function") return [];
  const readDate =
    typeof getDate === "function"
      ? getDate
      : (item) => item?.date ?? item?.at ?? item?.timestamp ?? item?.ts ?? null;

  const out = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const item = rawItems[i];
    if (!item || typeof item !== "object") continue;
    const val = Number(getValue(item));
    if (!Number.isFinite(val)) continue;
    const rawDate = readDate(item);
    const ts = parseHistoryTimestamp(rawDate);
    if (ts === null) continue;
    const dateLabel =
      typeof rawDate === "string" && /^\d{4}-\d{2}-\d{2}/.test(rawDate.trim())
        ? rawDate.trim().slice(0, 10)
        : new Date(ts).toISOString().slice(0, 10);
    out.push({ ts, dateLabel, value: val, raw: item, _order: i });
  }
  out.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : b._order - a._order));
  return out.map(({ ts, dateLabel, value, raw }) => ({ ts, dateLabel, value, raw }));
}

/**
 * Filtre une série chronologique sur une fenêtre glissante en jours (`0` ou `null` = tout).
 * @param {Array<{ ts: number, value: number, dateLabel?: string, raw?: any }>} points
 * @param {number} windowDays
 * @param {number} [nowMs=Date.now()]
 */
export function filterPointsByWindow(points, windowDays, nowMs = Date.now()) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const days = Number(windowDays);
  if (!Number.isFinite(days) || days <= 0) return points.slice();
  const refNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const cutoff = refNow - days * DAY_MS;
  return points.filter((p) => p && Number.isFinite(p.ts) && p.ts >= cutoff);
}

/**
 * Calcule les métriques synthétiques d'une série historique filtrée.
 * @param {Array<{ ts: number, value: number, dateLabel?: string, raw?: any }>} points
 * @param {{ lowerIsBetter?: boolean, targetValue?: number | null, secondaryValues?: Array<number | null> | null }} [options]
 */
export function computeHistoryMetrics(
  points,
  { lowerIsBetter = false, targetValue = null, secondaryValues = null } = {}
) {
  const valid = Array.isArray(points)
    ? points.filter((p) => p && typeof p.value === "number" && Number.isFinite(p.value))
    : [];

  if (valid.length === 0) {
    return {
      count: 0,
      latest: null,
      latestDate: null,
      previous: null,
      mean: null,
      median: null,
      best: null,
      deltaPrev: null,
      deltaPrevPct: null,
      deltaBaseline: null,
      deltaTarget: null,
      trend: "none",
      trendTone: "neutral",
      secondaryLatest: null,
      secondaryMean: null,
    };
  }

  const values = valid.map((p) => p.value);
  const count = values.length;
  const latestPoint = valid[count - 1];
  const latest = latestPoint.value;
  const latestDate = latestPoint.dateLabel ?? formatShortDateFr(latestPoint.ts);
  const previous = count >= 2 ? valid[count - 2].value : null;

  const mean = values.reduce((acc, v) => acc + v, 0) / count;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const best = lowerIsBetter ? sorted[0] : sorted[sorted.length - 1];

  const deltaPrev = previous !== null ? latest - previous : null;
  const deltaPrevPct =
    deltaPrev !== null && Math.abs(previous) > 1e-9 ? (deltaPrev / Math.abs(previous)) * 100 : null;
  const deltaBaseline = latest - mean;
  const deltaTarget =
    typeof targetValue === "number" && Number.isFinite(targetValue) ? latest - targetValue : null;

  let trend = "flat";
  let trendTone = "neutral";
  if (deltaPrev === null) {
    trend = "none";
  } else if (Math.abs(deltaPrev) < 1e-6) {
    trend = "flat";
  } else {
    trend = deltaPrev > 0 ? "up" : "down";
    const improved = lowerIsBetter ? deltaPrev < 0 : deltaPrev > 0;
    trendTone = improved ? "ok" : "warn";
  }

  let secondaryLatest = null;
  let secondaryMean = null;
  if (Array.isArray(secondaryValues)) {
    const cleanSec = secondaryValues.filter((n) => typeof n === "number" && Number.isFinite(n));
    if (cleanSec.length > 0) {
      secondaryLatest = cleanSec[cleanSec.length - 1];
      secondaryMean = cleanSec.reduce((acc, v) => acc + v, 0) / cleanSec.length;
    }
  }

  return {
    count,
    latest,
    latestDate,
    previous,
    mean,
    median,
    best,
    deltaPrev,
    deltaPrevPct,
    deltaBaseline,
    deltaTarget,
    trend,
    trendTone,
    secondaryLatest,
    secondaryMean,
  };
}

function fmtVal(value, decimals = 1, unit = "") {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const rounded = decimals === 0 ? String(Math.round(value)) : value.toFixed(decimals);
  return unit ? `${rounded} ${unit}` : rounded;
}

function fmtDelta(delta, decimals = 1, unit = "") {
  if (typeof delta !== "number" || !Number.isFinite(delta)) return "—";
  const sign = delta > 0 ? "+" : "";
  const rounded = decimals === 0 ? String(Math.round(delta)) : delta.toFixed(decimals);
  return unit ? `${sign}${rounded} ${unit}` : `${sign}${rounded}`;
}

/**
 * Monte un widget complet d'évolution historique (sélecteur de fenêtre, bandeau KPI,
 * courbe Canvas 2D interactive et état vide propre) dans `hostEl`.
 *
 * @param {HTMLElement} hostEl
 * @param {object} config
 * @returns {{ update: () => void, setWindow: (days: number) => void, destroy: () => void }}
 */
export function mountTestHistoryWidget(
  hostEl,
  {
    title = "Évolution historique",
    subtitle = "",
    unit = "",
    decimals = 1,
    lowerIsBetter = false,
    primaryLabel = "Valeur",
    primaryColor = "#E56B4E",
    extraSeries = [],
    secondaryMetric = null,
    target = null,
    band = null,
    getData = () => [],
    getValue = (item) => item?.value,
    getDate = undefined,
    sourceLabel = "Source : Intervals.icu",
    emptyMessage = "Aucune donnée Intervals.icu synchronisée. Clique sur « ↻ Sync Intervals » ou configure tes clés dans Paramètres.",
    defaultWindow = 30,
    height = 196,
    bridge = null,
    nowProvider = () => Date.now(),
    doc = undefined,
  } = {}
) {
  if (!hostEl) {
    return { update() {}, setWindow() {}, destroy() {} };
  }

  let activeWindow = HISTORY_WINDOWS.some((w) => w.days === defaultWindow) ? defaultWindow : 30;
  /** @type {{ redraw?: () => void, destroy: () => void } | null} */
  let activeChart = null;
  /** @type {(() => void) | null} */
  let unsubscribeBridge = null;
  let destroyed = false;

  const metaEl = h("span", { __doc: doc, className: "section-meta tabular-nums" }, subtitle);
  const windowButtons = new Map();
  const windowBar = h(
    "div",
    { __doc: doc, className: "history-window-bar", role: "group", "aria-label": "Fenêtre temporelle" },
    ...HISTORY_WINDOWS.map((win) => {
      const btn = /** @type {HTMLButtonElement} */ (
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: "history-window-btn",
            dataset: { active: String(win.days === activeWindow), days: String(win.days) },
            onClick: () => setWindow(win.days),
          },
          win.label
        )
      );
      windowButtons.set(win.days, btn);
      return btn;
    })
  );

  const kpiStrip = h("div", { __doc: doc, className: "native-kpi-row history-kpi-strip" });
  const chartHost = h("div", { __doc: doc, className: "history-chart-host" });
  const footnoteEl = h("p", { __doc: doc, className: "native-meta-line history-footnote tabular-nums" });

  const card = h(
    "article",
    { __doc: doc, className: "section-card native-module-card history-widget-card" },
    h(
      "div",
      { __doc: doc, className: "section-head history-widget-head" },
      h("div", { __doc: doc, className: "history-title-group" }, h("h3", { __doc: doc, className: "section-title" }, title), metaEl),
      windowBar
    ),
    kpiStrip,
    chartHost,
    footnoteEl
  );

  clearEl(hostEl);
  hostEl.appendChild(card);

  function destroyChart() {
    if (activeChart) {
      try {
        activeChart.destroy();
      } catch {
        // Nettoyage best-effort
      }
      activeChart = null;
    }
  }

  function renderKpis(metrics) {
    clearEl(kpiStrip);
    const items = [
      {
        label: "Dernière",
        value: fmtVal(metrics.latest, decimals, unit),
        sub: metrics.latestDate ? metrics.latestDate : "",
        tone: "neutral",
      },
      {
        label: activeWindow > 0 ? `Moy. ${activeWindow}j` : "Moyenne",
        value: fmtVal(metrics.mean, decimals, unit),
        sub: metrics.median !== null ? `méd. ${fmtVal(metrics.median, decimals)}` : "",
        tone: "neutral",
      },
      {
        label: lowerIsBetter ? "Meilleur (min)" : "Record (max)",
        value: fmtVal(metrics.best, decimals, unit),
        sub: metrics.count > 0 ? `${metrics.count} mesure${metrics.count > 1 ? "s" : ""}` : "",
        tone: "neutral",
      },
      {
        label: "Δ vs préc.",
        value: fmtDelta(metrics.deltaPrev, decimals, unit),
        sub:
          metrics.deltaPrevPct !== null
            ? `${metrics.deltaPrevPct > 0 ? "+" : ""}${metrics.deltaPrevPct.toFixed(1)} %`
            : "",
        tone: metrics.trendTone,
      },
    ];

    if (secondaryMetric && typeof secondaryMetric.getValue === "function") {
      const secVal = secondaryMetric.mode === "mean" ? metrics.secondaryMean : metrics.secondaryLatest;
      const secDec = secondaryMetric.decimals ?? 1;
      items.push({
        label: secondaryMetric.label || "Secondaire",
        value: fmtVal(secVal, secDec, secondaryMetric.unit || ""),
        sub:
          secondaryMetric.mode !== "mean" && metrics.secondaryMean !== null
            ? `moy. ${fmtVal(metrics.secondaryMean, secDec, secondaryMetric.unit || "")}`
            : "",
        tone: "neutral",
      });
    }

    for (const item of items) {
      const cardEl = h(
        "div",
        {
          __doc: doc,
          className: "native-kpi-card history-kpi-card",
          dataset: { tone: item.tone },
        },
        h("span", { __doc: doc, className: "native-kpi-label" }, item.label),
        h("strong", { __doc: doc, className: "native-kpi-value tabular-nums" }, item.value),
        item.sub ? h("span", { __doc: doc, className: "history-kpi-sub tabular-nums" }, item.sub) : null
      );
      kpiStrip.appendChild(cardEl);
    }
  }

  function update() {
    if (destroyed) return;
    destroyChart();

    const rawItems = typeof getData === "function" ? getData() : [];
    const allPoints = normalizeHistoryEntries(rawItems, { getValue, getDate });
    const nowMs = typeof nowProvider === "function" ? nowProvider() : Date.now();
    const filtered = filterPointsByWindow(allPoints, activeWindow, nowMs);

    const secValues =
      secondaryMetric && typeof secondaryMetric.getValue === "function"
        ? filtered.map((p) => {
            const v = Number(secondaryMetric.getValue(p.raw));
            return Number.isFinite(v) ? v : null;
          })
        : null;

    const targetValue = target && typeof target.value === "number" ? target.value : null;
    const metrics = computeHistoryMetrics(filtered, {
      lowerIsBetter,
      targetValue,
      secondaryValues: secValues,
    });

    const periodLabel = activeWindow > 0 ? `${activeWindow}j` : "Tout";
    const metaParts = [];
    if (subtitle) metaParts.push(subtitle);
    if (sourceLabel) metaParts.push(sourceLabel);
    metaParts.push(`${filtered.length} pt${filtered.length > 1 ? "s" : ""} (${periodLabel})`);
    metaEl.textContent = metaParts.join(" · ");

    renderKpis(metrics);

    if (filtered.length < 2) {
      clearEl(chartHost);
      let msg = emptyMessage;
      if (filtered.length === 0 && allPoints.length > 0 && activeWindow > 0) {
        msg = `Aucune mesure Intervals.icu sur les ${activeWindow} derniers jours (${allPoints.length} mesure${allPoints.length > 1 ? "s" : ""} au total) — sélectionne « Tout ».`;
      } else if (filtered.length === 1) {
        msg = `1 mesure Intervals.icu (${fmtVal(filtered[0].value, decimals, unit)}) — synchronise ou ajoute une 2e mesure sur Intervals.icu pour tracer la courbe.`;
      }
      chartHost.appendChild(h("p", { __doc: doc, className: "hub-chart-empty" }, msg));
      footnoteEl.textContent = sourceLabel || "";
      return;
    }

    const spanDays = (filtered[filtered.length - 1].ts - filtered[0].ts) / DAY_MS;
    const includeYear = spanDays > 180;

    const series = [
      {
        label: primaryLabel,
        color: primaryColor,
        unit,
        data: filtered.map((p) => ({ x: p.ts, y: p.value })),
      },
    ];

    if (Array.isArray(extraSeries)) {
      for (const extra of extraSeries) {
        if (!extra || typeof extra.getValue !== "function") continue;
        const extraData = [];
        for (const p of filtered) {
          const val = Number(extra.getValue(p.raw));
          if (Number.isFinite(val)) {
            extraData.push({ x: p.ts, y: val });
          }
        }
        if (extraData.length >= 2) {
          series.push({
            label: extra.label || "Série",
            color: extra.color || "#5FA8EE",
            unit: extra.unit ?? unit,
            data: extraData,
          });
        }
      }
    }

    const referenceLines = [];
    if (metrics.mean !== null) {
      referenceLines.push({
        y: metrics.mean,
        label: `Moy. ${fmtVal(metrics.mean, decimals, unit)}`,
        color: "rgba(149, 166, 191, 0.78)",
      });
    }
    if (targetValue !== null) {
      referenceLines.push({
        y: targetValue,
        label: target.label || `Cible ${fmtVal(targetValue, decimals, unit)}`,
        color: target.color || "rgba(52, 211, 153, 0.8)",
      });
    }

    activeChart = mountLineChart(chartHost, {
      series,
      bands: band ? [band] : [],
      referenceLines,
      showPoints: "auto",
      height,
      formatX: (x) => formatShortDateFr(x, includeYear),
      formatY: (y) => (decimals === 0 ? String(Math.round(y)) : y.toFixed(decimals)),
      doc,
    });

    const footParts = [];
    if (sourceLabel) footParts.push(sourceLabel);
    footParts.push("Survoler ou toucher un point pour inspecter la mesure");
    if (metrics.deltaBaseline !== null) {
      footParts.push(`Écart vs moy. : ${fmtDelta(metrics.deltaBaseline, decimals, unit)}`);
    }
    if (metrics.deltaTarget !== null && target?.label) {
      footParts.push(`vs ${target.label} : ${fmtDelta(metrics.deltaTarget, decimals, unit)}`);
    }
    footnoteEl.textContent = footParts.join(" · ");
  }

  function setWindow(days) {
    if (!HISTORY_WINDOWS.some((w) => w.days === days)) return;
    activeWindow = days;
    for (const [d, btn] of windowButtons.entries()) {
      btn.dataset.active = String(d === activeWindow);
    }
    update();
  }

  if (bridge && typeof bridge.subscribe === "function") {
    unsubscribeBridge = bridge.subscribe((msg) => {
      if (
        !destroyed &&
        (msg?.type === HUB_EVENTS.LEDGER_UPDATED || msg?.type === HUB_EVENTS.SNAPSHOT_UPDATED)
      ) {
        update();
      }
    });
  }

  update();

  return {
    update,
    setWindow,
    destroy() {
      destroyed = true;
      if (unsubscribeBridge) {
        try {
          unsubscribeBridge();
        } catch {
          // ignore
        }
        unsubscribeBridge = null;
      }
      destroyChart();
      clearEl(hostEl);
    },
  };
}
