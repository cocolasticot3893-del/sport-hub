/**
 * Miroir déterministe offline du moteur d'adaptation quotidienne (`shared/adaptationEngine.js`, Lot 5).
 * - Zéro appel réseau : applique localement les règles SNA / SNC / Tendon + les 5 verrous
 *   d'interférence (`6h`, `30h`, `4h`, `1.5h`, `2h`) à partir des saisies matinales locales
 *   (`ECOSYSTEM_ACTIVITY_LEDGER_V1`) et/ou du bundle snapshot.
 */

import { evaluateInterferenceLocks, readEcosystemLedger } from "./ecosystemLedger.js";

function toFinite(val) {
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

function zFlag(zVal, { invert = false } = {}) {
  const z = toFinite(zVal);
  if (z === null) return "UNKNOWN";
  const eff = invert ? -z : z;
  if (eff <= -1.5) return "RED";
  if (eff <= -0.75) return "AMBER";
  return "GREEN";
}

function worstFlag(flags) {
  const valid = flags.filter((f) => f === "GREEN" || f === "AMBER" || f === "RED");
  if (valid.length === 0) return "UNKNOWN";
  if (valid.includes("RED")) return "RED";
  if (valid.includes("AMBER")) return "AMBER";
  return "GREEN";
}

function matchLockConflict(planned, locks) {
  const text = `${planned?.domain || ""} ${planned?.title || ""}`.toLowerCase();
  for (const lock of locks) {
    const target = lock.blockedTarget || lock.blocked_target;
    if (target === "CWI_COLD" && /cwi|froid|cold/.test(text)) return lock;
    if (target === "KEY_RIDE_OR_RUN" && /sv2|seuil|vo2|run|course/.test(text)) return lock;
    if (target === "KBOX_HEAVY_OR_SPRINT" && /kbox|sprint|force/.test(text)) return lock;
    if (target === "KEY_RIDE" && /sv2|seuil|vo2/.test(text)) return lock;
  }
  return null;
}

/**
 * Calcule l'adaptation du jour 100 % hors-ligne (miroir exact de `sport_core/adaptation_engine.py`).
 *
 * @param {object} [params]
 * @param {Record<string, unknown> | null} [params.dailyState]
 * @param {Record<string, unknown> | null} [params.ledger]
 * @param {Record<string, unknown> | null} [params.plannedSession]
 * @param {Record<string, unknown> | null} [params.thresholds]
 * @param {number} [params.nowMs=Date.now()]
 * @param {Storage | null} [params.storageImpl=null]
 */
export function computeLocalDailyAdaptation({
  dailyState = null,
  ledger = null,
  plannedSession = null,
  thresholds = null,
  nowMs = Date.now(),
  storageImpl = null,
} = {}) {
  const effLedger = ledger || readEcosystemLedger(storageImpl);
  const st = dailyState && typeof dailyState === "object" ? dailyState : {};
  const rf = effLedger?.readinessFlags || {};

  const sna = worstFlag([
    rf.sna,
    zFlag(st.hrv_z_28d),
    zFlag(st.rhr_z_28d, { invert: true }),
    zFlag(st.cgm_night_z_28d, { invert: true }),
  ]);
  const snc = worstFlag([
    rf.snc,
    zFlag(st.handgrip_z_28d),
    zFlag(st.pvt_z_28d, { invert: true }),
    zFlag(st.stroop_ies_z_28d, { invert: true }),
    zFlag(st.cmj_z_28d),
  ]);
  const stiff = toFinite(st.ankle_stiffness);
  const tendon = worstFlag([
    rf.tendon,
    zFlag(st.wblt_asym_z_28d, { invert: true }),
    stiff !== null ? (stiff >= 4 ? "RED" : stiff >= 3 ? "AMBER" : "GREEN") : "UNKNOWN",
  ]);

  const axes = { sna, snc, tendon };
  const locks = evaluateInterferenceLocks(effLedger?.interferenceTimestamps || {}, nowMs);
  const rationale = [];

  if (st.hrv_z_28d != null) {
    rationale.push({ metric: "HRV z", value: st.hrv ?? null, z_score: Number(st.hrv_z_28d), threshold: "<= -1.5 RED", impact: sna });
  }
  if (st.handgrip_z_28d != null) {
    rationale.push({ metric: "Handgrip z", value: st.handgrip_mean ?? null, z_score: Number(st.handgrip_z_28d), threshold: "<= -1.5 RED", impact: snc });
  }
  if (st.wblt_asym_z_28d != null || stiff !== null) {
    rationale.push({ metric: "Tendon WBLT/Raideur", value: stiff, z_score: toFinite(st.wblt_asym_z_28d), threshold: ">= 4 RED", impact: tendon });
  }
  if (rationale.length === 0) {
    for (const [k, v] of Object.entries(axes)) {
      if (v !== "UNKNOWN") {
        rationale.push({ metric: `Axe ${k.toUpperCase()}`, value: v, z_score: null, threshold: "Ledger local", impact: v });
      }
    }
  }

  const planned =
    plannedSession && typeof plannedSession === "object"
      ? { ...plannedSession }
      : {
          title: "Endurance SV1 / Maintien aérobie",
          domain: "cycling",
          module_id: "physio-telemetry",
          target_duration_s: 3600,
          target_tss: 60,
        };

  const sv1 = toFinite(thresholds?.sv1_watts?.value ?? thresholds?.sv1_watts);
  let decision = "KEEP";
  let reasonCode = "ALL_GREEN";
  let adapted = { ...planned };

  if (sna === "RED") {
    decision = "SUBSTITUTE";
    reasonCode = "SNA_RED";
    const cap = sv1 ? `< ${Math.round(sv1 * 0.65)} W` : "< 65 % SV1";
    adapted = {
      title: `Récupération active Zone 1 (${cap}) + WebBreath vagal`,
      domain: "recovery",
      module_id: "webbreath",
      target_duration_s: 1800,
      target_tss: 20,
      blocked_intensity: "> SV2",
    };
  } else if (snc === "RED") {
    decision = "SUBSTITUTE";
    reasonCode = "SNC_RED";
    adapted = {
      title: "Endurance aérobie basse Z1/Z2 (blocage kBox lourd & sprints)",
      domain: "cycling",
      module_id: "physio-telemetry",
      target_duration_s: Number(planned.target_duration_s) || 2700,
      target_tss: 35,
      blocked_intensity: "kBox excentrique lourd / Sprints",
    };
  } else if (tendon === "RED") {
    decision = "SUBSTITUTE";
    reasonCode = "TENDON_RED";
    adapted = {
      title: "Isométrie lourde Achille (45s × 5) + Vélocité assise > 90 rpm",
      domain: "recovery",
      module_id: "webrecovery",
      target_duration_s: 2400,
      target_tss: 30,
      blocked_intensity: "Course / Pliométrie / Danseuse",
    };
  } else {
    const conflict = matchLockConflict(planned, locks);
    if (conflict) {
      decision = "ADJUST";
      reasonCode = conflict.rule;
      adapted = {
        ...planned,
        title: `${planned.title || "Séance"} — Ajustée (${conflict.fallbackMode || "Interférence"})`,
        interference_lock: conflict.rule,
      };
      rationale.push({
        metric: `Verrou ${conflict.rule}`,
        value: `${conflict.remainingHours}h`,
        z_score: null,
        threshold: conflict.blockedTarget,
        impact: "ADJUST",
      });
    } else if (sna === "AMBER" || snc === "AMBER" || tendon === "AMBER") {
      decision = "ADJUST";
      reasonCode = "AXIS_AMBER";
      const baseTss = toFinite(planned.target_tss);
      adapted = {
        ...planned,
        title: `${planned.title || "Séance"} (volume -15 % vigilance AMBER)`,
        target_tss: baseTss !== null ? Math.round(baseTss * 0.85 * 10) / 10 : null,
      };
    }
  }

  return {
    decision,
    reason_code: reasonCode,
    axes,
    active_locks: locks,
    planned_session: planned,
    adapted_session: adapted,
    rationale_metrics: rationale,
    offline_computed: true,
  };
}
