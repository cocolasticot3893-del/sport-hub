/**
 * Vue SPA native GlycoLab 30 (`modules/pilotage/glycolab30/view.js`, Lot 4).
 * - Zéro globale `window.Glyco*`, zéro `.innerHTML`, thème sombre unifié.
 * - Stockage principal dans `sport_hub_db_v2` (`timeseries_cgm_bio`) avec quota-guard.
 * - Courbes CGM 24h / 30j avec corridor 70–140 mg/dL via `shared/chartCanvas.js`.
 * - Émet `enqueueUnifiedEvent({ source_module: "glycolab30", event_type: "glycolab30_snapshot", ... })`.
 * - Sous-onglet Bilans Sanguins (`blood_biomarkers`) depuis `/api/v1/bio` ou le snapshot chiffré.
 */

import { clearEl, h } from "../../../shared/dom.js";
import { mountLineChart } from "../../../shared/chartCanvas.js";
import { loadGlycoStateAsync, saveGlycoStateWithQuotaGuard } from "../../../shared/db.js";
import { DATA_MODES } from "../../../shared/dataClient.js";
import { loadVault } from "../../../shared/vault.js";

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {{ destroy: () => void } | null} */
let activeChart = null;

const BIOMARKER_PRESETS = Object.freeze([
  { name: "Ferritine", unit: "ng/mL", refLow: 50, refHigh: 150 },
  { name: "Vitamine D", unit: "ng/mL", refLow: 30, refHigh: 70 },
  { name: "Vitamine B12", unit: "pg/mL", refLow: 300, refHigh: 900 },
  { name: "HbA1c", unit: "%", refLow: 4.5, refHigh: 5.6 },
  { name: "Hémoglobine", unit: "g/dL", refLow: 13.5, refHigh: 17.5 },
  { name: "CRP-us", unit: "mg/L", refLow: 0, refHigh: 1.0 },
  { name: "Cortisol matin", unit: "nmol/L", refLow: 170, refHigh: 540 },
  { name: "Testostérone", unit: "ng/mL", refLow: 3.5, refHigh: 9.0 },
  { name: "TSH", unit: "mUI/L", refLow: 0.4, refHigh: 2.5 },
  { name: "Magnésium érythrocytaire", unit: "mg/L", refLow: 45, refHigh: 65 },
]);

function classifyBiomarkerStatus(value, refLow, refHigh) {
  const v = Number(value);
  if (!Number.isFinite(v)) return { label: "—", cls: "bio-status-badge" };
  if (refLow != null && Number.isFinite(Number(refLow)) && v < Number(refLow)) {
    return { label: "BAS", cls: "bio-status-badge bio-status-low" };
  }
  if (refHigh != null && Number.isFinite(Number(refHigh)) && v > Number(refHigh)) {
    return { label: "HAUT", cls: "bio-status-badge bio-status-high" };
  }
  return { label: "OPTIMAL", cls: "bio-status-badge bio-status-optimal" };
}

async function postBloodBiomarkerLive(entry, storageImpl = null) {
  const vault = loadVault(storageImpl);
  const baseUrl = String(vault.sportCoreUrl || "http://127.0.0.1:8091").replace(/\/+$/, "");
  const token = String(vault.sportCoreToken || "").trim();
  if (!token || typeof globalThis.fetch !== "function") return null;
  const resp = await globalThis.fetch(`${baseUrl}/api/v1/bio/biomarkers`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-SportCore-Token": token,
    },
    body: JSON.stringify(entry),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return await resp.json();
}

function computeCgmStats(readings = []) {
  const vals = readings.map((r) => Number(r?.mgdl ?? r?.value)).filter((n) => Number.isFinite(n) && n > 20 && n < 500);
  if (vals.length === 0) return { count: 0, mean: null, tirPct: null, cvPct: null };
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const inRange = vals.filter((v) => v >= 70 && v <= 140).length;
  const variance = vals.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / vals.length;
  const cvPct = mean > 0 ? (Math.sqrt(variance) / mean) * 100 : 0;
  return {
    count: vals.length,
    mean: Math.round(mean),
    tirPct: Math.round((inRange / vals.length) * 100),
    cvPct: Math.round(cvPct * 10) / 10,
  };
}

function parseLibreCsvText(csvText) {
  const lines = String(csvText || "").split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    const m = line.match(/(\d{2}[-/]\d{2}[-/]\d{4}\s+\d{2}:\d{2}|\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2})[^0-9]*?(\d{2,3})(?:[.,]\d+)?/);
    if (!m) continue;
    const val = Number(m[2]);
    if (val >= 40 && val <= 400) {
      out.push({ at: m[1], mgdl: val });
    }
  }
  return out;
}

