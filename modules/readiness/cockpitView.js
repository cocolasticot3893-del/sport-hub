/**
 * Cockpit Readiness & Parcours Matin guidé (« Check-in 2 min ») (`modules/readiness/cockpitView.js`, Lot 2).
 * - Affiche les 3 axes SNA / SNC / Tendon sur les z-scores 28j réels du snapshot Lakehouse
 *   avec repli automatique sur `ECOSYSTEM_ACTIVITY_LEDGER_V1`.
 * - Affiche les seuils certifiés (`eFTP`, `FTP`, `SV1`, `SV2`, `CP`) et les verrous d'interférence actifs.
 * - Permet un Check-in Matin complet en un seul geste atomique + ouverture 1-tap des 4 tests unitaires.
 * - Zéro `innerHTML` / `outerHTML`, zéro attribut `on*=`.
 */

import { clearEl, h } from "../../shared/dom.js";
import {
  getActiveInterferenceLocks,
  readEcosystemLedger,
} from "../../shared/ecosystemLedger.js";
import { computeLocalDailyAdaptation } from "../../shared/adaptationEngine.js";
import { HUB_EVENTS } from "../../shared/hubBridge.js";
import {
  computeHrvSnaFlag,
  readIntervalsChartHistory,
  readTestHistory,
  syncAllTestHistoriesFromIntervals,
} from "../../shared/testHistorySync.js";
import { mountTestHistoryWidget } from "../../shared/testHistoryWidget.js";
import {
  commitReadinessMeasurement,
  readLocalArray,
  todayLocalIso,
  writeLocalArray,
} from "./readinessSync.js";

const FLAG_META = Object.freeze({
  sna: { label: "SNA (Autonome)", fallbackHint: "HRV / FC repos / récupération vagale" },
  snc: { label: "SNC (Neuromusculaire)", fallbackHint: "Handgrip, PVT-B, CMJ" },
  tendon: { label: "Tendon (Cheville / Achille)", fallbackHint: "WBLT dorsiflexion & raideur" },
});

const FLAG_LABELS = Object.freeze({
  GREEN: "VERT — Feu vert",
  AMBER: "AMBRE — Vigilance",
  RED: "ROUGE — Freiner",
});

const CHECKIN_STEPS = Object.freeze([
  { id: "handgrip", moduleId: "handgrip", trendId: "handgrip", icon: "✊", title: "Handgrip", subtitle: "Force bilatérale G/D (SNC)" },
  { id: "wblt", moduleId: "wblt-ankle", trendId: "wblt", icon: "🦶", title: "WBLT Cheville", subtitle: "Dorsiflexion G/D & raideur Achille (Tendon)" },
  { id: "neuro", moduleId: "neuro-readiness", trendId: "neuro", icon: "🧠", title: "Neuro PVT-B", subtitle: "Temps de réaction médian (SNC)" },
  { id: "cmj", moduleId: "cmj", trendId: "cmj", icon: "🦘", title: "CMJ Lab", subtitle: "Hauteur de saut (SNC & Tendon)" },
]);

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {(() => void) | null} */
let unsubscribeBridge = null;
/** @type {{ update: () => void, destroy: () => void } | null} */
let activeTrendWidget = null;
let selectedTrendId = "cmj";
let activeCheckinStepIndex = 0;
let activeMountToken = 0;

function destroyTrendWidget() {
  if (activeTrendWidget) {
    try {
      activeTrendWidget.destroy();
    } catch {
      // Nettoyage best-effort
    }
    activeTrendWidget = null;
  }
}

function formatZ(z) {
  if (typeof z !== "number" || !Number.isFinite(z)) return null;
  return `z=${z >= 0 ? "+" : ""}${z.toFixed(2)}`;
}

function formatNum(val, decimals = 0) {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  return decimals > 0 ? val.toFixed(decimals) : String(Math.round(val));
}

