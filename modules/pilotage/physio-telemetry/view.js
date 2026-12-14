/**
 * Vue SPA native PhysioPulse Telemetry (`modules/pilotage/physio-telemetry/view.js`, Lot 4).
 * - Invariant critique MacroDroid : `#pilotage/physio-telemetry?source=garmin` et `?mode=debrief`
 *   ouvrent instantanément la vue en mode debrief rapide/vocal (`parseDebriefDeepLink`).
 * - Mode `LIVE_PC` : consomme `/api/v1/activities`, `/api/v1/activities/{id}/streams`, `/api/v1/ppr`,
 *   `/api/v1/thresholds` et le sous-onglet Biomécanique / PedalLab (`/api/v1/pedaling/*`).
 * - Mode Mobile / Offline : bascule sur `shared/intervalsApi.js` + cache `lakehouse_snapshots`.
 * - Graphiques 1 Hz décimés LTTB via `shared/chartCanvas.js`, zéro `.innerHTML`.
 */

import { clearEl, h } from "../../../shared/dom.js";
import { mountLineChart } from "../../../shared/chartCanvas.js";
import { DATA_MODES, resolveSportCoreUrl } from "../../../shared/dataClient.js";
import { fetchActivities } from "../../../shared/intervalsApi.js";
import { requestAiCoach } from "../../../shared/aiCoach.js";
import { getSportHubDb } from "../../../shared/db.js";
import { loadVault } from "../../../shared/vault.js";

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {Array<{ destroy: () => void }>} */
let activeCharts = [];

/**
 * Résout les paramètres deep-link MacroDroid (`?mode=debrief` ou `?source=garmin`).
 * @param {string} [search=""]
 */
export function parseDebriefDeepLink(search = "") {
  const clean = String(search || "").replace(/^\?/, "");
  const params = new URLSearchParams(clean);
  const mode = (params.get("mode") || "").trim().toLowerCase();
  const source = (params.get("source") || "").trim().toLowerCase();
  const isDebrief = mode === "debrief" || source === "garmin";
  return {
    isDebrief,
    source: source || (mode === "debrief" ? "debrief" : ""),
    mode: isDebrief ? "debrief" : "telemetry",
  };
}

function extractThresholdNumber(thresholds, keys) {
  if (!thresholds || typeof thresholds !== "object") return null;
  for (const key of keys) {
    const entry = thresholds[key];
    const raw = entry && typeof entry === "object" ? entry.value : entry;
    const num = Number(raw);
    if (raw != null && raw !== "" && Number.isFinite(num) && num > 0) {
      return Math.round(num);
    }
  }
  return null;
}

