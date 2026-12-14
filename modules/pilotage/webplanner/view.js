/**
 * Vue SPA native WebPlanner (`modules/pilotage/webplanner/view.js`, Lots 4 & 5).
 * - Réutilise `plannerEngine.js`, `plannerVault.js` (100 % routes SPA internes, 0 URL GitHub Pages).
 * - Synchronise les programmes et séances planifiées avec `/api/v1/programs` sur PC (`LIVE_PC`)
 *   et le cache `sport_hub_db_v2` (`programs_and_sessions`) sur Pixel.
 * - Tableau de bord Planifié vs Réalisé (`gold_plan_vs_actual` via `/api/v1/programs/adherence`).
 * - Bouton « ✨ Adapter / Générer via Coach IA » avec ContextPack compact (< 12 Ko) et
 *   validation stricte JSON `{ rationale_metrics, modifications, session_payload }`.
 */

import { clearEl, h } from "../../../shared/dom.js";
import { getSportHubDb } from "../../../shared/db.js";
import { DATA_MODES, resolveSportCoreUrl } from "../../../shared/dataClient.js";
import { requestAiCoach, validateAgainstResponseSchema } from "../../../shared/aiCoach.js";
import { getActiveInterferenceLocks, readEcosystemLedger } from "../../../shared/ecosystemLedger.js";
import { loadVault } from "../../../shared/vault.js";
import { DEFAULT_SISTER_APP_URLS } from "./plannerVault.js";
import { computeHorizonTrajectory, getMaxSafeRampRate } from "./plannerEngine.js";

/** @type {HTMLElement | null} */
let activeContainer = null;

const PROGRAM_RECORD_ID = "webplanner_active_program_v1";

/**
 * Schéma JSON strict imposé au Coach IA pour toute proposition d'adaptation de séance.
 */
export const COACH_ADAPTATION_SCHEMA = Object.freeze({
  type: "OBJECT",
  required: ["rationale_metrics", "modifications", "session_payload"],
  properties: {
    rationale_metrics: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        required: ["metric", "impact"],
        properties: {
          metric: { type: "STRING" },
          value: { type: "STRING" },
          impact: { type: "STRING" },
        },
      },
    },
    modifications: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    session_payload: {
      type: "OBJECT",
      required: ["title", "domain", "target_duration_s", "target_tss"],
      properties: {
        title: { type: "STRING" },
        domain: { type: "STRING" },
        target_duration_s: { type: "NUMBER" },
        target_tss: { type: "NUMBER" },
      },
    },
  },
});