function buildAxisHint(axis, lakeAxis, hrvEntries = []) {
  if (!lakeAxis) {
    if (axis === "sna" && Array.isArray(hrvEntries) && hrvEntries.length > 0) {
      const sna = computeHrvSnaFlag(hrvEntries);
      if (sna) {
        const parts = [];
        if (sna.latestHrv != null) parts.push(`HRV ${Math.round(sna.latestHrv)} ms${sna.hrvZ != null ? ` (${formatZ(sna.hrvZ)})` : ""}`);
        if (sna.latestRhr != null) parts.push(`FC repos ${Math.round(sna.latestRhr)} bpm`);
        if (sna.date) parts.push(sna.date);
        if (parts.length > 0) return `${parts.join(" · ")} · Intervals.icu`;
      }
    }
    return FLAG_META[axis].fallbackHint;
  }
  const parts = [];
  if (axis === "sna") {
    const hrv = formatNum(lakeAxis.hrv_latest, 0);
    const hz = formatZ(lakeAxis.hrv_z_28d);
    if (hrv && hz) parts.push(`HRV ${hrv} ms (${hz})`);
    else if (hrv) parts.push(`HRV ${hrv} ms`);
    else if (hz) parts.push(`HRV ${hz}`);

    const rhr = formatNum(lakeAxis.resting_hr_latest, 0);
    const rz = formatZ(lakeAxis.rhr_z_28d);
    if (rhr && rz) parts.push(`RHR ${rhr} bpm (${rz})`);
    else if (rhr) parts.push(`RHR ${rhr} bpm`);
    else if (rz) parts.push(`RHR ${rz}`);
  } else if (axis === "snc") {
    const hg = formatNum(lakeAxis.handgrip_mean_latest, 1);
    const hgz = formatZ(lakeAxis.handgrip_z_28d);
    if (hg && hgz) parts.push(`Handgrip ${hg} kg (${hgz})`);
    else if (hg) parts.push(`Handgrip ${hg} kg`);
    else if (hgz) parts.push(`Handgrip ${hgz}`);

    const pvt = formatNum(lakeAxis.pvt_median_latest, 0);
    const pvtz = formatZ(lakeAxis.pvt_z_28d);
    if (pvt && pvtz) parts.push(`PVT ${pvt} ms (${pvtz})`);
    else if (pvt) parts.push(`PVT ${pvt} ms`);
    else if (pvtz) parts.push(`PVT ${pvtz}`);
  } else if (axis === "tendon") {
    const asym = formatNum(lakeAxis.wblt_asym_latest, 1);
    const wz = formatZ(lakeAxis.wblt_asym_z_28d);
    if (asym && wz) parts.push(`WBLT asym ${asym} cm (${wz})`);
    else if (asym) parts.push(`WBLT asym ${asym} cm`);
    else if (wz) parts.push(`WBLT asym ${wz}`);
    if (lakeAxis.ankle_stiffness_latest != null) {
      parts.push(`Raideur ${lakeAxis.ankle_stiffness_latest}/5`);
    }
  }
  if (parts.length > 0 && lakeAxis.measured_date) {
    parts.push(lakeAxis.is_today ? "aujourd'hui" : String(lakeAxis.measured_date));
  }
  return parts.length > 0 ? parts.join(" · ") : FLAG_META[axis].fallbackHint;
}

function buildModeLabel(ctx, bundle) {
  const mode = typeof ctx.getDataMode === "function" ? ctx.getDataMode() : null;
  const asOf = bundle?.meta?.as_of || bundle?.cockpit_today?.as_of || null;
  if (mode === "LIVE_PC") {
    return asOf ? `🟢 Lakehouse PC · MAJ ${asOf}` : "🟢 Lakehouse PC";
  }
  if (mode === "DRIVE_SNAPSHOT") {
    return asOf ? `🟡 Snapshot Mobile · MAJ ${asOf}` : "🟡 Snapshot Mobile";
  }
  if (asOf) {
    return `Lakehouse · ${asOf}`;
  }
  return "Mode local";
}