async function fetchSportCoreJson(path, storageImpl = null) {
  const vault = loadVault(storageImpl);
  const baseUrl = resolveSportCoreUrl(vault.sportCoreUrl);
  const token = String(vault.sportCoreToken || "").trim();
  if (!token || typeof globalThis.fetch !== "function") return null;
  const resp = await globalThis.fetch(`${baseUrl}${path}`, {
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
  const deepLink = parseDebriefDeepLink(ctx.queryString || "");
  const bundle = typeof ctx.getBundle === "function" ? ctx.getBundle() : null;
  const isLivePc = (ctx.getDataMode?.() || DATA_MODES.OFFLINE_CACHE) === DATA_MODES.LIVE_PC;

  let activeSubTab = deepLink.isDebrief ? "debrief" : "telemetry";
  const bodyHost = h("div", { __doc: doc, className: "native-view-stack" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });

  function destroyCharts() {
    for (const c of activeCharts) {
      try {
        c.destroy();
      } catch {
        // ignore
      }
    }
    activeCharts = [];
  }

  function renderSubTabs() {
    const tabs = [
      ["telemetry", "📈 Télémétrie 1 Hz & Seuils"],
      ["debrief", deepLink.source === "garmin" ? "🎙 Debrief Post-Séance (Garmin)" : "🎙 Debrief Rapide"],
      ["pedallab", "⚙ Biomécanique / PedalLab"],
    ];
    return h(
      "div",
      { __doc: doc, className: "native-actions" },
      ...tabs.map(([id, label]) =>
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: activeSubTab === id ? "btn btn-primary btn-sm" : "btn btn-sm",
            onClick: () => {
              activeSubTab = id;
              renderCurrentTab().catch(() => {});
            },
          },
          label
        )
      )
    );
  }

  async function renderTelemetryTab() {
    destroyCharts();
    clearEl(bodyHost);

    const thresholds = bundle?.context_metrics?.thresholds || {};
    const eftp = extractThresholdNumber(thresholds, ["eftp_watts", "eftp_w", "ftp_watts", "ftp_w"]);
    const sv1 = extractThresholdNumber(thresholds, ["sv1_watts", "sv1_w"]);
    const sv2 = extractThresholdNumber(thresholds, ["sv2_watts", "sv2_w"]);

    const kpiRow = h(
      "div",
      { __doc: doc, className: "native-kpi-row" },
      ...[
        ["eFTP", eftp != null ? `${eftp} W` : "—"],
        ["SV1", sv1 != null ? `${sv1} W` : "—"],
        ["SV2", sv2 != null ? `${sv2} W` : "—"],
        ["Mode Données", isLivePc ? "🟢 LIVE_PC (DuckDB)" : "🟡 Snapshot / Intervals"],
      ].map(([label, val]) =>
        h(
          "div",
          { __doc: doc, className: "native-kpi-card" },
          h("span", { __doc: doc, className: "native-kpi-label" }, label),
          h("strong", { __doc: doc, className: "native-kpi-value" }, val)
        )
      )
    );

    const chartHost = h("div", { __doc: doc });
    const listEl = h("ul", { __doc: doc, className: "native-history-list" });
    const card = h(
      "article",
      { __doc: doc, className: "section-card" },
      h("h3", { __doc: doc, className: "section-title" }, "Activités & Courbes 1 Hz (LTTB)"),
      kpiRow,
      chartHost,
      listEl
    );
    bodyHost.appendChild(card);

    let activities = [];
    if (isLivePc) {
      try {
        const res = await fetchSportCoreJson("/api/v1/activities?limit=15", storage);
        activities = Array.isArray(res?.items)
          ? res.items
          : Array.isArray(res?.activities)
            ? res.activities
            : Array.isArray(res)
              ? res
              : [];
      } catch {
        activities = [];
      }
    } else if (Array.isArray(bundle?.recent_activities)) {
      activities = bundle.recent_activities;
    }

    const loadStreamsFor = async (actId) => {
      if (!isLivePc || !actId) return;
      try {
        const s = await fetchSportCoreJson(`/api/v1/activities/${encodeURIComponent(actId)}/streams`, storage);
        const src = s?.series && typeof s.series === "object" ? s.series : s || {};
        const series = [];
        if (Array.isArray(src.watts)) series.push({ label: "Puissance", unit: "W", color: "#E56B4E", data: src.watts });
        const hrSeries = Array.isArray(src.hr) ? src.hr : Array.isArray(src.heartrate) ? src.heartrate : null;
        if (hrSeries) series.push({ label: "FC", unit: "bpm", color: "#5FA8EE", data: hrSeries });
        if (Array.isArray(src.dev_ve)) series.push({ label: "VE TymeWear", unit: "L/min", color: "#34D399", data: src.dev_ve });
        if (Array.isArray(src.dev_core_temp)) series.push({ label: "CORE Temp", unit: "°C", color: "#F59E0B", data: src.dev_core_temp });
        if (series.length > 0) {
          destroyCharts();
          const bands =
            sv1 != null && sv2 != null
              ? [{ yMin: sv1, yMax: sv2, color: "rgba(95, 168, 238, 0.12)", label: `Zone SV1–SV2 (${sv1}–${sv2} W)` }]
              : [];
          activeCharts.push(
            mountLineChart(chartHost, {
              doc,
              series,
              bands,
              formatX: (sec) => `${Math.floor(sec / 60)}m`,
            })
          );
          feedbackEl.dataset.tone = "ok";
          feedbackEl.textContent = `Streams 1 Hz chargés (activité ${actId}, décimation LTTB <= 600 pts).`;
        } else {
          feedbackEl.dataset.tone = "warn";
          feedbackEl.textContent = `Aucun stream Parquet 1 Hz disponible pour l'activité ${actId}.`;
        }
      } catch {
        feedbackEl.dataset.tone = "error";
        feedbackEl.textContent = "Impossible de charger les streams Parquet 1 Hz.";
      }
    };

    if (activities.length === 0) {
      listEl.appendChild(
        h(
          "li",
          { __doc: doc, className: "native-empty" },
          "Aucune activité locale chargée. Clique sur « Synchroniser Intervals.icu » ou connecte SportCore PC."
        )
      );
      card.appendChild(
        h(
          "div",
          { __doc: doc, className: "native-actions" },
          h(
            "button",
            {
              __doc: doc,
              type: "button",
              className: "btn btn-sm",
              onClick: async () => {
                try {
                  const newest = new Date().toISOString().slice(0, 10);
                  const oldest = new Date(Date.now() - 14 * 86400_000).toISOString().slice(0, 10);
                  const rows = await fetchActivities({ oldest, newest, storageImpl: storage });
                  feedbackEl.dataset.tone = "ok";
                  feedbackEl.textContent = `${Array.isArray(rows) ? rows.length : 0} activités récupérées depuis Intervals.icu.`;
                } catch (err) {
                  feedbackEl.dataset.tone = "error";
                  feedbackEl.textContent = String(err?.message || err);
                }
              },
            },
            "↻ Synchroniser Intervals.icu"
          )
        )
      );
      return;
    }

    for (const act of activities.slice(0, 10)) {
      const id = act.activity_id || act.id || "";
      const title = act.name || act.type || "Activité";
      const dateStr = String(act.start_date_local || act.date || "").slice(0, 10);
      listEl.appendChild(
        h(
          "li",
          { __doc: doc, className: "native-history-item" },
          h("span", { __doc: doc }, `${dateStr} — ${title}`),
          h(
            "button",
            {
              __doc: doc,
              type: "button",
              className: "btn btn-sm",
              disabled: !isLivePc,
              onClick: () => loadStreamsFor(id),
            },
            isLivePc ? "Streams 1 Hz" : "PC requis"
          )
        )
      );
    }
  }

  async function renderDebriefTab() {
    destroyCharts();
    clearEl(bodyHost);

    const inputRpe = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "1", max: "10", value: "6" }));
    const inputGi = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "0", max: "5", value: "0" }));
    const inputNotes = /** @type {HTMLTextAreaElement} */ (
      h("textarea", {
        __doc: doc,
        rows: "4",
        placeholder: "Sensations jambes, respiration SV1/SV2, nutrition/hydratation, douleur tendon...",
      })
    );
    const aiOut = h("p", { __doc: doc, className: "native-meta-line" }, "");

    const saveDebrief = async () => {
      const rpe = Math.min(10, Math.max(1, Math.round(Number(inputRpe.value) || 6)));
      const giScore = Math.min(5, Math.max(0, Math.round(Number(inputGi.value) || 0)));
      const notes = String(inputNotes.value || "").trim();
      const rec = {
        id: `debrief_${Date.now()}`,
        source: deepLink.source || "manual",
        rpe,
        gi_score: giScore,
        notes,
        created_at: new Date().toISOString(),
      };
      try {
        await getSportHubDb().putRecord("debrief_media_queue", rec);
      } catch {
        // ignore
      }
      if (ctx.dataClient && typeof ctx.dataClient.enqueueUnifiedEvent === "function") {
        try {
          await ctx.dataClient.enqueueUnifiedEvent({
            source_module: "physio-telemetry",
            event_type: "session_debrief",
            payload: rec,
          });
        } catch {
          // ignore
        }
      }
      feedbackEl.dataset.tone = "ok";
      feedbackEl.textContent = "Debrief sauvegardé dans debrief_media_queue + outbox SportCore.";
    };

    const runAiDebrief = async () => {
      const notes = String(inputNotes.value || "").trim();
      if (!notes) {
        feedbackEl.dataset.tone = "error";
        feedbackEl.textContent = "Saisis quelques notes avant d'analyser avec Coach IA.";
        return;
      }
      try {
        const res = await requestAiCoach({
          prompt: `Résume ce debrief post-séance (RPE ${inputRpe.value}/10, GI ${inputGi.value}/5) en 3 points d'action concrets : ${notes}`,
          responseMimeType: "text/plain",
          contextMetrics: bundle?.context_metrics || null,
          storageImpl: storage,
        });
        aiOut.textContent = String(res.text || "");
        feedbackEl.dataset.tone = "ok";
        feedbackEl.textContent = `Analyse Coach IA reçue (${res.model}).`;
      } catch (err) {
        feedbackEl.dataset.tone = "error";
        feedbackEl.textContent = String(err?.message || err);
      }
    };

    bodyHost.appendChild(
      h(
        "article",
        { __doc: doc, className: "section-card" },
        h(
          "h3",
          { __doc: doc, className: "section-title" },
          deepLink.source === "garmin"
            ? "🎙 Debrief Post-Séance Garmin (MacroDroid)"
            : "🎙 Debrief Rapide Post-Séance"
        ),
        h(
          "div",
          { __doc: doc, className: "native-field-grid" },
          h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "RPE séance (1-10)"), inputRpe),
          h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Inconfort GI (0-5)"), inputGi)
        ),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Notes debrief (dictée ou texte)"), inputNotes),
        h(
          "div",
          { __doc: doc, className: "native-actions" },
          h("button", { __doc: doc, type: "button", className: "btn btn-primary", onClick: saveDebrief }, "💾 Enregistrer Debrief"),
          h("button", { __doc: doc, type: "button", className: "btn", onClick: runAiDebrief }, "✨ Synthèse Coach IA")
        ),
        aiOut
      )
    );
  }

  async function renderPedalLabTab() {
    destroyCharts();
    clearEl(bodyHost);

    if (!isLivePc) {
      bodyHost.appendChild(
        h(
          "article",
          { __doc: doc, className: "section-card" },
          h("h3", { __doc: doc, className: "section-title" }, "⚙ Biomécanique / PedalLab"),
          h(
            "p",
            { __doc: doc, className: "native-meta-line" },
            "Les analyses biomécaniques PedalLab (équilibre G/D, TE/PS, couples 1 Hz) nécessitent le mode LIVE_PC connecté à SportCore (127.0.0.1:8091 ou Tailscale)."
          )
        )
      );
      return;
    }

    const listEl = h("ul", { __doc: doc, className: "native-history-list" });
    bodyHost.appendChild(
      h(
        "article",
        { __doc: doc, className: "section-card" },
        h("h3", { __doc: doc, className: "section-title" }, "⚙ Biomécanique / PedalLab (LIVE_PC)"),
        listEl
      )
    );

    try {
      const data = await fetchSportCoreJson("/api/v1/pedaling/analysis", storage);
      const rides = Array.isArray(data?.rides) ? data.rides : Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
      if (rides.length === 0) {
        listEl.appendChild(h("li", { __doc: doc, className: "native-empty" }, "Aucune sortie PedalLab disponible."));
        return;
      }
      for (const r of rides.slice(0, 12)) {
        const bal = r.lr_balance_pct != null ? `G/D ${Number(r.lr_balance_pct).toFixed(1)}%` : "G/D —";
        listEl.appendChild(
          h(
            "li",
            { __doc: doc, className: "native-history-item" },
            h("span", { __doc: doc }, `${String(r.date || r.ride_date || "").slice(0, 10)} — ${r.name || r.ride_id || "Ride"}`),
            h("strong", { __doc: doc, className: "tabular-nums" }, bal)
          )
        );
      }
    } catch {
      listEl.appendChild(h("li", { __doc: doc, className: "native-empty" }, "Endpoint /api/v1/pedaling/analysis indisponible."));
    }
  }

  async function renderCurrentTab() {
    clearEl(container);
    container.appendChild(
      h(
        "div",
        { __doc: doc, className: "native-view-stack" },
        h(
          "article",
          { __doc: doc, className: "section-card" },
          h("h2", { __doc: doc, className: "section-title" }, "📈 PhysioPulse Telemetry — 1 Hz, Debrief & PedalLab"),
          renderSubTabs(),
          feedbackEl
        ),
        bodyHost
      )
    );
    if (activeSubTab === "debrief") await renderDebriefTab();
    else if (activeSubTab === "pedallab") await renderPedalLabTab();
    else await renderTelemetryTab();
  }

  await renderCurrentTab();
}

export function unmount() {
  for (const c of activeCharts) {
    try {
      c.destroy();
    } catch {
      // ignore
    }
  }
  activeCharts = [];
  if (activeContainer) {
    clearEl(activeContainer);
    activeContainer = null;
  }
}