function extractNumOrNull(raw) {
  const n = Number(raw);
  return raw != null && raw !== "" && Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function resolveThresholdsFromBundle(bundle) {
  const th = bundle?.context_metrics?.thresholds || {};
  const wPrimeRaw = th?.w_prime_kj?.value ?? (th?.w_prime_j?.value != null ? Number(th.w_prime_j.value) / 1000 : null);
  return {
    eftp: extractNumOrNull(th?.eftp_watts?.value ?? th?.ftp_watts?.value ?? th?.eftp_w ?? th?.ftp_w),
    sv1: extractNumOrNull(th?.sv1_watts?.value ?? th?.sv1_w),
    sv2: extractNumOrNull(th?.sv2_watts?.value ?? th?.sv2_w),
    cp: extractNumOrNull(th?.cp_watts?.value ?? th?.cp_w),
    wPrimeKj: wPrimeRaw != null && Number.isFinite(Number(wPrimeRaw)) ? Math.round(Number(wPrimeRaw) * 10) / 10 : null,
  };
}

/**
 * Construit un ContextPack compact (< 12 Ko) issu du bootstrap pour le Coach IA traçable.
 */
export function buildCompactCoachContextPack(bundle, ledger) {
  const pack = {
    as_of: bundle?.meta?.as_of ?? new Date().toISOString().slice(0, 10),
    thresholds: bundle?.context_metrics?.thresholds ?? null,
    cockpit_axes: bundle?.cockpit_today?.axes ?? ledger?.readinessFlags ?? null,
    today_adaptation: bundle?.today_adaptation ?? null,
    adherence_summary: bundle?.adherence_summary ?? null,
    active_program_name: bundle?.active_program?.name ?? null,
  };
  const serialized = JSON.stringify(pack);
  return serialized.length <= 12 * 1024 ? pack : { as_of: pack.as_of, cockpit_axes: pack.cockpit_axes };
}

async function sportCoreApi(path, { method = "GET", body = undefined, storageImpl = null } = {}) {
  const vault = loadVault(storageImpl);
  const baseUrl = resolveSportCoreUrl(vault.sportCoreUrl);
  const token = String(vault.sportCoreToken || "").trim();
  if (!token || typeof globalThis.fetch !== "function") return null;
  const headers = { Accept: "application/json", "X-SportCore-Token": token };
  const init = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const resp = await globalThis.fetch(`${baseUrl}${path}`, init);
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

  const thresholds = resolveThresholdsFromBundle(bundle);
  const ledger = readEcosystemLedger(storage);
  const locks = getActiveInterferenceLocks(Date.now(), storage);
  const db = getSportHubDb();

  let savedProgram =
    bundle?.active_program ||
    (await db.getRecord("programs_and_sessions", PROGRAM_RECORD_ID).catch(() => null)) || {
      id: PROGRAM_RECORD_ID,
      program_id: "prog_active_v1",
      name: "Mésocycle Endurance & Seuils",
      objective_code: "PPR_2027",
      weeklyTssTarget: 550,
      sessions: [
        { session_id: "s1", planned_date: new Date().toISOString().slice(0, 10), domain: "strength", title: "kBox Force Excentrique", target_duration_s: 2700, target_tss: 40, moduleId: "webstrength" },
        { session_id: "s2", planned_date: new Date().toISOString().slice(0, 10), domain: "cycling", title: "Endurance SV1 (2h)", target_duration_s: 7200, target_tss: 110, moduleId: "physio-telemetry" },
        { session_id: "s3", planned_date: new Date().toISOString().slice(0, 10), domain: "cycling", title: "Seuil SV2 3×12 min", target_duration_s: 5400, target_tss: 105, moduleId: "physio-telemetry" },
        { session_id: "s4", planned_date: new Date().toISOString().slice(0, 10), domain: "breath", title: "RMT / K5 + Reset T6-T7", target_duration_s: 1500, target_tss: 15, moduleId: "webbreath" },
      ],
    };

  let adherenceData = {
    summary: bundle?.adherence_summary || { total: 0, done: 0, partial: 0, missed: 0, planned: 0, adherence_rate_pct: null },
    sessions: [],
  };
  if (isLivePc) {
    const liveAdh = await sportCoreApi("/api/v1/programs/adherence?days=28", { storageImpl: storage }).catch(() => null);
    if (liveAdh && liveAdh.summary) adherenceData = liveAdh;
  }

  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const aiResultBox = h("div", { __doc: doc, className: "native-view-stack" });
  const inputName = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "text", value: String(savedProgram.name || "") }));
  const inputTss = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "number", min: "100", max: "1500", value: String(savedProgram.weeklyTssTarget || 550) })
  );

  const safeRamp = getMaxSafeRampRate(65);
  let horizonHint = "";
  try {
    const traj = computeHorizonTrajectory({ currentCtl: 65, targetCtl: 85, weeks: 12 });
    horizonHint = traj && Number.isFinite(traj.requiredWeeklyRamp)
      ? `Rampe requise : ${traj.requiredWeeklyRamp.toFixed(1)} CTL/sem (plafond sûr : ${safeRamp.toFixed(1)})`
      : `Plafond rampe sûr : ${safeRamp.toFixed(1)} CTL/sem`;
  } catch {
    horizonHint = `Plafond rampe sûr : ${safeRamp.toFixed(1)} CTL/sem`;
  }

  const sessionsList = h("ul", { __doc: doc, className: "native-history-list" });
  function renderSessions() {
    clearEl(sessionsList);
    for (const s of savedProgram.sessions || []) {
      const mins = Math.round(Number(s.target_duration_s ?? (s.targetMin ?? 60) * 60) / 60);
      const tss = s.target_tss ?? s.targetTss ?? 0;
      const modId =
        s.moduleId ||
        (s.domain === "strength" ? "webstrength" : s.domain === "breath" ? "webbreath" : s.domain === "recovery" ? "webrecovery" : "physio-telemetry");
      sessionsList.appendChild(
        h(
          "li",
          { __doc: doc, className: "native-history-item" },
          h("span", { __doc: doc }, `${s.planned_date || s.day || ""} — ${s.title} (${mins} min · ${tss} TSS)`),
          h("button", { __doc: doc, type: "button", className: "btn btn-sm", onClick: () => ctx.openModuleById?.(modId) }, "Ouvrir")
        )
      );
    }
  }

  async function runCoachAiAdaptation() {
    clearEl(aiResultBox);
    feedbackEl.textContent = "Interrogation du Coach IA traçable (ContextPack < 12 Ko)…";
    try {
      const contextPack = buildCompactCoachContextPack(bundle, ledger);
      const res = await requestAiCoach({
        prompt:
          "Propose une adaptation traçable de la prochaine séance du programme en respectant les axes SNA/SNC/Tendon et les seuils SV1/SV2.",
        contextMetrics: contextPack,
        responseMimeType: "application/json",
        responseSchema: COACH_ADAPTATION_SCHEMA,
        storageImpl: storage,
      });
      validateAgainstResponseSchema(res.data, COACH_ADAPTATION_SCHEMA);
      const proposal = /** @type {any} */ (res.data);

      aiResultBox.appendChild(
        h(
          "div",
          { __doc: doc, className: "seance-card is-active" },
          h("strong", { __doc: doc }, `✨ Proposition Coach IA (${res.model}) : ${proposal.session_payload.title}`),
          h(
            "div",
            { __doc: doc, className: "interference-bar" },
            ...proposal.rationale_metrics.map((m) =>
              h("span", { __doc: doc, className: "seance-badge" }, `${m.metric}${m.value ? ` : ${m.value}` : ""} (${m.impact})`)
            )
          ),
          h(
            "ul",
            { __doc: doc, className: "native-history-list" },
            ...proposal.modifications.map((mod) => h("li", { __doc: doc, className: "native-history-item" }, mod))
          ),
          h(
            "button",
            {
              __doc: doc,
              type: "button",
              className: "btn btn-primary btn-sm",
              onClick: async () => {
                savedProgram.sessions = [
                  {
                    session_id: `ai_${Date.now()}`,
                    planned_date: new Date().toISOString().slice(0, 10),
                    ...proposal.session_payload,
                  },
                  ...(savedProgram.sessions || []),
                ];
                await db.putRecord("programs_and_sessions", { ...savedProgram, id: PROGRAM_RECORD_ID });
                renderSessions();
                feedbackEl.dataset.tone = "ok";
                feedbackEl.textContent = "Séance adaptée par le Coach IA appliquée au programme.";
              },
            },
            "✓ Appliquer cette séance"
          )
        )
      );
      feedbackEl.dataset.tone = "ok";
      feedbackEl.textContent = "Proposition Coach IA validée (JSON structuré conforme).";
    } catch (err) {
      feedbackEl.dataset.tone = "error";
      feedbackEl.textContent = String(err?.message || err);
    }
  }

  const form = h(
    "form",
    {
      __doc: doc,
      className: "native-form",
      onSubmit: async (ev) => {
        ev.preventDefault();
        const programId = savedProgram.program_id || "prog_active_v1";
        savedProgram = {
          ...savedProgram,
          id: PROGRAM_RECORD_ID,
          program_id: programId,
          name: inputName.value.trim() || "Mésocycle actif",
          weeklyTssTarget: Math.max(100, Number(inputTss.value) || 550),
          updatedAt: new Date().toISOString(),
        };
        await db.putRecord("programs_and_sessions", savedProgram);
        if (isLivePc) {
          const todayIso = new Date().toISOString().slice(0, 10);
          const endIso = new Date(Date.now() + 28 * 86400_000).toISOString().slice(0, 10);
          await sportCoreApi(`/api/v1/programs/${encodeURIComponent(programId)}`, {
            method: "PUT",
            storageImpl: storage,
            body: {
              name: savedProgram.name,
              objective_code: savedProgram.objective_code || "PPR_2027",
              model_type: "polarized",
              start_date: todayIso,
              end_date: endIso,
              status: "ACTIVE",
              notes: "",
            },
          });
        }
        feedbackEl.dataset.tone = "ok";
        feedbackEl.textContent = isLivePc
          ? "Programme sauvegardé (IndexedDB + DuckDB /api/v1/programs)."
          : "Programme sauvegardé dans sport_hub_db_v2 (programs_and_sessions).";
      },
    },
    h(
      "div",
      { __doc: doc, className: "native-field-grid" },
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Nom du mésocycle"), inputName),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Cible TSS / semaine"), inputTss)
    ),
    h(
      "div",
      { __doc: doc, className: "native-actions" },
      h("button", { __doc: doc, type: "submit", className: "btn btn-primary" }, "💾 Enregistrer le programme"),
      h("button", { __doc: doc, type: "button", className: "btn", onClick: runCoachAiAdaptation }, "✨ Adapter / Générer via Coach IA")
    )
  );

  const adh = adherenceData.summary || {};
  const adherenceCard = h(
    "article",
    { __doc: doc, className: "section-card" },
    h("h3", { __doc: doc, className: "section-title" }, "📊 Planifié vs Réalisé (28 jours — gold_plan_vs_actual)"),
    h(
      "div",
      { __doc: doc, className: "native-kpi-row" },
      ...[
        ["Adhérence", adh.adherence_rate_pct != null ? `${adh.adherence_rate_pct} %` : "—"],
        ["Réalisées (DONE)", String(adh.done ?? 0)],
        ["Partielles", String(adh.partial ?? 0)],
        ["Manquées", String(adh.missed ?? 0)],
      ].map(([l, v]) =>
        h(
          "div",
          { __doc: doc, className: "native-kpi-card" },
          h("span", { __doc: doc, className: "native-kpi-label" }, l),
          h("strong", { __doc: doc, className: "native-kpi-value" }, v)
        )
      )
    )
  );

  const inputSessDate = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "date", value: new Date().toISOString().slice(0, 10) })
  );
  const inputSessDomain = /** @type {HTMLSelectElement} */ (
    h(
      "select",
      { __doc: doc },
      ...["cycling", "run", "strength", "breath", "recovery", "mental"].map((d) =>
        h("option", { __doc: doc, value: d }, d)
      )
    )
  );
  const inputSessTitle = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "text", placeholder: "Titre (ex: Endurance SV1 90 min)" })
  );
  const inputSessMin = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "number", min: "5", max: "480", value: "60" })
  );
  const inputSessTss = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "number", min: "0", max: "500", value: "65" })
  );
  const inputSessCarbs = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "number", min: "0", max: "140", value: "60" })
  );

  async function syncSessionsToBackend(programId) {
    await db.putRecord("programs_and_sessions", { ...savedProgram, id: PROGRAM_RECORD_ID });
    if (!isLivePc) return;
    const normalized = (savedProgram.sessions || []).map((s, idx) => ({
      session_id: String(s.session_id || `sess_${idx + 1}`).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64),
      planned_date: /^\d{4}-\d{2}-\d{2}$/.test(String(s.planned_date || ""))
        ? String(s.planned_date)
        : new Date().toISOString().slice(0, 10),
      slot: s.slot || "AM",
      domain: ["cycling", "run", "strength", "breath", "recovery", "mental"].includes(s.domain)
        ? s.domain
        : "cycling",
      title: String(s.title || "Séance planifiée").slice(0, 180),
      target_duration_s: Math.max(60, Math.round(Number(s.target_duration_s ?? 3600))),
      target_tss: Math.max(0, Number(s.target_tss ?? 0)),
      fueling_plan_json: JSON.stringify({ carbs_gh: Number(s.carbs_gh ?? 0) }),
    }));
    await sportCoreApi(`/api/v1/programs/${encodeURIComponent(programId)}/sessions`, {
      method: "PUT",
      storageImpl: storage,
      body: { sessions: normalized },
    });
  }

  const addSessionForm = h(
    "form",
    {
      __doc: doc,
      className: "native-form",
      onSubmit: async (ev) => {
        ev.preventDefault();
        const title = inputSessTitle.value.trim();
        if (!title) {
          feedbackEl.dataset.tone = "error";
          feedbackEl.textContent = "Saisis un titre pour la séance planifiée.";
          return;
        }
        const newSess = {
          session_id: `sess_${Date.now().toString(36)}`,
          planned_date: inputSessDate.value || new Date().toISOString().slice(0, 10),
          slot: "AM",
          domain: inputSessDomain.value || "cycling",
          title,
          target_duration_s: Math.max(60, Math.round((Number(inputSessMin.value) || 60) * 60)),
          target_tss: Math.max(0, Number(inputSessTss.value) || 0),
          carbs_gh: Math.max(0, Number(inputSessCarbs.value) || 0),
        };
        savedProgram.sessions = [newSess, ...(savedProgram.sessions || [])];
        await syncSessionsToBackend(savedProgram.program_id || "prog_active_v1");
        renderSessions();
        inputSessTitle.value = "";
        feedbackEl.dataset.tone = "ok";
        feedbackEl.textContent = isLivePc
          ? "Séance ajoutée et synchronisée vers DuckDB (/api/v1/programs/.../sessions)."
          : "Séance ajoutée au programme local (sport_hub_db_v2).";
      },
    },
    h(
      "div",
      { __doc: doc, className: "native-field-grid" },
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Date"), inputSessDate),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Domaine"), inputSessDomain),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Titre séance"), inputSessTitle),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Durée (min)"), inputSessMin),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "TSS cible"), inputSessTss),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Fueling (g/h)"), inputSessCarbs)
    ),
    h("button", { __doc: doc, type: "submit", className: "btn btn-sm" }, "+ Ajouter séance planifiée")
  );

  const quickLinks = h(
    "div",
    { __doc: doc, className: "native-actions" },
    ...Object.entries(DEFAULT_SISTER_APP_URLS).slice(0, 6).map(([key, route]) => {
      const modId = route.split("/")[1];
      return h(
        "button",
        { __doc: doc, type: "button", className: "btn btn-sm", onClick: () => ctx.openModuleById?.(modId) },
        `↗ ${key}`
      );
    })
  );

  const root = h(
    "div",
    { __doc: doc, className: "native-view-stack" },
    h(
      "article",
      { __doc: doc, className: "section-card" },
      h("h2", { __doc: doc, className: "section-title" }, "🗓 WebPlanner — Programmes, Mésocycles & Coach IA"),
      h(
        "div",
        { __doc: doc, className: "native-kpi-row" },
        ...[
          ["eFTP", thresholds.eftp != null ? `${thresholds.eftp} W` : "—"],
          ["SV1 / SV2", `${thresholds.sv1 != null ? `${thresholds.sv1} W` : "—"} / ${thresholds.sv2 != null ? `${thresholds.sv2} W` : "—"}`],
          ["CP / W'", `${thresholds.cp != null ? `${thresholds.cp} W` : "—"} · ${thresholds.wPrimeKj != null ? `${thresholds.wPrimeKj} kJ` : "—"}`],
          ["Readiness", `${ledger?.readinessFlags?.sna || "—"} / ${ledger?.readinessFlags?.snc || "—"} / ${ledger?.readinessFlags?.tendon || "—"}`],
        ].map(([l, v]) =>
          h(
            "div",
            { __doc: doc, className: "native-kpi-card" },
            h("span", { __doc: doc, className: "native-kpi-label" }, l),
            h("strong", { __doc: doc, className: "native-kpi-value" }, v)
          )
        )
      ),
      h("p", { __doc: doc, className: "native-meta-line" }, horizonHint),
      locks.length > 0
        ? h(
            "div",
            { __doc: doc, className: "interference-bar" },
            ...locks.map((l) =>
              h("span", { __doc: doc, className: "seance-badge is-warn" }, `⏳ ${l.rule} (${l.remainingHours}h)`)
            )
          )
        : null,
      form,
      feedbackEl,
      aiResultBox
    ),
    adherenceCard,
    h(
      "article",
      { __doc: doc, className: "section-card" },
      h("h3", { __doc: doc, className: "section-title" }, "Séances planifiées"),
      addSessionForm,
      sessionsList,
      h("p", { __doc: doc, className: "native-meta-line" }, "Raccourcis SPA internes (zéro redirection externe) :"),
      quickLinks
    )
  );

  clearEl(container);
  container.appendChild(root);
  renderSessions();
}

export function unmount() {
  if (activeContainer) {
    clearEl(activeContainer);
    activeContainer = null;
  }
}