function renderCockpitInto(container, ctx) {
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;
  const bundle = typeof ctx.getBundle === "function" ? ctx.getBundle() : null;
  const ledger = readEcosystemLedger(storage);
  const lakeAxes = bundle?.cockpit_today?.axes ?? null;

  // 1. Cartes SNA / SNC / Tendon (rafraîchissable en place sans recréer les onglets de tendances)
  const flagsGrid = h("div", { __doc: doc, className: "flags-grid" });

  function renderFlagsGrid() {
    clearEl(flagsGrid);
    const liveLedger = readEcosystemLedger(storage);
    const liveBundle = typeof ctx.getBundle === "function" ? ctx.getBundle() : bundle;
    const liveLakeAxes = liveBundle?.cockpit_today?.axes ?? null;
    const hrvIntervalsEntries = readIntervalsChartHistory("hrv", storage);
    const hrvSnaEval = computeHrvSnaFlag(hrvIntervalsEntries);

    for (const axis of ["sna", "snc", "tendon"]) {
      const lakeAxis = liveLakeAxes?.[axis] ?? null;
      const lakeFlag =
        lakeAxis && ["GREEN", "AMBER", "RED"].includes(lakeAxis.status) ? lakeAxis.status : null;
      const hrvFlag = axis === "sna" && hrvSnaEval ? hrvSnaEval.flag : null;
      const flagVal = liveLedger.readinessFlags[axis] || hrvFlag || lakeFlag;

      const badgeAttrs = { __doc: doc, className: "flag-badge" };
      if (flagVal) {
        badgeAttrs.dataset = { flag: flagVal };
      }
      flagsGrid.appendChild(
        h(
          "div",
          { __doc: doc, className: "flag-card" },
          h("span", { __doc: doc, className: "flag-label" }, FLAG_META[axis].label),
          h("span", badgeAttrs, flagVal ? FLAG_LABELS[flagVal] ?? flagVal : "Non mesuré"),
          h("span", { __doc: doc, className: "flag-hint tabular-nums" }, buildAxisHint(axis, lakeAxis, hrvIntervalsEntries))
        )
      );
    }
  }

  renderFlagsGrid();

  // 2. Barre des seuils certifiés (si bundle présent)
  const th = bundle?.context_metrics?.thresholds ?? null;
  const thresholdChips = [];
  if (th && typeof th === "object") {
    for (const [label, obj] of [
      ["eFTP", th.eftp_watts],
      ["FTP", th.ftp_watts],
      ["SV1", th.sv1_watts],
      ["SV2", th.sv2_watts],
      ["CP", th.cp_watts],
    ]) {
      if (obj && typeof obj.value === "number" && Number.isFinite(obj.value)) {
        thresholdChips.push(
          h(
            "span",
            { __doc: doc, className: "threshold-chip tabular-nums" },
            `${label} ${Math.round(obj.value)}${obj.unit ? ` ${obj.unit}` : ""}`
          )
        );
      }
    }
  }

  // 3. Verrous d'interférence actifs
  const locks = getActiveInterferenceLocks(Date.now(), storage);
  const lockItems = [];
  if (Array.isArray(locks)) {
    for (const lock of locks) {
      if (lock && lock.rule) {
        lockItems.push(
          h(
            "span",
            { __doc: doc, className: "interference-chip" },
            `⚠ Verrou ${lock.rule} (${lock.remainingHours}h restantes)`
          )
        );
      }
    }
  }

  const summaryCard = h(
    "article",
    { __doc: doc, className: "section-card" },
    h(
      "div",
      { __doc: doc, className: "section-head" },
      h("h2", { __doc: doc, className: "section-title" }, "Cockpit Readiness — SNA / SNC / Tendon"),
      h(
        "span",
        { __doc: doc, className: "section-meta tabular-nums" },
        buildModeLabel(ctx, bundle)
      )
    ),
    flagsGrid,
    thresholdChips.length > 0
      ? h(
          "div",
          { __doc: doc, className: "thresholds-bar", "aria-label": "Seuils et cibles certifiés" },
          h("span", { __doc: doc, className: "section-meta" }, "Seuils certifiés :"),
          ...thresholdChips
        )
      : null,
    lockItems.length > 0
      ? h("div", { __doc: doc, className: "interference-bar" }, ...lockItems)
      : null
  );

  // 4. Parcours Matin guidé : 1 étape = 1 seul test à la fois (Précédent / Passer / Suivant)
  const stepDraft = {
    hgL: "",
    hgR: "",
    wbltL: "",
    wbltR: "",
    stiff: "2",
    pvt: "",
    cmj: "",
  };
  /** @type {Record<string, "pending" | "done" | "skipped">} */
  const stepStatus = {
    handgrip: "pending",
    wblt: "pending",
    neuro: "pending",
    cmj: "pending",
  };

  const stepHeaderMeta = h("span", { __doc: doc, className: "section-meta tabular-nums" });
  const stepPillsBar = h("div", {
    __doc: doc,
    className: "checkin-stepper-bar",
    role: "tablist",
    "aria-label": "Étapes du parcours matin",
  });
  const stepBody = h("div", { __doc: doc, className: "checkin-step-body" });
  const checkinFeedback = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });

  const btnPrevStep = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-sm", dataset: { action: "prev" } }, "← Précédent")
  );
  const btnSkipStep = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm", dataset: { action: "skip" } }, "Passer ↷")
  );
  const btnOpenDedicated = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm", dataset: { action: "open-module" } }, "Ouvrir le test ↗")
  );
  const btnNextStep = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "submit", className: "btn btn-primary btn-sm", dataset: { action: "next" } }, "✓ Enregistrer & Suivant →")
  );

  let currentInputs = {};

  function syncDraftFromCurrentStep() {
    const step = CHECKIN_STEPS[activeCheckinStepIndex];
    if (!step) return;
    if (step.id === "handgrip") {
      if (currentInputs.hgL) stepDraft.hgL = currentInputs.hgL.value;
      if (currentInputs.hgR) stepDraft.hgR = currentInputs.hgR.value;
    } else if (step.id === "wblt") {
      if (currentInputs.wbltL) stepDraft.wbltL = currentInputs.wbltL.value;
      if (currentInputs.wbltR) stepDraft.wbltR = currentInputs.wbltR.value;
      if (currentInputs.stiff) stepDraft.stiff = currentInputs.stiff.value;
    } else if (step.id === "neuro") {
      if (currentInputs.pvt) stepDraft.pvt = currentInputs.pvt.value;
    } else if (step.id === "cmj") {
      if (currentInputs.cmj) stepDraft.cmj = currentInputs.cmj.value;
    }
  }

  function renderCheckinStep(syncTrend = false) {
    const idx = Math.max(0, Math.min(CHECKIN_STEPS.length - 1, activeCheckinStepIndex));
    activeCheckinStepIndex = idx;
    const step = CHECKIN_STEPS[idx];
    const isLast = idx === CHECKIN_STEPS.length - 1;

    stepHeaderMeta.textContent = `Étape ${idx + 1}/${CHECKIN_STEPS.length} · ${step.title}`;

    clearEl(stepPillsBar);
    CHECKIN_STEPS.forEach((s, i) => {
      const st = stepStatus[s.id] || "pending";
      const suffix = st === "done" ? " ✓" : st === "skipped" ? " ↷" : "";
      stepPillsBar.appendChild(
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: "checkin-step-pill",
            role: "tab",
            "aria-selected": String(i === idx),
            dataset: { active: String(i === idx), status: st, stepId: s.id },
            onClick: () => {
              syncDraftFromCurrentStep();
              activeCheckinStepIndex = i;
              renderCheckinStep(true);
            },
          },
          `${i + 1}. ${s.icon} ${s.title}${suffix}`
        )
      );
    });

    clearEl(stepBody);
    currentInputs = {};

    const stepHeading = h(
      "div",
      { __doc: doc, className: "checkin-step-head" },
      h("strong", { __doc: doc }, `${step.icon} ${step.title}`),
      h("span", { __doc: doc, className: "native-kpi-label" }, step.subtitle)
    );

    if (step.id === "handgrip") {
      const inHgL = /** @type {HTMLInputElement} */ (
        h("input", { __doc: doc, id: "ckHgL", type: "number", step: "0.1", min: "5", max: "120", placeholder: "ex: 52.4", value: stepDraft.hgL })
      );
      const inHgR = /** @type {HTMLInputElement} */ (
        h("input", { __doc: doc, id: "ckHgR", type: "number", step: "0.1", min: "5", max: "120", placeholder: "ex: 53.8", value: stepDraft.hgR })
      );
      currentInputs = { hgL: inHgL, hgR: inHgR };
      stepBody.appendChild(stepHeading);
      stepBody.appendChild(
        h(
          "div",
          { __doc: doc, className: "native-field-grid native-field-grid-2col", dataset: { activeTest: "handgrip" } },
          h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckHgL" }, "Main Gauche (kg)"), inHgL),
          h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckHgR" }, "Main Droite (kg)"), inHgR)
        )
      );
    } else if (step.id === "wblt") {
      const inWbltL = /** @type {HTMLInputElement} */ (
        h("input", { __doc: doc, id: "ckWbltL", type: "number", step: "0.1", min: "0", max: "25", placeholder: "ex: 11.5", value: stepDraft.wbltL })
      );
      const inWbltR = /** @type {HTMLInputElement} */ (
        h("input", { __doc: doc, id: "ckWbltR", type: "number", step: "0.1", min: "0", max: "25", placeholder: "ex: 11.8", value: stepDraft.wbltR })
      );
      const inStiff = /** @type {HTMLInputElement} */ (
        h("input", { __doc: doc, id: "ckStiff", type: "number", step: "1", min: "1", max: "5", value: stepDraft.stiff || "2" })
      );
      currentInputs = { wbltL: inWbltL, wbltR: inWbltR, stiff: inStiff };
      stepBody.appendChild(stepHeading);
      stepBody.appendChild(
        h(
          "div",
          { __doc: doc, className: "native-field-grid native-field-grid-2col", dataset: { activeTest: "wblt" } },
          h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckWbltL" }, "Cheville Gauche (cm)"), inWbltL),
          h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckWbltR" }, "Cheville Droite (cm)"), inWbltR),
          h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckStiff" }, "Raideur Achille (1–5)"), inStiff)
        )
      );
    } else if (step.id === "neuro") {
      const inPvt = /** @type {HTMLInputElement} */ (
        h("input", { __doc: doc, id: "ckPvt", type: "number", step: "1", min: "120", max: "600", placeholder: "ex: 242 ms", value: stepDraft.pvt })
      );
      currentInputs = { pvt: inPvt };
      stepBody.appendChild(stepHeading);
      stepBody.appendChild(
        h(
          "div",
          { __doc: doc, className: "native-field-grid", dataset: { activeTest: "neuro" } },
          h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckPvt" }, "PVT médian (ms)"), inPvt)
        )
      );
    } else if (step.id === "cmj") {
      const inCmj = /** @type {HTMLInputElement} */ (
        h("input", { __doc: doc, id: "ckCmj", type: "number", step: "0.1", min: "10", max: "90", placeholder: "ex: 38.4 cm", value: stepDraft.cmj })
      );
      currentInputs = { cmj: inCmj };
      stepBody.appendChild(stepHeading);
      stepBody.appendChild(
        h(
          "div",
          { __doc: doc, className: "native-field-grid", dataset: { activeTest: "cmj" } },
          h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckCmj" }, "Hauteur CMJ (cm)"), inCmj)
        )
      );
    }

    btnPrevStep.disabled = idx === 0;
    btnOpenDedicated.textContent = `Ouvrir ${step.title} ↗`;
    btnNextStep.textContent = isLast ? "✓ Enregistrer & Terminer" : "✓ Enregistrer & Suivant →";

    if (syncTrend && step.trendId) {
      mountSelectedTrend(step.trendId);
    }
  }

  btnPrevStep.addEventListener("click", () => {
    syncDraftFromCurrentStep();
    if (activeCheckinStepIndex > 0) {
      activeCheckinStepIndex -= 1;
      renderCheckinStep(true);
    }
  });

  btnSkipStep.addEventListener("click", () => {
    syncDraftFromCurrentStep();
    const step = CHECKIN_STEPS[activeCheckinStepIndex];
    if (step) {
      stepStatus[step.id] = "skipped";
      if (activeCheckinStepIndex < CHECKIN_STEPS.length - 1) {
        activeCheckinStepIndex += 1;
        checkinFeedback.dataset.tone = "warn";
        checkinFeedback.textContent = `${step.title} passé — étape suivante : ${CHECKIN_STEPS[activeCheckinStepIndex].title}.`;
        renderCheckinStep(true);
      } else {
        const doneCount = Object.values(stepStatus).filter((v) => v === "done").length;
        checkinFeedback.dataset.tone = doneCount > 0 ? "ok" : "warn";
        checkinFeedback.textContent = `Parcours Matin terminé (${doneCount}/${CHECKIN_STEPS.length} test(s) enregistré(s)).`;
        renderCheckinStep(false);
      }
    }
  });

  btnOpenDedicated.addEventListener("click", () => {
    const step = CHECKIN_STEPS[activeCheckinStepIndex];
    if (step?.moduleId) {
      ctx.openModuleById?.(step.moduleId);
    }
  });

  const checkinForm = h(
    "form",
    {
      __doc: doc,
      className: "native-form",
      onSubmit: async (ev) => {
        ev.preventDefault();
        syncDraftFromCurrentStep();
        const step = CHECKIN_STEPS[activeCheckinStepIndex];
        if (!step) return;
        const dateIso = todayLocalIso();
        const payload = {};
        const intervalsPatch = {};
        const ledgerFlags = {};
        let summaryText = "";

        if (step.id === "handgrip") {
          const hgL = Number(stepDraft.hgL);
          const hgR = Number(stepDraft.hgR);
          if (!(hgL > 0 && hgR > 0)) {
            checkinFeedback.dataset.tone = "error";
            checkinFeedback.textContent = "Renseigne Handgrip Gauche et Droit (kg) ou clique sur « Passer ».";
            return;
          }
          const mean = Math.round(((hgL + hgR) / 2) * 100) / 100;
          const asymPct = Math.round((Math.abs(hgL - hgR) / mean) * 1000) / 10;
          const flag = asymPct > 12 ? "AMBER" : "GREEN";
          payload.handgrip_left = hgL;
          payload.handgrip_right = hgR;
          payload.handgrip_mean = mean;
          intervalsPatch.HandgripGauche = hgL;
          intervalsPatch.HandgripDroit = hgR;
          ledgerFlags.snc = flag;
          const prev = readLocalArray("handgrip_hist_v1", storage);
          writeLocalArray(
            "handgrip_hist_v1",
            [{ date: dateIso, left: hgL, right: hgR, mean, asymPct, flag }, ...prev.filter((x) => x.date !== dateIso)],
            365,
            storage
          );
          summaryText = `Handgrip ${mean.toFixed(1)} kg`;
        } else if (step.id === "wblt") {
          const wL = Number(stepDraft.wbltL);
          const wR = Number(stepDraft.wbltR);
          const stiff = Math.min(5, Math.max(1, Math.round(Number(stepDraft.stiff) || 2)));
          if (!(wL > 0 && wR > 0)) {
            checkinFeedback.dataset.tone = "error";
            checkinFeedback.textContent = "Renseigne WBLT Gauche et Droit (cm) ou clique sur « Passer ».";
            return;
          }
          const asym = Math.round(Math.abs(wL - wR) * 100) / 100;
          const minCm = Math.min(wL, wR);
          const tFlag = stiff >= 4 || asym >= 2.0 || minCm < 8.0 ? "RED" : stiff >= 3 || asym >= 1.2 || minCm < 9.5 ? "AMBER" : "GREEN";
          payload.wblt_left = wL;
          payload.wblt_right = wR;
          payload.wblt_asym = asym;
          payload.ankle_stiffness = stiff;
          intervalsPatch.WBLTG = wL;
          intervalsPatch.WBLTD = wR;
          intervalsPatch.WBLTAsym = asym;
          intervalsPatch.RaideurCheville = stiff;
          ledgerFlags.tendon = tFlag;
          const prev = readLocalArray("wblt_logs", storage);
          writeLocalArray(
            "wblt_logs",
            [{ date: dateIso, left: wL, right: wR, asym, stiffness: stiff, flag: tFlag }, ...prev.filter((x) => x.date !== dateIso)],
            365,
            storage
          );
          summaryText = `WBLT Δ ${asym.toFixed(1)} cm`;
        } else if (step.id === "neuro") {
          const pvtVal = Number(stepDraft.pvt);
          if (!(pvtVal >= 120)) {
            checkinFeedback.dataset.tone = "error";
            checkinFeedback.textContent = "Renseigne un PVT médian valide (>= 120 ms) ou clique sur « Passer ».";
            return;
          }
          const pFlag = pvtVal >= 285 ? "RED" : pvtVal >= 260 ? "AMBER" : "GREEN";
          payload.pvt_median = pvtVal;
          intervalsPatch.PvtMedian = pvtVal;
          ledgerFlags.snc = pFlag;
          const prev = readLocalArray("neuro_history", storage);
          writeLocalArray(
            "neuro_history",
            [{ date: dateIso, protocol: "combo90", pvtMedian: Math.round(pvtVal), pvtLapses: 0, flag: pFlag, source: "local" }, ...prev.filter((x) => x.date !== dateIso)],
            365,
            storage
          );
          summaryText = `PVT ${Math.round(pvtVal)} ms`;
        } else if (step.id === "cmj") {
          const cmjVal = Number(stepDraft.cmj);
          if (!(cmjVal >= 10)) {
            checkinFeedback.dataset.tone = "error";
            checkinFeedback.textContent = "Renseigne une hauteur CMJ valide (>= 10 cm) ou clique sur « Passer ».";
            return;
          }
          payload.cmj_height_cm = cmjVal;
          intervalsPatch.CMJHeight = cmjVal;
          intervalsPatch.CmjHeightCm = cmjVal;
          ledgerFlags.snc = "GREEN";
          ledgerFlags.tendon = "GREEN";
          const prev = readTestHistory("cmj", storage);
          writeLocalArray(
            "cmj_telemetry_sessions_v2",
            [{ date: dateIso, jhMean: cmjVal, flag: "GREEN", trials: 1 }, ...prev.filter((x) => x.date !== dateIso)],
            365,
            storage
          );
          summaryText = `CMJ ${cmjVal.toFixed(1)} cm`;
        }

        const res = await commitReadinessMeasurement({
          sourceModule: step.moduleId,
          eventType: "wellness_checkin",
          dateIso,
          payload,
          ledgerFlags,
          intervalsPatch,
          dataClient: ctx.dataClient ?? null,
          bridge: ctx.bridge ?? null,
          storageImpl: storage,
          fetchImpl: ctx.fetchImpl,
          navigatorImpl: ctx.navigatorImpl,
        });

        stepStatus[step.id] = "done";
        if (res.intervals.ok) {
          refreshAllTrendsFromIntervals(activeMountToken, false).catch(() => {});
        }
        const isLast = activeCheckinStepIndex >= CHECKIN_STEPS.length - 1;
        checkinFeedback.dataset.tone = "ok";
        checkinFeedback.textContent = `${summaryText} enregistré · Outbox: ${res.outbox.flushed ? "synchronisé PC" : "en file"} · ${res.intervals.message}`;

        if (!isLast) {
          activeCheckinStepIndex += 1;
          renderCheckinStep(true);
        } else {
          renderCheckinStep(false);
          activeTrendWidget?.update();
        }
        ctx.onReadinessUpdated?.();
      },
    },
    stepPillsBar,
    stepBody,
    h(
      "div",
      { __doc: doc, className: "native-actions checkin-nav-actions" },
      btnPrevStep,
      btnSkipStep,
      btnOpenDedicated,
      btnNextStep
    ),
    checkinFeedback
  );

  const checkinCard = h(
    "article",
    { __doc: doc, className: "section-card", dataset: { mode: "single-test-stepper" } },
    h(
      "div",
      { __doc: doc, className: "section-head" },
      h("h2", { __doc: doc, className: "section-title" }, "⚡ Parcours Matin Guidé (1 test par étape)"),
      stepHeaderMeta
    ),
    checkinForm
  );

  // 5. Actions rapides 1-tap vers les modules natifs Readiness (Matin & Soir)
  const quickModules = [
    { id: "handgrip", icon: "✊", title: "Handgrip", desc: "Force bilatérale G/D & z-score SNC" },
    { id: "wblt-ankle", icon: "🦶", title: "WBLT Cheville", desc: "Dorsiflexion G/D & raideur Achille" },
    { id: "neuro-readiness", icon: "🧠", title: "Neuro 90s", desc: "PVT-B 60s + Stroop 30s (SNC)" },
    { id: "cmj", icon: "🦘", title: "CMJ Lab", desc: "Temps de vol, hauteur & RSI-mod" },
    { id: "bilan-soir", icon: "🌙", title: "Bilan du soir", desc: "sRPE, charge cognitive UA, stress & pré-sommeil" },
  ];

  const quickGrid = h(
    "div",
    { __doc: doc, className: "modules-grid" },
    ...quickModules.map((qm) =>
      h(
        "button",
        {
          __doc: doc,
          type: "button",
          className: "module-card quick-module-btn",
          onClick: () => ctx.openModuleById?.(qm.id),
        },
        h("strong", { __doc: doc, className: "module-card-title" }, `${qm.icon} ${qm.title}`),
        h("span", { __doc: doc, className: "module-card-desc" }, qm.desc)
      )
    )
  );

  const shortcutsCard = h(
    "article",
    { __doc: doc, className: "section-card" },
    h(
      "div",
      { __doc: doc, className: "section-head" },
      h("h2", { __doc: doc, className: "section-title" }, "Tests individuels"),
      h("span", { __doc: doc, className: "section-meta" }, "Accès rapide")
    ),
    quickGrid
  );

  // 5. Carte « Séance du Jour Adaptée » (LIVE_PC / Snapshot ou miroir déterministe offline)
  const adaptation =
    bundle?.today_adaptation && typeof bundle.today_adaptation === "object"
      ? bundle.today_adaptation
      : computeLocalDailyAdaptation({
          dailyState: bundle?.cockpit_today?.daily_28d?.at?.(-1) ?? null,
          ledger,
          thresholds: bundle?.context_metrics?.thresholds ?? null,
          storageImpl: storage,
        });
  const adaptedSession = adaptation?.adapted_session || {};
  const rationaleBadges = (Array.isArray(adaptation?.rationale_metrics) ? adaptation.rationale_metrics : [])
    .slice(0, 6)
    .map((m) => {
      const zTxt = typeof m.z_score === "number" ? ` z=${m.z_score >= 0 ? "+" : ""}${m.z_score.toFixed(2)}` : "";
      const vTxt = m.value != null && !zTxt ? ` ${m.value}` : "";
      return h("span", { __doc: doc, className: "seance-badge tabular-nums" }, `${m.metric}${zTxt}${vTxt} (${m.impact || "INFO"})`);
    });

  const decisionBadgeClass =
    adaptation?.decision === "SUBSTITUTE"
      ? "seance-badge is-danger"
      : adaptation?.decision === "ADJUST"
      ? "seance-badge is-warn"
      : "seance-badge";

  const targetModuleId =
    adaptedSession.module_id ||
    (adaptedSession.domain === "strength"
      ? "webstrength"
      : adaptedSession.domain === "breath"
      ? "webbreath"
      : adaptedSession.domain === "recovery"
      ? "webrecovery"
      : "physio-telemetry");

  const adaptedCard = h(
    "article",
    { __doc: doc, className: "section-card" },
    h(
      "div",
      { __doc: doc, className: "section-head" },
      h("h2", { __doc: doc, className: "section-title" }, "⚡ Séance du Jour Adaptée"),
      h("span", { __doc: doc, className: decisionBadgeClass }, `${adaptation?.decision || "KEEP"} · ${adaptation?.reason_code || "OK"}`)
    ),
    h("strong", { __doc: doc }, adaptedSession.title || "Endurance SV1 / Maintien aérobie"),
    adaptedSession.blocked_intensity
      ? h("p", { __doc: doc, className: "native-meta-line" }, `⛔ Bloqué aujourd'hui : ${adaptedSession.blocked_intensity}`)
      : null,
    rationaleBadges.length > 0
      ? h("div", { __doc: doc, className: "interference-bar" }, ...rationaleBadges)
      : null,
    h(
      "div",
      { __doc: doc, className: "native-actions" },
      h(
        "button",
        {
          __doc: doc,
          type: "button",
          className: "btn btn-primary",
          onClick: () => ctx.openModuleById?.(targetModuleId),
        },
        "▶ Lancer"
      )
    )
  );

  // 6. Aperçu consolidé « Tendances des tests » (Source unique Intervals.icu + HRV4Training)
  const trendConfigs = [
    {
      id: "hrv",
      chip: "❤️ HRV4Training",
      title: "Tendances HRV4Training — SNA (HRV & FC repos)",
      subtitle: "rMSSD (ms) & FC repos (bpm)",
      unit: "ms",
      decimals: 0,
      primaryLabel: "HRV (rMSSD)",
      primaryColor: "#34D399",
      extraSeries: [
        { label: "FC repos (bpm)", color: "#E56B4E", unit: "bpm", getValue: (item) => item?.restingHR },
      ],
      getData: () => readIntervalsChartHistory("hrv", storage),
      getValue: (item) => item?.hrv,
      secondaryMetric: { label: "FC repos", unit: "bpm", decimals: 0, getValue: (item) => item?.restingHR },
      emptyMessage: "Aucune donnée HRV4Training sur Intervals.icu. Clique sur « ↻ Sync Intervals » ou configure tes clés.",
    },
    {
      id: "cmj",
      chip: "🦘 CMJ",
      title: "Tendances CMJ — Hauteur",
      unit: "cm",
      decimals: 1,
      primaryLabel: "Hauteur CMJ",
      primaryColor: "#E56B4E",
      getData: () => readIntervalsChartHistory("cmj", storage),
      getValue: (item) => item?.jhMean,
      secondaryMetric: { label: "CV constance", unit: "%", decimals: 1, getValue: (item) => item?.cvPct },
    },
    {
      id: "handgrip",
      chip: "✊ Handgrip",
      title: "Tendances Handgrip — Force G/D",
      unit: "kg",
      decimals: 1,
      primaryLabel: "Moyenne G/D",
      primaryColor: "#E56B4E",
      extraSeries: [
        { label: "Gauche", color: "#5FA8EE", getValue: (item) => item?.left },
        { label: "Droite", color: "#34D399", getValue: (item) => item?.right },
      ],
      getData: () => readIntervalsChartHistory("handgrip", storage),
      getValue: (item) => item?.mean,
      secondaryMetric: { label: "Asymétrie", unit: "%", decimals: 1, getValue: (item) => item?.asymPct },
    },
    {
      id: "neuro",
      chip: "🧠 Neuro PVT",
      title: "Tendances NeuroReadiness — PVT-B",
      unit: "ms",
      decimals: 0,
      lowerIsBetter: true,
      primaryLabel: "PVT médian",
      primaryColor: "#5FA8EE",
      target: { value: 260, label: "Seuil 260 ms", color: "rgba(52, 211, 153, 0.8)" },
      getData: () => readIntervalsChartHistory("neuro", storage),
      getValue: (item) => item?.pvtMedian,
      secondaryMetric: { label: "Lapses", unit: "", decimals: 0, getValue: (item) => item?.pvtLapses },
    },
    {
      id: "stroop",
      chip: "🎯 Stroop IES",
      title: "Tendances NeuroReadiness — Stroop IES",
      unit: "ms",
      decimals: 0,
      lowerIsBetter: true,
      primaryLabel: "Stroop IES",
      primaryColor: "#E56B4E",
      getData: () => readIntervalsChartHistory("neuro", storage),
      getValue: (item) => item?.stroopIES,
      secondaryMetric: { label: "Précision", unit: "%", decimals: 0, getValue: (item) => item?.stroopAcc },
    },
    {
      id: "wblt",
      chip: "🦶 WBLT",
      title: "Tendances WBLT — Dorsiflexion",
      unit: "cm",
      decimals: 1,
      primaryLabel: "Min G/D",
      primaryColor: "#E56B4E",
      extraSeries: [
        { label: "Gauche", color: "#5FA8EE", getValue: (item) => item?.left },
        { label: "Droite", color: "#34D399", getValue: (item) => item?.right },
      ],
      target: { value: 9.5, label: "Seuil 9.5 cm", color: "rgba(52, 211, 153, 0.8)" },
      getData: () => readIntervalsChartHistory("wblt", storage),
      getValue: (item) => {
        const l = Number(item?.left);
        const r = Number(item?.right);
        return Number.isFinite(l) && Number.isFinite(r) ? Math.min(l, r) : null;
      },
      secondaryMetric: { label: "Asymétrie", unit: "cm", decimals: 1, getValue: (item) => item?.asym },
    },
    {
      id: "t6t7",
      chip: "🧘 Reset T6-T7",
      title: "Tendances Reset T6-T7 — Soulagement",
      unit: "/5",
      decimals: 1,
      primaryLabel: "Soulagement",
      primaryColor: "#34D399",
      target: { value: 4, label: "Cible 4/5", color: "rgba(95, 168, 238, 0.75)" },
      getData: () => readIntervalsChartHistory("t6t7", storage),
      getValue: (item) => item?.relief,
    },
    {
      id: "bolt",
      chip: "🫁 BOLT",
      title: "Tendances WebBreath — Score BOLT",
      unit: "s",
      decimals: 0,
      primaryLabel: "Score BOLT",
      primaryColor: "#5FA8EE",
      target: { value: 40, label: "Cible 40 s", color: "rgba(52, 211, 153, 0.8)" },
      getData: () => readIntervalsChartHistory("bolt", storage),
      getValue: (item) => item?.boltSec,
    },
    {
      id: "evening",
      chip: "🌙 Bilan soir",
      title: "Tendances Bilan du soir — Charge cognitive",
      unit: "UA",
      decimals: 1,
      lowerIsBetter: true,
      primaryLabel: "Charge cog.",
      primaryColor: "#5FA8EE",
      target: { value: 30, label: "Seuil 30 UA", color: "rgba(245, 158, 11, 0.85)" },
      getData: () => readIntervalsChartHistory("evening", storage),
      getValue: (item) => item?.cogLoadUA,
      secondaryMetric: { label: "sRPE", unit: "/10", decimals: 1, getValue: (item) => item?.eveningSrpe },
    },
  ];

  const trendHost = h("div", { __doc: doc, className: "cockpit-trend-host" });
  const trendSyncFeedback = h("span", { __doc: doc, className: "section-meta" });
  const btnSyncAllTrends = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "↻ Sync Intervals")
  );
  const trendButtons = new Map();

  function mountSelectedTrend(trendId) {
    const cfg = trendConfigs.find((t) => t.id === trendId) || trendConfigs[0];
    selectedTrendId = cfg.id;
    for (const [id, btn] of trendButtons.entries()) {
      const isActive = id === cfg.id;
      btn.dataset.active = String(isActive);
      btn.setAttribute("aria-selected", String(isActive));
      btn.classList?.toggle?.("is-active", isActive);
    }
    destroyTrendWidget();
    activeTrendWidget = mountTestHistoryWidget(trendHost, {
      ...cfg,
      sourceLabel: "Source : Intervals.icu",
      height: 184,
      bridge: ctx.bridge ?? null,
      doc,
    });
  }

  async function refreshAllTrendsFromIntervals(myToken, announce = false) {
    btnSyncAllTrends.disabled = true;
    const bundleNow = typeof ctx.getBundle === "function" ? ctx.getBundle() : null;
    const res = await syncAllTestHistoriesFromIntervals({
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
      bundleDaily: bundleNow?.cockpit_today?.daily_28d ?? null,
      bridge: ctx.bridge ?? null,
    });
    if (myToken !== activeMountToken) return;
    btnSyncAllTrends.disabled = false;
    if (announce || res.ok || res.offline) {
      trendSyncFeedback.textContent = res.message;
    }
    renderFlagsGrid();
    activeTrendWidget?.update();
  }

  btnSyncAllTrends.addEventListener("click", () => {
    refreshAllTrendsFromIntervals(activeMountToken, true).catch(() => {});
  });

  const trendTabsBar = h(
    "div",
    { __doc: doc, className: "cockpit-trend-tabs", role: "tablist", "aria-label": "Sélection du test historique" },
    ...trendConfigs.map((cfg) => {
      const isInitialActive = cfg.id === selectedTrendId;
      const btn = /** @type {HTMLButtonElement} */ (
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            role: "tab",
            className: isInitialActive ? "cockpit-trend-tab is-active" : "cockpit-trend-tab",
            "aria-selected": String(isInitialActive),
            dataset: { active: String(isInitialActive), trendId: cfg.id },
            onClick: () => mountSelectedTrend(cfg.id),
          },
          cfg.chip
        )
      );
      trendButtons.set(cfg.id, btn);
      return btn;
    }),
    btnSyncAllTrends,
    trendSyncFeedback
  );

  const trendsSection = h(
    "section",
    { __doc: doc, className: "cockpit-trends-section" },
    trendTabsBar,
    trendHost
  );

  destroyTrendWidget();
  clearEl(container);
  container.appendChild(
    h("div", { __doc: doc, className: "native-view-stack" }, summaryCard, adaptedCard, checkinCard, trendsSection, shortcutsCard)
  );
  renderCheckinStep(false);
  mountSelectedTrend(selectedTrendId);
  return { refreshAllTrendsFromIntervals, renderFlagsGrid };
}

