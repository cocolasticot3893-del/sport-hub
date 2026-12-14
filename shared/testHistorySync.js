/**
 * Synchronisation & fusion historique unifiée pour tous les tests Sport Hub (`shared/testHistorySync.js`).
 * - Combine l'historique local (`localStorage`), les snapshots Lakehouse (`daily_28d`) et Intervals.icu (`/wellness`).
 * - Résolution des identifiants : config locale du module -> `GLOBAL_ATHLETE_VAULT_V1` -> `FLAT_KEYS`.
 * - Déduplication propre par date (`YYYY-MM-DD`) avec priorité aux détails locaux et enrichissement distant.
 * - Zéro `innerHTML`, 100 % Vanilla ESM compatible navigateur et tests Node.js.
 */

import { safeJsonParse } from "./dom.js";
import { updateReadinessFlags } from "./ecosystemLedger.js";
import { fetchWellness } from "./intervalsApi.js";
import { loadVault } from "./vault.js";

const MAX_HISTORY_ITEMS = 365;
const DEFAULT_HISTORY_DAYS = 180;
export const INTERVALS_WELLNESS_CACHE_KEY = "intervals_wellness_cache_v1";

export const TEST_HISTORY_SPECS = Object.freeze({
  cmj: {
    id: "cmj",
    label: "CMJ Lab",
    storageKey: "cmj_telemetry_sessions_v2",
    legacyStorageKeys: ["cmj_sessions_v1"],
    localConfigKey: "cmj_intervals_cfg_v1",
  },
  handgrip: {
    id: "handgrip",
    label: "Handgrip",
    storageKey: "handgrip_hist_v1",
    legacyStorageKeys: [],
    localConfigKey: "handgrip_cfg",
  },
  wblt: {
    id: "wblt",
    label: "WBLT Cheville",
    storageKey: "wblt_logs",
    legacyStorageKeys: [],
    localConfigKey: "wblt_cfg",
  },
  neuro: {
    id: "neuro",
    label: "NeuroReadiness",
    storageKey: "neuro_history",
    legacyStorageKeys: [],
    localConfigKey: "neuro_cfg",
  },
  bolt: {
    id: "bolt",
    label: "WebBreath BOLT",
    storageKey: "webbreath_hist_v1",
    legacyStorageKeys: [],
    localConfigKey: "webbreath_cfg",
  },
  t6t7: {
    id: "t6t7",
    label: "Reset T6-T7",
    storageKey: "t6t7_logs",
    legacyStorageKeys: [],
    localConfigKey: "t6t7_cfg",
  },
  evening: {
    id: "evening",
    label: "Bilan du soir",
    storageKey: "evening_checkin_hist_v1",
    legacyStorageKeys: ["evening_telemetry_records_v1"],
    localConfigKey: "bilan_soir_cfg",
  },
  hrv: {
    id: "hrv",
    label: "HRV4Training",
    storageKey: "intervals_hrv_hist_v1",
    legacyStorageKeys: [],
    localConfigKey: null,
  },
});

function getStorage(storageImpl = null) {
  if (storageImpl && typeof storageImpl.getItem === "function") return storageImpl;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function readRawArray(key, storageImpl = null) {
  const ls = getStorage(storageImpl);
  if (!ls || !key) return [];
  try {
    const raw = ls.getItem(key);
    if (!raw) return [];
    const parsed = safeJsonParse(raw, []);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === "object") {
      // Compatibilité format dictionnaire `{ "YYYY-MM-DD": entry }` (ex: `evening_telemetry_records_v1`)
      return Object.entries(parsed)
        .filter(([, v]) => v && typeof v === "object" && !Array.isArray(v))
        .map(([k, v]) => ({ date: v.date ?? k, ...v }));
    }
    return [];
  } catch {
    return [];
  }
}

function writeRawArray(key, list, maxItems = MAX_HISTORY_ITEMS, storageImpl = null) {
  const ls = getStorage(storageImpl);
  if (!ls || !key) return;
  try {
    ls.setItem(key, JSON.stringify(list.slice(0, maxItems)));
  } catch {
    // Quota ou stockage restreint
  }
}