async function fetchBioBiomarkers(storageImpl = null) {
  const vault = loadVault(storageImpl);
  const baseUrl = String(vault.sportCoreUrl || "http://127.0.0.1:8091").replace(/\/+$/, "");
  const token = String(vault.sportCoreToken || "").trim();
  if (!token || typeof globalThis.fetch !== "function") return null;
  const resp = await globalThis.fetch(`${baseUrl}/api/v1/bio`, {
    headers: { Accept: "application/json", "X-SportCore-Token": token },
  });
  if (!resp.ok) return null;
  return await resp.json();
}

export async function mount(container, ctx = {}) {
  unmount();
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;
  const bundle = typeof ctx.getBundle === "function" ? ctx.getBundle() : null;
  const isLivePc = (ctx.getDataMode?.() || DATA_MODES.OFFLINE_CACHE) === DATA_MODES.LIVE_PC;

  let activeTab = "cgm";
  let state = (await loadGlycoStateAsync({ storageImpl: storage }).catch(() => null)) || {
    readings: [],
    meals: [],
  };
  if (!Array.isArray(state.readings)) state.readings = [];
  if (!Array.isArray(state.meals)) state.meals = [];

  const bodyHost = h("div", { __doc: doc, className: "native-view-stack" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });

  async function persistAndNotify(reason = "update") {
    await saveGlycoStateWithQuotaGuard(state, { storageImpl: storage });
    const stats = computeCgmStats(state.readings);
    if (ctx.dataClient && typeof ctx.dataClient.enqueueUnifiedEvent === "function") {
      try {
        await ctx.dataClient.enqueueUnifiedEvent({
          source_module: "glycolab30",
          event_type: "glycolab30_snapshot",
          payload: {
            reason,
            readings_count: stats.count,
            mean_mgdl: stats.mean,
            tir_70_140_pct: stats.tirPct,
            cv_pct: stats.cvPct,
            meals_count: state.meals.length,
            updated_at: new Date().toISOString(),
          },
        });
      } catch {
        // Outbox best-effort
      }
    }
  }

  function renderCgmTab() {
    if (activeChart) {
      activeChart.destroy();
      activeChart = null;
    }
    clearEl(bodyHost);

    const stats = computeCgmStats(state.readings);
    const kpis = h(
      "div",
      { __doc: doc, className: "native-kpi-row" },
      ...[
        ["Points CGM", String(stats.count)],
        ["Moyenne", stats.mean != null ? `${stats.mean} mg/dL` : "—"],
        ["TIR 70–140", stats.tirPct != null ? `${stats.tirPct} %` : "—"],
        ["CV %", stats.cvPct != null ? `${stats.cvPct} %` : "—"],
      ].map(([l, v]) =>
        h(
          "div",
          { __doc: doc, className: "native-kpi-card" },
          h("span", { __doc: doc, className: "native-kpi-label" }, l),
          h("strong", { __doc: doc, className: "native-kpi-value" }, v)
        )
      )
    );

    const chartHost = h("div", { __doc: doc });
    const inputMgdl = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "40", max: "400", placeholder: "ex: 94" }));
    const inputCarbs = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "0", max: "250", placeholder: "Glucides (g/h)" }));
    const inputGi = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "0", max: "5", value: "0" }));
    const csvInput = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "file", accept: ".csv,text/csv" }));

    csvInput.addEventListener("change", async () => {
      const file = csvInput.files?.[0];
      if (!file) return;
      const text = await file.text();
      const imported = parseLibreCsvText(text);
      if (imported.length === 0) {
        feedbackEl.dataset.tone = "error";
        feedbackEl.textContent = "Aucune mesure CGM reconnue dans ce CSV.";
        return;
      }
      state.readings = [...state.readings, ...imported].slice(-5000);
      await persistAndNotify("csv_import");
      feedbackEl.dataset.tone = "ok";
      feedbackEl.textContent = `${imported.length} points CGM importés et mis en file SportCore.`;
      renderCgmTab();
    });

    const form = h(
      "form",
      {
        __doc: doc,
        className: "native-form",
        onSubmit: async (ev) => {
          ev.preventDefault();
          const val = Number(inputMgdl.value);
          const carbs = Number(inputCarbs.value);
          const gi = Math.min(5, Math.max(0, Number(inputGi.value) || 0));
          if (Number.isFinite(val) && val >= 40 && val <= 400) {
            state.readings.push({ at: new Date().toISOString(), mgdl: val });
          }
          if (Number.isFinite(carbs) && carbs > 0) {
            state.meals.push({ at: new Date().toISOString(), carbs_g: carbs, gi_score: gi });
          }
          await persistAndNotify("manual_entry");
          feedbackEl.dataset.tone = "ok";
          feedbackEl.textContent = "Entrée CGM / Fueling sauvegardée (IndexedDB + outbox).";
          renderCgmTab();
        },
      },
      h(
        "div",
        { __doc: doc, className: "native-field-grid" },
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Glycémie (mg/dL)"), inputMgdl),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Glucides (g/h)"), inputCarbs),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Tolérance GI (0-5)"), inputGi),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Importer CSV LibreView"), csvInput)
      ),
      h("button", { __doc: doc, type: "submit", className: "btn btn-primary" }, "💾 Enregistrer mesure / repas")
    );

    bodyHost.appendChild(
      h(
        "article",
        { __doc: doc, className: "section-card" },
        h("h3", { __doc: doc, className: "section-title" }, "Courbe CGM & Corridor métabolique 70–140 mg/dL"),
        kpis,
        chartHost,
        form
      )
    );

    if (state.readings.length > 0) {
      activeChart = mountLineChart(chartHost, {
        doc,
        series: [{ label: "CGM", unit: "mg/dL", color: "#5FA8EE", data: state.readings.map((r, i) => ({ x: i, y: Number(r.mgdl) })) }],
        bands: [{ yMin: 70, yMax: 140, color: "rgba(52, 211, 153, 0.14)", label: "Corridor cible 70–140 mg/dL" }],
        formatX: (idx) => `#${Math.round(idx)}`,
        formatY: (v) => `${Math.round(v)}`,
      });
    }
  }

  async function renderBioTab() {
    if (activeChart) {
      activeChart.destroy();
      activeChart = null;
    }
    clearEl(bodyHost);

    let bioRows = Array.isArray(bundle?.blood_biomarkers) ? [...bundle.blood_biomarkers] : [];
    if (isLivePc) {
      try {
        const res = await fetchBioBiomarkers(storage);
        if (Array.isArray(res?.biomarkers)) bioRows = res.biomarkers;
        else if (Array.isArray(res?.blood_biomarkers)) bioRows = res.blood_biomarkers;
        else if (Array.isArray(res)) bioRows = res;
      } catch {
        // Fallback snapshot
      }
    }

    const inputDate = /** @type {HTMLInputElement} */ (
      h("input", { __doc: doc, type: "date", value: new Date().toISOString().slice(0, 10) })
    );
    const inputMarker = /** @type {HTMLInputElement} */ (
      h("input", { __doc: doc, type: "text", placeholder: "Marqueur (ex: Ferritine)" })
    );
    const inputVal = /** @type {HTMLInputElement} */ (
      h("input", { __doc: doc, type: "number", step: "0.01", placeholder: "Valeur" })
    );
    const inputUnit = /** @type {HTMLInputElement} */ (
      h("input", { __doc: doc, type: "text", placeholder: "Unité (ng/mL)" })
    );
    const inputLow = /** @type {HTMLInputElement} */ (
      h("input", { __doc: doc, type: "number", step: "0.01", placeholder: "Ref min" })
    );
    const inputHigh = /** @type {HTMLInputElement} */ (
      h("input", { __doc: doc, type: "number", step: "0.01", placeholder: "Ref max" })
    );

    const presetBar = h(
      "div",
      { __doc: doc, className: "interference-bar" },
      ...BIOMARKER_PRESETS.map((p) =>
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: "btn btn-sm",
            onClick: () => {
              inputMarker.value = p.name;
              inputUnit.value = p.unit;
              inputLow.value = String(p.refLow);
              inputHigh.value = String(p.refHigh);
            },
          },
          p.name
        )
      )
    );

    const list = h("ul", { __doc: doc, className: "native-history-list" });
    const renderBioList = () => {
      clearEl(list);
      if (bioRows.length === 0) {
        list.appendChild(
          h("li", { __doc: doc, className: "native-empty" }, "Aucun bilan sanguin enregistré.")
        );
        return;
      }
      for (const b of bioRows.slice(0, 25)) {
        const name = b.marker || b.biomarker || b.marker_name || b.name || "Marqueur";
        const val = b.value != null ? `${b.value} ${b.unit || ""}`.trim() : "—";
        const dt = String(b.sample_date || b.date || "").slice(0, 10);
        const st = classifyBiomarkerStatus(b.value, b.ref_low, b.ref_high);
        list.appendChild(
          h(
            "li",
            { __doc: doc, className: "native-history-item" },
            h("span", { __doc: doc }, `${dt} — ${name}`),
            h(
              "span",
              { __doc: doc, className: "native-actions" },
              h("strong", { __doc: doc, className: "tabular-nums" }, val),
              h("span", { __doc: doc, className: st.cls }, st.label)
            )
          )
        );
      }
    };

    const bioForm = h(
      "form",
      {
        __doc: doc,
        className: "native-form",
        onSubmit: async (ev) => {
          ev.preventDefault();
          const markerName = inputMarker.value.trim();
          const numVal = Number(inputVal.value);
          if (!markerName || !Number.isFinite(numVal)) {
            feedbackEl.dataset.tone = "error";
            feedbackEl.textContent = "Renseigne au moins le marqueur et sa valeur numérique.";
            return;
          }
          const entry = {
            sample_date: inputDate.value || new Date().toISOString().slice(0, 10),
            marker_name: markerName,
            value: numVal,
            unit: inputUnit.value.trim(),
            ref_low: inputLow.value !== "" ? Number(inputLow.value) : null,
            ref_high: inputHigh.value !== "" ? Number(inputHigh.value) : null,
            notes: "",
          };
          try {
            if (isLivePc) {
              await postBloodBiomarkerLive(entry, storage);
              feedbackEl.dataset.tone = "ok";
              feedbackEl.textContent = `${markerName} enregistré dans DuckDB + blood_biomarkers.csv.`;
            } else if (ctx.dataClient && typeof ctx.dataClient.enqueueUnifiedEvent === "function") {
              await ctx.dataClient.enqueueUnifiedEvent({
                source_module: "glycolab30",
                event_type: "blood_biomarker",
                event_date: entry.sample_date,
                payload: entry,
              });
              feedbackEl.dataset.tone = "ok";
              feedbackEl.textContent = `${markerName} mis en file Outbox (sync automatique au retour PC).`;
            }
            bioRows = [{ ...entry, marker: markerName }, ...bioRows];
            renderBioList();
            inputVal.value = "";
          } catch (err) {
            feedbackEl.dataset.tone = "error";
            feedbackEl.textContent = String(err?.message || err);
          }
        },
      },
      presetBar,
      h(
        "div",
        { __doc: doc, className: "native-field-grid" },
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Date prélèvement"), inputDate),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Marqueur"), inputMarker),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Valeur"), inputVal),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Unité"), inputUnit),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Ref min"), inputLow),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Ref max"), inputHigh)
      ),
      h("button", { __doc: doc, type: "submit", className: "btn btn-primary" }, "💾 Enregistrer le marqueur")
    );

    renderBioList();
    bodyHost.appendChild(
      h(
        "article",
        { __doc: doc, className: "section-card" },
        h("h3", { __doc: doc, className: "section-title" }, "🧪 Bilans Sanguins Longitudinaux (blood_biomarkers)"),
        bioForm,
        list
      )
    );
  }

  async function renderAll() {
    clearEl(container);
    container.appendChild(
      h(
        "div",
        { __doc: doc, className: "native-view-stack" },
        h(
          "article",
          { __doc: doc, className: "section-card" },
          h("h2", { __doc: doc, className: "section-title" }, "🩸 GlycoLab 30 — CGM, Fueling GI & Bilans Sanguins"),
          h(
            "div",
            { __doc: doc, className: "native-actions" },
            h(
              "button",
              {
                __doc: doc,
                type: "button",
                className: activeTab === "cgm" ? "btn btn-primary btn-sm" : "btn btn-sm",
                onClick: () => {
                  activeTab = "cgm";
                  renderAll();
                },
              },
              "📉 CGM & Fueling GI"
            ),
            h(
              "button",
              {
                __doc: doc,
                type: "button",
                className: activeTab === "bio" ? "btn btn-primary btn-sm" : "btn btn-sm",
                onClick: () => {
                  activeTab = "bio";
                  renderAll();
                },
              },
              "🧪 Bilans Sanguins"
            )
          ),
          feedbackEl
        ),
        bodyHost
      )
    );
    if (activeTab === "bio") await renderBioTab();
    else renderCgmTab();
  }

  await renderAll();
}

export function unmount() {
  if (activeChart) {
    activeChart.destroy();
    activeChart = null;
  }
  if (activeContainer) {
    clearEl(activeContainer);
    activeContainer = null;
  }
}