export async function mount(container, ctx = {}) {
  unmount();
  activeMountToken += 1;
  const myMountToken = activeMountToken;
  activeContainer = container;
  activeCheckinStepIndex = 0;
  selectedTrendId = "cmj";
  let controls = renderCockpitInto(container, ctx);
  controls.refreshAllTrendsFromIntervals(myMountToken, false).catch(() => {});
  if (ctx.bridge && typeof ctx.bridge.subscribe === "function") {
    unsubscribeBridge = ctx.bridge.subscribe((msg) => {
      if (
        activeContainer === container &&
        (msg?.type === HUB_EVENTS.SNAPSHOT_UPDATED ||
          msg?.type === HUB_EVENTS.LEDGER_UPDATED ||
          msg?.type === HUB_EVENTS.VAULT_UPDATED)
      ) {
        if (msg?.payload?.sourceModule?.startsWith?.("intervals-sync:")) {
          controls.renderFlagsGrid();
          activeTrendWidget?.update();
          return;
        }
        controls = renderCockpitInto(container, ctx);
      }
    });
  }
}

export function unmount() {
  activeMountToken += 1;
  destroyTrendWidget();
  if (unsubscribeBridge) {
    try {
      unsubscribeBridge();
    } catch {
      // Désinscription best-effort
    }
    unsubscribeBridge = null;
  }
  if (activeContainer) {
    clearEl(activeContainer);
    activeContainer = null;
  }
}