function todayLocalIso(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function toFinitePos(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function toFiniteNum(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function extractIsoDate(row) {
  const raw = String(row?.date ?? row?.id ?? row?.at ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
}

function flagFromZScoreLocal(z, invert = false) {
  if (typeof z !== "number" || !Number.isFinite(z)) return "GREEN";
  const eff = invert ? -z : z;
  if (eff <= -1.5) return "RED";
  if (eff <= -0.75) return "AMBER";
  return "GREEN";
}

/**
 * Résout les identifiants Intervals.icu : config locale du module -> `GLOBAL_ATHLETE_VAULT_V1` -> `FLAT_KEYS`.
 * @param {{ localConfigKey?: string | null, storageImpl?: Storage | null }} [options]
 */
export function resolveTestIntervalsCredentials({ localConfigKey = null, storageImpl = null } = {}) {
  const ls = getStorage(storageImpl);
  let localAthleteId = "";
  let localApiKey = "";

  if (localConfigKey && ls) {
    try {
      const raw = ls.getItem(localConfigKey);
      if (raw) {
        const parsed = safeJsonParse(raw, null, { throwOnForbidden: false });
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          localAthleteId = String(parsed.athleteId ?? parsed.athlete ?? parsed.INTERVALS_ATHLETE_ID ?? "").trim();
          localApiKey = String(parsed.apiKey ?? parsed.apikey ?? parsed.INTERVALS_API_KEY ?? "").trim();
        }
      }
    } catch {
      // Fallback vault
    }
  }

  const vault = loadVault(storageImpl);
  const vaultAthleteId = String(vault.INTERVALS_ATHLETE_ID ?? "").trim();
  const vaultApiKey = String(vault.INTERVALS_API_KEY ?? "").trim();

  const cleanLocalAthlete = localAthleteId && localAthleteId !== "0" ? localAthleteId : "";
  const cleanVaultAthlete = vaultAthleteId && vaultAthleteId !== "0" ? vaultAthleteId : "";

  const athleteId = cleanLocalAthlete || cleanVaultAthlete;
  const apiKey = localApiKey || vaultApiKey;
  const configured = Boolean(athleteId && apiKey);

  let source = "none";
  if (configured) {
    const usedLocal = Boolean(cleanLocalAthlete || localApiKey);
    const usedVault = (!cleanLocalAthlete && Boolean(cleanVaultAthlete)) || (!localApiKey && Boolean(vaultApiKey));
    if (usedLocal && usedVault) source = "mixed";
    else if (usedLocal) source = "local";
    else source = "vault";
  }

  return { athleteId, apiKey, source, configured };
}

/**
 * Extrait et normalise les mesures d'un test depuis des enregistrements Intervals.icu Wellness ou Lakehouse `daily_28d`.
 * @param {keyof typeof TEST_HISTORY_SPECS} testId
 * @param {unknown} records
 * @returns {Array<Record<string, unknown>>}
 */
export function extractTestEntriesFromWellness(testId, records) {
  if (!Array.isArray(records)) return [];
  const out = [];

  for (const row of records) {
    if (!row || typeof row !== "object") continue;
    const date = extractIsoDate(row);
    if (!date) continue;

    if (testId === "cmj") {
      const jhMean = toFinitePos(row.CMJHeight ?? row.CmjHeightCm ?? row.cmj_height_cm ?? row.jhMean);
      if (jhMean === null) continue;
      const cvPct = toFiniteNum(row.CmjCvPct ?? row.cmj_cv_pct ?? row.cvPct);
      const ftMeanMs = toFinitePos(row.CmjFtMs ?? row.cmj_ft_ms ?? row.ftMeanMs);
      const rsiMod = toFinitePos(row.CmjRsiMod ?? row.cmj_rsi_mod ?? row.rsiMod);
      const ftCt = toFinitePos(row.CmjFtCt ?? row.cmj_ft_ct ?? row.ftCt);
      out.push({
        date,
        jhMean: Math.round(jhMean * 10) / 10,
        ...(cvPct !== null ? { cvPct: Math.round(cvPct * 10) / 10 } : {}),
        ...(ftMeanMs !== null ? { ftMeanMs: Math.round(ftMeanMs) } : {}),
        ...(rsiMod !== null ? { rsiMod: Math.round(rsiMod * 100) / 100 } : {}),
        ...(ftCt !== null ? { ftCt: Math.round(ftCt * 100) / 100 } : {}),
        source: "intervals",
      });
    } else if (testId === "handgrip") {
      const left = toFinitePos(row.HandgripGauche ?? row.handgrip_left ?? row.left);
      const right = toFinitePos(row.HandgripDroit ?? row.handgrip_right ?? row.right);
      const explicitMean = toFinitePos(row.HandgripMean ?? row.handgrip_mean ?? row.mean);
      const mean =
        left !== null && right !== null
          ? Math.round(((left + right) / 2) * 100) / 100
          : explicitMean !== null
            ? Math.round(explicitMean * 100) / 100
            : null;
      if (mean === null) continue;
      const asymPct =
        left !== null && right !== null && mean > 0
          ? Math.round((Math.abs(left - right) / mean) * 1000) / 10
          : toFiniteNum(row.handgrip_asym_pct ?? row.asymPct);
      out.push({
        date,
        ...(left !== null ? { left } : {}),
        ...(right !== null ? { right } : {}),
        mean,
        ...(asymPct !== null ? { asymPct } : {}),
        source: "intervals",
      });
    } else if (testId === "wblt") {
      const left = toFinitePos(row.WBLTG ?? row.wblt_left ?? row.left);
      const right = toFinitePos(row.WBLTD ?? row.wblt_right ?? row.right);
      if (left === null || right === null) continue;
      const asymRaw = toFiniteNum(row.WBLTAsym ?? row.wblt_asym ?? row.asym);
      const asym = asymRaw !== null ? Math.round(Math.abs(asymRaw) * 100) / 100 : Math.round(Math.abs(left - right) * 100) / 100;
      const stiffRaw = toFinitePos(row.RaideurCheville ?? row.ankle_stiffness ?? row.stiffness);
      const stiffness = stiffRaw !== null ? Math.min(5, Math.max(1, Math.round(stiffRaw))) : null;
      const minCm = Math.min(left, right);
      const flag =
        (stiffness !== null && stiffness >= 4) || asym >= 2.0 || minCm < 8.0
          ? "RED"
          : (stiffness !== null && stiffness >= 3) || asym >= 1.2 || minCm < 9.5
            ? "AMBER"
            : "GREEN";
      out.push({
        date,
        left,
        right,
        asym,
        ...(stiffness !== null ? { stiffness } : {}),
        flag,
        source: "intervals",
      });
    } else if (testId === "neuro") {
      const pvtMedian = toFinitePos(row.PvtMedian ?? row.pvtMedian ?? row.pvt_median);
      if (pvtMedian === null) continue;
      const pvtLapses = toFiniteNum(row.PvtLapses ?? row.pvtLapses ?? row.pvt_lapses) ?? 0;
      const stroopIES = toFinitePos(row.StroopIES ?? row.stroopIES ?? row.stroop_ies);
      const stroopAcc = toFiniteNum(row.StroopAcc ?? row.stroopAcc ?? row.stroop_acc);
      const pvtSpeed = toFinitePos(row.PvtSpeed ?? row.pvtSpeed ?? row.pvt_speed);
      const z = toFiniteNum(row.CognitiveZ ?? row.cognitiveZ ?? row.cognitive_z ?? row.z);
      const flag =
        pvtLapses >= 2 || pvtMedian >= 285
          ? "RED"
          : pvtLapses >= 1
            ? "AMBER"
            : z !== null
              ? flagFromZScoreLocal(z, false)
              : "GREEN";
      out.push({
        date,
        protocol: "combo90",
        pvtMedian: Math.round(pvtMedian),
        ...(pvtSpeed !== null ? { pvtSpeed: Math.round(pvtSpeed * 100) / 100 } : {}),
        pvtLapses: Math.max(0, Math.round(pvtLapses)),
        falseStarts: 0,
        ...(stroopIES !== null ? { stroopIES: Math.round(stroopIES) } : {}),
        ...(stroopAcc !== null ? { stroopAcc: Math.round(stroopAcc) } : {}),
        z,
        flag,
        source: "intervals",
      });
    } else if (testId === "bolt") {
      const boltSec = toFinitePos(row.BoltScore ?? row.BOLT ?? row.BoltSec ?? row.bolt_sec ?? row.boltSec);
      const loadCmH2o = toFinitePos(row.RmtLoad ?? row.rmt_load ?? row.load_cmh2o ?? row.loadCmH2o);
      if (boltSec === null && loadCmH2o === null) continue;
      out.push({
        date,
        ...(boltSec !== null ? { boltSec: Math.round(boltSec) } : {}),
        ...(loadCmH2o !== null ? { loadCmH2o: Math.round(loadCmH2o) } : {}),
        source: "intervals",
      });
    } else if (testId === "t6t7") {
      const relief = toFinitePos(row.T6T7Relief ?? row.ResetT6T7Relief ?? row.t6t7_relief ?? row.relief);
      if (relief === null) continue;
      const clamped = Math.min(5, Math.max(1, Math.round(relief)));
      out.push({
        date,
        relief: clamped,
        durationSec: 360,
        source: "intervals",
      });
    } else if (testId === "evening") {
      const eveningSrpe = toFiniteNum(row.EveningSrpe ?? row.eveningSrpe ?? row.sport_srpe ?? row.evening_srpe);
      const muscularStress = toFiniteNum(row.MuscularStress ?? row.muscularStress ?? row.sport_muscular_stress ?? row.muscular_stress);
      const physicalCap = toFiniteNum(row.PhysicalCap ?? row.physicalCap ?? row.sport_physical_cap ?? row.physical_cap);
      const cogHours = toFiniteNum(row.CogHours ?? row.cogHours ?? row.work_cognitive_hours ?? row.cog_hours);
      const mentalDemand = toFiniteNum(row.MentalDemand ?? row.mentalDemand ?? row.work_mental_demand ?? row.mental_demand);
      const explicitCogLoad = toFiniteNum(row.CogLoadUA ?? row.cogLoadUA ?? row.cog_load_ua);
      const cogLoadUA =
        explicitCogLoad !== null
          ? Math.round(explicitCogLoad * 10) / 10
          : cogHours !== null && mentalDemand !== null
            ? Math.round(cogHours * mentalDemand * 10) / 10
            : null;
      const frustrationTilt = toFiniteNum(row.FrustrationTilt ?? row.frustrationTilt ?? row.work_frustration_tilt ?? row.frustration_tilt);
      const overallStress = toFiniteNum(row.OverallStress ?? row.overallStress ?? row.other_overall_stress ?? row.overall_stress);
      const emotionalBalance = toFiniteNum(row.EmotionalBalance ?? row.emotionalBalance ?? row.other_emotional_balance ?? row.emotional_balance);
      const fuelingRecov = toFiniteNum(row.FuelingRecov ?? row.fuelingRecov ?? row.other_fueling_recovery ?? row.fueling_recov);
      const sleepHygiene = toFiniteNum(row.SleepHygiene ?? row.sleepHygiene ?? row.other_sleep_hygiene ?? row.sleep_hygiene);
      const sleepHygieneTags = Array.isArray(row.sleepHygieneTags ?? row.sleep_hygiene_tags)
        ? (row.sleepHygieneTags ?? row.sleep_hygiene_tags).map((t) => String(t))
        : null;

      const hasAny =
        eveningSrpe !== null ||
        muscularStress !== null ||
        physicalCap !== null ||
        cogHours !== null ||
        mentalDemand !== null ||
        cogLoadUA !== null ||
        frustrationTilt !== null ||
        overallStress !== null ||
        emotionalBalance !== null ||
        fuelingRecov !== null ||
        sleepHygiene !== null;
      if (!hasAny) continue;

      out.push({
        date,
        ...(eveningSrpe !== null ? { eveningSrpe: Math.round(eveningSrpe) } : {}),
        ...(muscularStress !== null ? { muscularStress: Math.round(muscularStress) } : {}),
        ...(physicalCap !== null ? { physicalCap: Math.round(physicalCap) } : {}),
        ...(cogHours !== null ? { cogHours: Math.round(cogHours * 10) / 10 } : {}),
        ...(mentalDemand !== null ? { mentalDemand: Math.round(mentalDemand) } : {}),
        ...(cogLoadUA !== null ? { cogLoadUA } : {}),
        ...(frustrationTilt !== null ? { frustrationTilt: Math.round(frustrationTilt) } : {}),
        ...(overallStress !== null ? { overallStress: Math.round(overallStress) } : {}),
        ...(emotionalBalance !== null ? { emotionalBalance: Math.round(emotionalBalance) } : {}),
        ...(fuelingRecov !== null ? { fuelingRecov: Math.round(fuelingRecov) } : {}),
        ...(sleepHygiene !== null ? { sleepHygiene: sleepHygiene >= 0.5 ? 1 : 0 } : {}),
        ...(sleepHygieneTags ? { sleepHygieneTags } : {}),
        source: typeof row.source === "string" && row.source ? row.source : "intervals",
      });
    } else if (testId === "hrv") {
      const hrv = toFinitePos(row.hrv ?? row.rmssd ?? row.rMSSD ?? row.hrvRmssd ?? row.hrv_rmssd);
      const restingHR = toFinitePos(row.restingHR ?? row.restingHr ?? row.resting_hr ?? row.rhr);
      const hrvSDNN = toFinitePos(row.hrvSDNN ?? row.hrvSdnn ?? row.hrv_sdnn ?? row.sdnn);
      if (hrv === null && restingHR === null) continue;
      out.push({
        date,
        ...(hrv !== null ? { hrv: Math.round(hrv * 10) / 10 } : {}),
        ...(restingHR !== null ? { restingHR: Math.round(restingHR * 10) / 10 } : {}),
        ...(hrvSDNN !== null ? { hrvSDNN: Math.round(hrvSDNN * 10) / 10 } : {}),
        source: "intervals",
      });
    }
  }

  return out;
}

function isEntryValidForTest(testId, entry) {
  if (!entry || typeof entry !== "object") return false;
  if (!extractIsoDate(entry)) return false;
  if (testId === "cmj") return toFinitePos(entry.jhMean) !== null;
  if (testId === "handgrip") return toFinitePos(entry.mean) !== null || (toFinitePos(entry.left) !== null && toFinitePos(entry.right) !== null);
  if (testId === "wblt") return toFinitePos(entry.left) !== null && toFinitePos(entry.right) !== null;
  if (testId === "neuro") return toFinitePos(entry.pvtMedian) !== null || toFinitePos(entry.stroopIES) !== null;
  if (testId === "bolt") return toFinitePos(entry.boltSec) !== null || toFinitePos(entry.loadCmH2o) !== null;
  if (testId === "t6t7") return toFinitePos(entry.relief) !== null;
  if (testId === "hrv") return toFinitePos(entry.hrv) !== null || toFinitePos(entry.restingHR) !== null;
  if (testId === "evening") {
    return (
      toFiniteNum(entry.eveningSrpe) !== null ||
      toFiniteNum(entry.cogLoadUA) !== null ||
      toFiniteNum(entry.overallStress) !== null ||
      toFiniteNum(entry.muscularStress) !== null ||
      toFiniteNum(entry.physicalCap) !== null ||
      toFiniteNum(entry.mentalDemand) !== null ||
      toFiniteNum(entry.frustrationTilt) !== null ||
      toFiniteNum(entry.emotionalBalance) !== null ||
      toFiniteNum(entry.fuelingRecov) !== null ||
      toFiniteNum(entry.sleepHygiene) !== null ||
      toFiniteNum(entry.cogHours) !== null
    );
  }
  return true;
}

function readIntervalsCacheObject(storageImpl = null) {
  const ls = getStorage(storageImpl);
  if (!ls) return { schemaVersion: 1, updatedAt: null, byTest: {} };
  try {
    const raw = ls.getItem(INTERVALS_WELLNESS_CACHE_KEY);
    if (!raw) return { schemaVersion: 1, updatedAt: null, byTest: {} };
    const parsed = safeJsonParse(raw, null, { throwOnForbidden: false });
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { schemaVersion: 1, updatedAt: null, byTest: {} };
    }
    const byTest = parsed.byTest && typeof parsed.byTest === "object" && !Array.isArray(parsed.byTest)
      ? parsed.byTest
      : {};
    return {
      schemaVersion: 1,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
      byTest,
    };
  } catch {
    return { schemaVersion: 1, updatedAt: null, byTest: {} };
  }
}

function writeIntervalsCacheForTest(testId, entries, storageImpl = null, { mergeWithExisting = true } = {}) {
  const ls = getStorage(storageImpl);
  const cleanRemote = Array.isArray(entries)
    ? entries
        .filter((e) => isEntryValidForTest(testId, e))
        .map((e) => ({ ...e, date: extractIsoDate(e), source: "intervals" }))
    : [];
  const cache = readIntervalsCacheObject(storageImpl);
  const prev = mergeWithExisting && Array.isArray(cache.byTest[testId]) ? cache.byTest[testId] : [];
  const merged = mergeTestHistory(testId, cleanRemote, prev, MAX_HISTORY_ITEMS)
    .map((e) => ({ ...e, source: "intervals" }));
  cache.byTest[testId] = merged;
  cache.updatedAt = new Date().toISOString();
  if (ls) {
    try {
      ls.setItem(INTERVALS_WELLNESS_CACHE_KEY, JSON.stringify(cache));
    } catch {
      // Quota ou stockage restreint
    }
  }
  return merged;
}

/**
 * Lit EXCLUSIVEMENT les données confirmées par Intervals.icu (`/wellness`) pour alimenter les graphes.
 * Aucune mesure purement locale non présente sur Intervals.icu n'est jamais retournée ici.
 * @param {keyof typeof TEST_HISTORY_SPECS} testId
 * @param {Storage | null} [storageImpl=null]
 * @returns {Array<Record<string, unknown>>}
 */
export function readIntervalsChartHistory(testId, storageImpl = null) {
  if (!TEST_HISTORY_SPECS[testId]) return [];
  const cache = readIntervalsCacheObject(storageImpl);
  const list = Array.isArray(cache.byTest[testId]) ? cache.byTest[testId] : [];
  return list.filter((entry) => entry && entry.source === "intervals" && isEntryValidForTest(testId, entry));
}

/**
 * Enregistre dans le cache des graphes Intervals.icu une mesure confirmée HTTP 200 par `PUT /wellness`.
 * @param {keyof typeof TEST_HISTORY_SPECS} testId
 * @param {Record<string, unknown>} entry
 * @param {Storage | null} [storageImpl=null]
 */
export function recordConfirmedIntervalsEntry(testId, entry, storageImpl = null) {
  if (!TEST_HISTORY_SPECS[testId] || !entry || typeof entry !== "object") return [];
  const normalized = { ...entry, source: "intervals" };
  if (!isEntryValidForTest(testId, normalized)) return readIntervalsChartHistory(testId, storageImpl);
  return writeIntervalsCacheForTest(testId, [normalized], storageImpl, { mergeWithExisting: true });
}

/**
 * Évalue le drapeau SNA (`GREEN` / `AMBER` / `RED`) à partir de l'historique HRV4Training (Intervals.icu).
 * @param {Array<Record<string, unknown>>} entries Triées récent -> ancien.
 */
export function computeHrvSnaFlag(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const sorted = entries
    .filter((e) => e && extractIsoDate(e))
    .slice()
    .sort((a, b) => String(extractIsoDate(b)).localeCompare(String(extractIsoDate(a))));
  const latest = sorted[0];
  if (!latest) return null;

  const latestHrv = toFinitePos(latest.hrv);
  const latestRhr = toFinitePos(latest.restingHR);
  const baselineSlice = sorted.slice(1, 29);

  let hrvZ = null;
  if (latestHrv !== null) {
    const hrvVals = baselineSlice.map((e) => toFinitePos(e.hrv)).filter((n) => n !== null);
    if (hrvVals.length >= 3) {
      const mean = hrvVals.reduce((a, b) => a + b, 0) / hrvVals.length;
      const variance = hrvVals.reduce((a, b) => a + (b - mean) ** 2, 0) / (hrvVals.length - 1);
      const sd = Math.sqrt(variance);
      if (Number.isFinite(sd) && sd > 1e-6) {
        hrvZ = Math.round(((latestHrv - mean) / sd) * 100) / 100;
      }
    }
  }

  let rhrDelta = null;
  if (latestRhr !== null) {
    const rhrVals = baselineSlice.map((e) => toFinitePos(e.restingHR)).filter((n) => n !== null);
    if (rhrVals.length >= 3) {
      const meanRhr = rhrVals.reduce((a, b) => a + b, 0) / rhrVals.length;
      rhrDelta = Math.round((latestRhr - meanRhr) * 10) / 10;
    }
  }

  let flag = "GREEN";
  if ((hrvZ !== null && hrvZ <= -1.5) || (rhrDelta !== null && rhrDelta >= 5.0)) {
    flag = "RED";
  } else if ((hrvZ !== null && hrvZ <= -0.75) || (rhrDelta !== null && rhrDelta >= 3.0)) {
    flag = "AMBER";
  }

  return {
    flag,
    hrvZ,
    rhrDelta,
    latestHrv,
    latestRhr,
    date: extractIsoDate(latest),
  };
}

/**
 * Fusionne et déduplique par date (`YYYY-MM-DD`) l'historique local et distant d'un test.
 * Priorité aux détails locaux ; les champs manquants sont complétés depuis Intervals.icu.
 * @param {keyof typeof TEST_HISTORY_SPECS} testId
 * @param {Array<Record<string, unknown>>} localEntries
 * @param {Array<Record<string, unknown>>} remoteEntries
 * @param {number} [maxItems=365]
 */
export function mergeTestHistory(testId, localEntries = [], remoteEntries = [], maxItems = MAX_HISTORY_ITEMS) {
  /** @type {Map<string, Record<string, unknown>>} */
  const byDate = new Map();

  if (Array.isArray(remoteEntries)) {
    for (const r of remoteEntries) {
      if (!isEntryValidForTest(testId, r)) continue;
      const d = extractIsoDate(r);
      byDate.set(d, { ...r, date: d });
    }
  }

  if (Array.isArray(localEntries)) {
    for (const l of localEntries) {
      if (!isEntryValidForTest(testId, l)) continue;
      const d = extractIsoDate(l);
      const existing = byDate.get(d);
      if (existing) {
        const merged = { ...existing, ...l, date: d };
        for (const [k, v] of Object.entries(existing)) {
          if (merged[k] === undefined || merged[k] === null) {
            merged[k] = v;
          }
        }
        byDate.set(d, merged);
      } else {
        byDate.set(d, { ...l, date: d });
      }
    }
  }

  return Array.from(byDate.values())
    .sort((a, b) => {
      const cmp = String(b.date).localeCompare(String(a.date));
      if (cmp !== 0) return cmp;
      return String(b.at ?? "").localeCompare(String(a.at ?? ""));
    })
    .slice(0, maxItems);
}

/**
 * Lit l'historique local d'un test (et fusionne les éventuelles clés legacy en lecture, ex: `cmj_sessions_v1`).
 * @param {keyof typeof TEST_HISTORY_SPECS} testId
 * @param {Storage | null} [storageImpl=null]
 */
export function readTestHistory(testId, storageImpl = null) {
  const spec = TEST_HISTORY_SPECS[testId];
  if (!spec) return [];
  const primary = readRawArray(spec.storageKey, storageImpl);
  if (!spec.legacyStorageKeys || spec.legacyStorageKeys.length === 0) {
    return primary;
  }
  const legacyItems = [];
  for (const legacyKey of spec.legacyStorageKeys) {
    const rawLegacy = readRawArray(legacyKey, storageImpl);
    if (testId === "evening" && rawLegacy.length > 0) {
      legacyItems.push(
        ...extractTestEntriesFromWellness("evening", rawLegacy).map((item) => ({
          ...item,
          source: "legacy",
        }))
      );
    } else {
      legacyItems.push(...rawLegacy);
    }
  }
  if (legacyItems.length === 0) return primary;
  return mergeTestHistory(testId, primary, legacyItems, MAX_HISTORY_ITEMS);
}

/**
 * Synchronise l'historique d'un test spécifique depuis le snapshot Lakehouse et/ou Intervals.icu `/wellness`.
 * @param {keyof typeof TEST_HISTORY_SPECS} testId
 * @param {object} [options]
 */
export async function syncTestHistoryFromIntervals(
  testId,
  {
    storageImpl = null,
    fetchImpl = globalThis.fetch,
    navigatorImpl = typeof navigator !== "undefined" ? navigator : null,
    days = DEFAULT_HISTORY_DAYS,
    now = new Date(),
    bundleDaily = null,
    localConfigKey = undefined,
    bridge = null,
  } = {}
) {
  const spec = TEST_HISTORY_SPECS[testId];
  if (!spec) {
    return { ok: false, skipped: true, offline: false, imported: 0, entries: [], message: `Test inconnu : ${String(testId)}` };
  }

  let local = readTestHistory(testId, storageImpl);
  let snapshotImported = 0;

  if (Array.isArray(bundleDaily) && bundleDaily.length > 0) {
    const fromBundle = extractTestEntriesFromWellness(testId, bundleDaily);
    if (fromBundle.length > 0) {
      snapshotImported = fromBundle.length;
      local = mergeTestHistory(testId, local, fromBundle, MAX_HISTORY_ITEMS);
      writeRawArray(spec.storageKey, local, MAX_HISTORY_ITEMS, storageImpl);
    }
  }

  const creds = resolveTestIntervalsCredentials({
    localConfigKey: localConfigKey !== undefined ? localConfigKey : spec.localConfigKey,
    storageImpl,
  });

  if (!creds.configured || typeof fetchImpl !== "function") {
    return {
      ok: false,
      skipped: true,
      offline: false,
      imported: snapshotImported,
      entries: local,
      message: "Intervals.icu non configuré (historique local).",
    };
  }

  if (navigatorImpl && navigatorImpl.onLine === false) {
    return {
      ok: false,
      skipped: true,
      offline: true,
      imported: snapshotImported,
      entries: local,
      message: "Hors-ligne : historique local affiché.",
    };
  }

  const newest = todayLocalIso(now);
  const oldestDate = new Date(now.getTime() - Math.max(14, Number(days) || DEFAULT_HISTORY_DAYS) * 86_400_000);
  const oldest = todayLocalIso(oldestDate);

  try {
    const records = await fetchWellness({
      oldest,
      newest,
      athleteId: creds.athleteId,
      apiKey: creds.apiKey,
      storageImpl,
      fetchImpl,
      maxRetries: 1,
    });
    const remote = extractTestEntriesFromWellness(testId, records);
    const intervalsEntries = writeIntervalsCacheForTest(testId, remote, storageImpl, { mergeWithExisting: true });
    const merged = mergeTestHistory(testId, local, remote, MAX_HISTORY_ITEMS);
    writeRawArray(spec.storageKey, merged, MAX_HISTORY_ITEMS, storageImpl);

    if (testId === "hrv" && intervalsEntries.length > 0) {
      const snaEval = computeHrvSnaFlag(intervalsEntries);
      if (snaEval) {
        updateReadinessFlags({ sna: snaEval.flag }, storageImpl, { source: "direct" });
      }
    }

    if (remote.length > 0 && bridge && typeof bridge.notifyLedgerUpdated === "function") {
      try {
        bridge.notifyLedgerUpdated({ sourceModule: `intervals-sync:${testId}`, imported: remote.length });
      } catch {
        // Best-effort
      }
    }

    return {
      ok: true,
      skipped: false,
      offline: false,
      imported: remote.length,
      entries: merged,
      intervalsEntries,
      message:
        remote.length > 0
          ? `Historique Intervals.icu synchronisé (${remote.length} mesure${remote.length > 1 ? "s" : ""}).`
          : `Intervals.icu connecté (aucune mesure ${spec.label} sur la période).`,
    };
  } catch {
    return {
      ok: false,
      skipped: false,
      offline: false,
      imported: snapshotImported,
      entries: local,
      message: "Historique Intervals.icu indisponible (local affiché).",
    };
  }
}

/**
 * Synchronise en un seul appel `/wellness` tous les tests Sport Hub (CMJ, Handgrip, WBLT, Neuro, BOLT, T6-T7).
 */
export async function syncAllTestHistoriesFromIntervals({
  storageImpl = null,
  fetchImpl = globalThis.fetch,
  navigatorImpl = typeof navigator !== "undefined" ? navigator : null,
  days = DEFAULT_HISTORY_DAYS,
  now = new Date(),
  bundleDaily = null,
  bridge = null,
} = {}) {
  const testIds = /** @type {Array<keyof typeof TEST_HISTORY_SPECS>} */ (Object.keys(TEST_HISTORY_SPECS));
  /** @type {Record<string, { imported: number, count: number }>} */
  const byTest = {};
  let totalImported = 0;

  // 1. Enrichissement immédiat depuis le snapshot Lakehouse si présent
  if (Array.isArray(bundleDaily) && bundleDaily.length > 0) {
    for (const id of testIds) {
      const spec = TEST_HISTORY_SPECS[id];
      const local = readTestHistory(id, storageImpl);
      const fromBundle = extractTestEntriesFromWellness(id, bundleDaily);
      if (fromBundle.length > 0) {
        const merged = mergeTestHistory(id, local, fromBundle, MAX_HISTORY_ITEMS);
        writeRawArray(spec.storageKey, merged, MAX_HISTORY_ITEMS, storageImpl);
        byTest[id] = { imported: fromBundle.length, count: merged.length };
        totalImported += fromBundle.length;
      } else {
        byTest[id] = { imported: 0, count: local.length };
      }
    }
  } else {
    for (const id of testIds) {
      byTest[id] = { imported: 0, count: readTestHistory(id, storageImpl).length };
    }
  }

  // Résolution des identifiants (vault / flat keys ou première config locale trouvée)
  let creds = resolveTestIntervalsCredentials({ storageImpl });
  if (!creds.configured) {
    for (const id of testIds) {
      const candidate = resolveTestIntervalsCredentials({
        localConfigKey: TEST_HISTORY_SPECS[id].localConfigKey,
        storageImpl,
      });
      if (candidate.configured) {
        creds = candidate;
        break;
      }
    }
  }

  if (!creds.configured || typeof fetchImpl !== "function") {
    return {
      ok: false,
      skipped: true,
      offline: false,
      totalImported,
      byTest,
      message: "Intervals.icu non configuré (historique local).",
    };
  }

  if (navigatorImpl && navigatorImpl.onLine === false) {
    return {
      ok: false,
      skipped: true,
      offline: true,
      totalImported,
      byTest,
      message: "Hors-ligne : historique local affiché.",
    };
  }

  const newest = todayLocalIso(now);
  const oldestDate = new Date(now.getTime() - Math.max(14, Number(days) || DEFAULT_HISTORY_DAYS) * 86_400_000);
  const oldest = todayLocalIso(oldestDate);

  try {
    const records = await fetchWellness({
      oldest,
      newest,
      athleteId: creds.athleteId,
      apiKey: creds.apiKey,
      storageImpl,
      fetchImpl,
      maxRetries: 1,
    });

    totalImported = 0;
    for (const id of testIds) {
      const spec = TEST_HISTORY_SPECS[id];
      const local = readTestHistory(id, storageImpl);
      const remote = extractTestEntriesFromWellness(id, records);
      const intervalsEntries = writeIntervalsCacheForTest(id, remote, storageImpl, { mergeWithExisting: true });
      const merged = mergeTestHistory(id, local, remote, MAX_HISTORY_ITEMS);
      writeRawArray(spec.storageKey, merged, MAX_HISTORY_ITEMS, storageImpl);
      if (id === "hrv" && intervalsEntries.length > 0) {
        const snaEval = computeHrvSnaFlag(intervalsEntries);
        if (snaEval) {
          updateReadinessFlags({ sna: snaEval.flag }, storageImpl, { source: "direct" });
        }
      }
      byTest[id] = { imported: remote.length, count: intervalsEntries.length };
      totalImported += remote.length;
    }

    if (totalImported > 0 && bridge && typeof bridge.notifyLedgerUpdated === "function") {
      try {
        bridge.notifyLedgerUpdated({ sourceModule: "intervals-sync:all", imported: totalImported });
      } catch {
        // Best-effort
      }
    }

    return {
      ok: true,
      skipped: false,
      offline: false,
      totalImported,
      byTest,
      message:
        totalImported > 0
          ? `Intervals.icu synchronisé (${totalImported} mesure${totalImported > 1 ? "s" : ""} fusionnée${totalImported > 1 ? "s" : ""}).`
          : "Intervals.icu connecté (aucune mesure de test sur la période).",
    };
  } catch {
    return {
      ok: false,
      skipped: false,
      offline: false,
      totalImported,
      byTest,
      message: "Historique Intervals.icu indisponible (local affiché).",
    };
  }
}
