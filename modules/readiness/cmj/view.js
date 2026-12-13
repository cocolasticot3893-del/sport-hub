/**
 * Vue SPA native CMJ Lab (`modules/readiness/cmj/view.js`, Lot 2).
 * Saisie/calcul saut contre-mouvement (temps de vol ms -> hauteur cm via h = g*t²/8, CV %, RSI-mod),
 * persistance `cmj_telemetry_sessions_v2`, raccordement effectif à `ecosystemLedger` (SNC + Tendon direct)
 * et `enqueueUnifiedEvent` (`source_module: "cmj"`).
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

const STORAGE_KEY = "cmj_telemetry_sessions_v2";
const GRAVITY_MS2 = 9.81;

/** @type {HTMLElement | null} */
let activeContainer = null;

export function flightTimeMsToHeightCm(ftMs) {
  const tSec = Number(ftMs) / 1000;
  if (!Number.isFinite(tSec) || tSec <= 0) return null;
  return Math.round(((GRAVITY_MS2 * tSec * tSec) / 8) * 100 * 10) / 10;
}

export async function mount(container, ctx = {}) {
  unmount();
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;

  let sessions = readLocalArray(STORAGE_KEY, storage);

  const ft1 = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "cmjFt1", type: "number", step: "1", min: "150", max: "950", placeholder: "ex: 550" })
  );
  const ft2 = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "cmjFt2", type: "number", step: "1", min: "150", max: "950", placeholder: "ex: 558" })
  );
  const ft3 = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "cmjFt3", type: "number", step: "1", min: "150", max: "950", placeholder: "ex: 554" })
  );
  const tttInput = /** @type {HTMLInputElement} */ (
    h("input", {
      __doc: doc,
      id: "cmjTtt",
      type: "number",
      step: "10",
      min: "200",
      max: "1500",
      placeholder: "optionnel (ex: 680)",
    })
  );

  const metricsBox = h("div", { __doc: doc, className: "native-kpi-row" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const historyList = h("ul", { __doc: doc, className: "native-history-list" });

  function computeMetrics() {
    const heights = [ft1.value, ft2.value, ft3.value]
      .map((v) => flightTimeMsToHeightCm(Number(v)))
      .filter((v) => v !== null);
    if (heights.length === 0) return null;

    const mean = heights.reduce((a, b) => a + b, 0) / heights.length;
    const jhMean = Math.round(mean * 10) / 10;
    let cvPct = 0;
    if (heights.length >= 2) {
      const variance = heights.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (heights.length - 1);
      cvPct = Math.round((Math.sqrt(variance) / mean) * 1000) / 10;
    }
    const tttMs = Number(tttInput.value);
    const rsiMod =
      Number.isFinite(tttMs) && tttMs > 100
        ? Math.round(((jhMean / 100) / (tttMs / 1000)) * 100) / 100
        : null;

    const prevMeans = sessions
      .map((s) => Number(s?.jhMean))
      .filter((n) => Number.isFinite(n));
    const z = computeLocalZScore(jhMean, prevMeans);
    const flag = flagFromZScore(z, false);
    return { jhMean, cvPct, rsiMod, z, flag, trials: heights.length };
  }

  function renderPreview() {
    clearEl(metricsBox);
    const m = computeMetrics();
    const cards = [
      ["Hauteur moy.", m ? `${m.jhMean.toFixed(1)} cm` : "—"],
      ["CV essais", m ? `${m.cvPct.toFixed(1)} %` : "—"],
      ["RSI-mod", m && m.rsiMod !== null ? m.rsiMod.toFixed(2) : "—"],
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
            `${Number(item.jhMean ?? 0).toFixed(1)} cm · CV ${Number(item.cvPct ?? 0).toFixed(1)}%${item.rsiMod ? ` · RSI ${item.rsiMod}` : ""}`
          )
        )
      );
    }
  }

  for (const el of [ft1, ft2, ft3, tttInput]) {
    el.addEventListener("input", renderPreview);
  }

  const form = h(
    "form",
    {
      __doc: doc,
      className: "native-form",
      onSubmit: async (ev) => {
        ev.preventDefault();
        const m = computeMetrics();
        if (!m) {
          feedbackEl.dataset.tone = "error";
          feedbackEl.textContent = "Renseigne au moins un temps de vol valide (ms).";
          return;
        }
        const dateIso = todayLocalIso();
        const entry = {
          date: dateIso,
          jhMean: m.jhMean,
          cvPct: m.cvPct,
          rsiMod: m.rsiMod,
          z: m.z,
          flag: m.flag,
        };
        sessions = [entry, ...sessions.filter((s) => s.date !== dateIso)];
        writeLocalArray(STORAGE_KEY, sessions, 120, storage);

        const syncRes = await commitReadinessMeasurement({
          sourceModule: "cmj",
          eventType: "cmj",
          dateIso,
          payload: {
            jh_mean_cm: m.jhMean,
            cv_pct: m.cvPct,
            rsi_mod: m.rsiMod,
            z_score: m.z,
            flag: m.flag,
          },
          ledgerFlags: { snc: m.flag, tendon: m.flag },
          intervalsPatch: { CMJHeight: m.jhMean },
          dataClient: ctx.dataClient ?? null,
          storageImpl: storage,
          fetchImpl: ctx.fetchImpl,
        });

        feedbackEl.dataset.tone = "ok";
        feedbackEl.textContent = `CMJ enregistré (${m.jhMean} cm · SNC/Tendon ${m.flag}) · Outbox: ${syncRes.outbox.flushed ? "synchronisé PC" : "en file"} · ${syncRes.intervals.message}`;
        renderPreview();
        renderHistory();
        ctx.onReadinessUpdated?.();
      },
    },
    h(
      "div",
      { __doc: doc, className: "native-field-grid" },
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "cmjFt1" }, "Essai 1 — Vol (ms)"), ft1),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "cmjFt2" }, "Essai 2 — Vol (ms)"), ft2),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "cmjFt3" }, "Essai 3 — Vol (ms)"), ft3),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "cmjTtt" }, "Temps contraction (ms, opt.)"), tttInput)
    ),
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
      h("h2", { __doc: doc, className: "section-title" }, "🦘 CMJ Lab — Saut Contre-Mouvement"),
      h("span", { __doc: doc, className: "section-meta" }, "Axes SNC & Tendon · Direct")
    ),
    form
  );

  const histCard = h(
    "article",
    { __doc: doc, className: "section-card native-module-card" },
    h("h3", { __doc: doc, className: "section-title" }, "Historique récent (7 derniers jours)"),
    historyList
  );

  clearEl(container);
  container.appendChild(h("div", { __doc: doc, className: "native-view-stack" }, card, histCard));
  renderPreview();
  renderHistory();
}

export function unmount() {
  if (activeContainer) {
    clearEl(activeContainer);
    activeContainer = null;
  }
}
