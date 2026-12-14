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

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {(() => void) | null} */
let unsubscribeBridge = null;
/** @type {{ update: () => void, destroy: () => void } | null} */
let activeTrendWidget = null;
let selectedTrendId = "cmj";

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

function buildAxisHint(axis, lakeAxis) {
  if (!lakeAxis) return FLAG_META[axis].fallbackHint;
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

  // 1. Cartes SNA / SNC / Tendon
  const flagsGrid = h("div", { __doc: doc, className: "flags-grid" });
  for (const axis of ["sna", "snc", "tendon"]) {
    const lakeAxis = lakeAxes?.[axis] ?? null;
    const lakeFlag =
      lakeAxis && ["GREEN", "AMBER", "RED"].includes(lakeAxis.status) ? lakeAxis.status : null;
    const flagVal = ledger.readinessFlags[axis] || lakeFlag;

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
        h("span", { __doc: doc, className: "flag-hint tabular-nums" }, buildAxisHint(axis, lakeAxis))
      )
    );
  }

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

  // 4. Parcours Matin guidé (« Check-in 2 min ») en 1 seul commit atomique
  const inHgL = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "ckHgL", type: "number", step: "0.1", min: "5", max: "120", placeholder: "kg" })
  );
  const inHgR = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "ckHgR", type: "number", step: "0.1", min: "5", max: "120", placeholder: "kg" })
  );
  const inWbltL = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "ckWbltL", type: "number", step: "0.1", min: "0", max: "25", placeholder: "cm" })
  );
  const inWbltR = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "ckWbltR", type: "number", step: "0.1", min: "0", max: "25", placeholder: "cm" })
  );
  const inStiff = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "ckStiff", type: "number", step: "1", min: "1", max: "5", value: "2" })
  );
  const inPvt = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "ckPvt", type: "number", step: "1", min: "120", max: "600", placeholder: "ms" })
  );
  const inCmj = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, id: "ckCmj", type: "number", step: "0.1", min: "10", max: "90", placeholder: "cm" })
  );
  const checkinFeedback = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });

  const checkinForm = h(
    "form",
    {
      __doc: doc,
      className: "native-form",
      onSubmit: async (ev) => {
        ev.preventDefault();
        const dateIso = todayLocalIso();
        const payload = {};
        const intervalsPatch = {};
        const ledgerFlags = {};
        let filledCount = 0;

        const hgL = Number(inHgL.value);
        const hgR = Number(inHgR.value);
        if (hgL > 0 && hgR > 0) {
          const mean = Math.round(((hgL + hgR) / 2) * 100) / 100;
          payload.handgrip_left = hgL;
          payload.handgrip_right = hgR;
          intervalsPatch.HandgripGauche = hgL;
          intervalsPatch.HandgripDroit = hgR;
          ledgerFlags.snc = "GREEN";
          const prev = readLocalArray("handgrip_hist_v1", storage);
          writeLocalArray(
            "handgrip_hist_v1",
            [{ date: dateIso, left: hgL, right: hgR, mean, flag: "GREEN" }, ...prev.filter((x) => x.date !== dateIso)],
            120,
            storage
          );
          filledCount += 1;
        }

        const wL = Number(inWbltL.value);
        const wR = Number(inWbltR.value);
        const stiff = Math.min(5, Math.max(1, Math.round(Number(inStiff.value) || 2)));
        if (wL > 0 && wR > 0) {
          const asym = Math.round(Math.abs(wL - wR) * 100) / 100;
          const tFlag = stiff >= 4 || asym >= 2.0 ? "RED" : stiff >= 3 || asym >= 1.2 ? "AMBER" : "GREEN";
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
            120,
            storage
          );
          filledCount += 1;
        }

        const pvtVal = Number(inPvt.value);
        if (pvtVal >= 120) {
          const pFlag = pvtVal >= 285 ? "RED" : pvtVal >= 260 ? "AMBER" : "GREEN";
          payload.pvt_median = pvtVal;
          intervalsPatch.PvtMedian = pvtVal;
          ledgerFlags.snc = pFlag === "RED" || ledgerFlags.snc === "RED" ? "RED" : pFlag;
          const prev = readLocalArray("neuro_history", storage);
          writeLocalArray(
            "neuro_history",
            [{ date: dateIso, protocol: "checkin", pvtMedian: pvtVal, pvtLapses: 0, flag: pFlag }, ...prev.filter((x) => x.date !== dateIso)],
            120,
            storage
          );
          filledCount += 1;
        }

        const cmjVal = Number(inCmj.value);
        if (cmjVal >= 10) {
          payload.cmj_height_cm = cmjVal;
          intervalsPatch.CMJHeight = cmjVal;
          if (!ledgerFlags.snc) ledgerFlags.snc = "GREEN";
          if (!ledgerFlags.tendon) ledgerFlags.tendon = "GREEN";
          const prev = readLocalArray("cmj_sessions_v1", storage);
          writeLocalArray(
            "cmj_sessions_v1",
            [{ date: dateIso, jhMean: cmjVal, flag: "GREEN", trials: 1 }, ...prev.filter((x) => x.date !== dateIso)],
            120,
            storage
          );
          filledCount += 1;
        }

        if (filledCount === 0) {
          checkinFeedback.dataset.tone = "error";
          checkinFeedback.textContent = "Renseigne au moins une étape (Handgrip, WBLT, PVT ou CMJ) avant de valider.";
          return;
        }

        const res = await commitReadinessMeasurement({
          sourceModule: "readiness-cockpit",
          eventType: "wellness_checkin",
          dateIso,
          payload,
          ledgerFlags,
          intervalsPatch,
          dataClient: ctx.dataClient ?? null,
          bridge: ctx.bridge ?? null,
          storageImpl: storage,
          fetchImpl: ctx.fetchImpl,
        });

        checkinFeedback.dataset.tone = "ok";
        checkinFeedback.textContent = `Check-in Matin validé (${filledCount} mesure(s)) · Outbox: ${res.outbox.flushed ? "synchronisé PC" : "en file"} · ${res.intervals.message}`;
        activeTrendWidget?.update();
        ctx.onReadinessUpdated?.();
      },
    },
    h(
      "div",
      { __doc: doc, className: "native-field-grid" },
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckHgL" }, "1. Handgrip G (kg)"), inHgL),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckHgR" }, "1. Handgrip D (kg)"), inHgR),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckWbltL" }, "2. WBLT G (cm)"), inWbltL),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckWbltR" }, "2. WBLT D (cm)"), inWbltR),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckStiff" }, "2. Raideur Achille (1–5)"), inStiff),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckPvt" }, "3. PVT médian (ms, opt.)"), inPvt),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc, for: "ckCmj" }, "4. CMJ hauteur (cm, opt.)"), inCmj)
    ),
    h(
      "div",
      { __doc: doc, className: "native-actions" },
      h("button", { __doc: doc, type: "submit", className: "btn btn-primary" }, "✓ Enregistrer le bilan matin")
    ),
    checkinFeedback
  );

  const checkinCard = h(
    "article",
    { __doc: doc, className: "section-card" },
    h(
      "div",
      { __doc: doc, className: "section-head" },
      h("h2", { __doc: doc, className: "section-title" }, "⚡ Parcours Matin Guidé (Check-in 2 min)"),
      h("span", { __doc: doc, className: "section-meta" }, "Enregistrement unique · Synchronisé")
    ),
    checkinForm
  );

  // 5. Actions rapides 1-tap vers les 4 modules natifs Readiness
  const quickModules = [
    { id: "handgrip", icon: "✊", title: "Handgrip", desc: "Force bilatérale G/D & z-score SNC" },
    { id: "wblt-ankle", icon: "🦶", title: "WBLT Cheville", desc: "Dorsiflexion G/D & raideur Achille" },
    { id: "neuro-readiness", icon: "🧠", title: "Neuro PVT-B", desc: "Réflexes 10 essais (performance.now)" },
    { id: "cmj", icon: "🦘", title: "CMJ Lab", desc: "Temps de vol, hauteur & RSI-mod" },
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

  // 6. Aperçu consolidé « Tendances des tests » (sélection rapide 1-tap)
  const trendConfigs = [
    {
      id: "cmj",
      chip: "🦘 CMJ",
      title: "Tendances CMJ — Hauteur",
      unit: "cm",
      decimals: 1,
      primaryLabel: "Hauteur CMJ",
      primaryColor: "#E56B4E",
      getData: () => readLocalArray("cmj_sessions_v1", storage),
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
      getData: () => readLocalArray("handgrip_hist_v1", storage),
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
      getData: () => readLocalArray("neuro_history", storage),
      getValue: (item) => item?.pvtMedian,
      secondaryMetric: { label: "Lapses", unit: "", decimals: 0, getValue: (item) => item?.pvtLapses },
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
      getData: () => readLocalArray("wblt_logs", storage),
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
      getData: () => readLocalArray("t6t7_logs", storage),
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
      getData: () => readLocalArray("webbreath_hist_v1", storage),
      getValue: (item) => item?.boltSec,
    },
  ];

  const trendHost = h("div", { __doc: doc, className: "cockpit-trend-host" });
  const trendButtons = new Map();

  function mountSelectedTrend(trendId) {
    const cfg = trendConfigs.find((t) => t.id === trendId) || trendConfigs[0];
    selectedTrendId = cfg.id;
    for (const [id, btn] of trendButtons.entries()) {
      btn.dataset.active = String(id === cfg.id);
    }
    destroyTrendWidget();
    activeTrendWidget = mountTestHistoryWidget(trendHost, {
      ...cfg,
      height: 184,
      doc,
    });
  }

  const trendTabsBar = h(
    "div",
    { __doc: doc, className: "cockpit-trend-tabs", role: "tablist", "aria-label": "Sélection du test historique" },
    ...trendConfigs.map((cfg) => {
      const btn = /** @type {HTMLButtonElement} */ (
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: "cockpit-trend-tab",
            dataset: { active: String(cfg.id === selectedTrendId), trendId: cfg.id },
            onClick: () => mountSelectedTrend(cfg.id),
          },
          cfg.chip
        )
      );
      trendButtons.set(cfg.id, btn);
      return btn;
    })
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
  mountSelectedTrend(selectedTrendId);
}

export async function mount(container, ctx = {}) {
  unmount();
  activeContainer = container;
  renderCockpitInto(container, ctx);
  if (ctx.bridge && typeof ctx.bridge.subscribe === "function") {
    unsubscribeBridge = ctx.bridge.subscribe((msg) => {
      if (
        activeContainer === container &&
        (msg?.type === HUB_EVENTS.SNAPSHOT_UPDATED || msg?.type === HUB_EVENTS.LEDGER_UPDATED)
      ) {
        renderCockpitInto(container, ctx);
      }
    });
  }
}

export function unmount() {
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
