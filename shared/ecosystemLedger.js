/**
 * Registre partagé inter-PWA (`ECOSYSTEM_ACTIVITY_LEDGER_V1`, < 4 Ko).
 * Centralisé dans `sport-hub/shared/` avec notification temps réel vers l'App Shell via `hubBridge.js`.
 */

import { getHubBridge } from "./hubBridge.js";

export const ECOSYSTEM_LEDGER_KEY = "ECOSYSTEM_ACTIVITY_LEDGER_V1";
export const ECOSYSTEM_LEDGER_SCHEMA_VERSION = 1;

const VALID_FLAGS = new Set(["GREEN", "AMBER", "RED"]);

export const INTERFERENCE_WINDOWS_H = Object.freeze({
  KBOX_TO_CWI: 6,
  KBOX_TO_KEY_OR_RUN: 30,
  ENV_TO_CWI: 4,
  CWI_TO_KBOX_OR_SPRINT: 1.5,
  RMT_TO_KEY: 2,
});

function getSafeStorage(storageImpl) {
  if (storageImpl && typeof storageImpl.getItem === "function") {
    return storageImpl;
  }
  try {
    if (typeof globalThis !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // localStorage indisponible
  }
  return null;
}

function toFiniteOrNull(val) {
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

function getLocalDateKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function normalizeFlag(val) {
  if (typeof val !== "string") return null;
  const up = val.trim().toUpperCase();
  return VALID_FLAGS.has(up) ? up : null;
}

function normalizeReadinessMetaEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return null;
  }
  const source =
    entry.source === "direct" || entry.source === "estimated"
      ? entry.source
      : null;
  const date =
    typeof entry.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.date)
      ? entry.date
      : null;
  if (!source || !date) return null;
  return { source, date };
}

function createEmptyLedger() {
  return {
    schemaVersion: ECOSYSTEM_LEDGER_SCHEMA_VERSION,
    readinessFlags: {
      sna: null,
      snc: null,
      tendon: null,
      updatedAt: null,
    },
    readinessMeta: {
      sna: null,
      snc: null,
      tendon: null,
    },
    interferenceTimestamps: {
      lastKbox: null,
      lastKeyRide: null,
      lastCwi: null,
      lastRmt: null,
      lastEnv: null,
    },
    quinzaineState: null,
    eveningCheckin: null,
  };
}

function normalizeEveningCheckin(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const date =
    typeof raw.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.date)
      ? raw.date
      : null;
  if (!date) return null;
  const out = {
    date,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
  };
  const numFields = [
    "eveningSrpe",
    "muscularStress",
    "physicalCap",
    "cogHours",
    "mentalDemand",
    "cogLoadUA",
    "frustrationTilt",
    "overallStress",
    "emotionalBalance",
    "fuelingRecov",
    "sleepHygiene",
  ];
  for (const field of numFields) {
    const val = toFiniteOrNull(raw[field]);
    if (val !== null) out[field] = val;
  }
  return out;
}

function normalizeLedger(raw) {
  const base = createEmptyLedger();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return base;
  }
  const rf = raw.readinessFlags;
  if (rf && typeof rf === "object") {
    base.readinessFlags = {
      sna: normalizeFlag(rf.sna),
      snc: normalizeFlag(rf.snc),
      tendon: normalizeFlag(rf.tendon),
      updatedAt: typeof rf.updatedAt === "string" ? rf.updatedAt : null,
    };
  }
  const rm = raw.readinessMeta;
  if (rm && typeof rm === "object" && !Array.isArray(rm)) {
    base.readinessMeta = {
      sna: normalizeReadinessMetaEntry(rm.sna),
      snc: normalizeReadinessMetaEntry(rm.snc),
      tendon: normalizeReadinessMetaEntry(rm.tendon),
    };
  }
  const ts = raw.interferenceTimestamps;
  if (ts && typeof ts === "object") {
    for (const k of ["lastKbox", "lastKeyRide", "lastCwi", "lastRmt", "lastEnv"]) {
      const entry = ts[k];
      if (entry && typeof entry === "object" && typeof entry.at === "string") {
        base.interferenceTimestamps[k] = { ...entry };
      }
    }
  }
  if (raw.quinzaineState && typeof raw.quinzaineState === "object") {
    base.quinzaineState = { ...raw.quinzaineState };
  }
  if (raw.eveningCheckin && typeof raw.eveningCheckin === "object") {
    base.eveningCheckin = normalizeEveningCheckin(raw.eveningCheckin);
  }
  return base;
}

function writeLedger(ledger, storageImpl, { notify = true } = {}) {
  const ls = getSafeStorage(storageImpl);
  if (ls) {
    try {
      ls.setItem(ECOSYSTEM_LEDGER_KEY, JSON.stringify(ledger));
    } catch {
      // Quota dépassé ou lecture seule
    }
  }
  if (!storageImpl && notify) {
    try {
      getHubBridge("ledger").notifyLedgerUpdated({
        readinessFlags: ledger.readinessFlags,
        readinessMeta: ledger.readinessMeta,
        eveningCheckin: ledger.eveningCheckin,
      });
    } catch {
      // Ignorer hors navigateur
    }
  }
  return ledger;
}

export function readEcosystemLedger(storageImpl = null) {
  const ls = getSafeStorage(storageImpl);
  if (!ls) return createEmptyLedger();
  try {
    const rawStr = ls.getItem(ECOSYSTEM_LEDGER_KEY);
    if (!rawStr) return createEmptyLedger();
    return normalizeLedger(JSON.parse(rawStr));
  } catch {
    return createEmptyLedger();
  }
}

export function updateReadinessFlags(
  partial = {},
  storageOrOptions = null,
  maybeOptions = null
) {
  let storageImpl = null;
  let options = {};
  if (storageOrOptions && typeof storageOrOptions === "object") {
    if (typeof storageOrOptions.getItem === "function") {
      storageImpl = storageOrOptions;
      if (maybeOptions && typeof maybeOptions === "object") {
        options = maybeOptions;
      }
    } else {
      options = storageOrOptions;
    }
  } else if (maybeOptions && typeof maybeOptions === "object") {
    options = maybeOptions;
  }

  const source = options?.source === "estimated" ? "estimated" : "direct";
  const todayLocal =
    typeof options?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(options.date)
      ? options.date
      : getLocalDateKey();

  const ledger = readEcosystemLedger(storageImpl);
  const nextFlags = { ...ledger.readinessFlags };
  const nextMeta = { ...ledger.readinessMeta };

  if (partial && typeof partial === "object") {
    if ("sna" in partial) {
      nextFlags.sna = normalizeFlag(partial.sna);
      nextMeta.sna = nextFlags.sna ? { source, date: todayLocal } : null;
    }
    for (const axis of ["snc", "tendon"]) {
      if (!(axis in partial)) continue;
      const existingMeta = nextMeta[axis];
      const hasDirectToday =
        existingMeta?.source === "direct" && existingMeta?.date === todayLocal;
      if (source === "estimated" && hasDirectToday) {
        continue;
      }
      nextFlags[axis] = normalizeFlag(partial[axis]);
      nextMeta[axis] = nextFlags[axis] ? { source, date: todayLocal } : null;
    }
  }

  nextFlags.updatedAt = new Date().toISOString();
  ledger.readinessFlags = nextFlags;
  ledger.readinessMeta = nextMeta;
  return writeLedger(ledger, storageImpl);
}

export function recordInterferenceEvent(type, meta = {}, storageImpl = null) {
  const keyMap = {
    kbox: "lastKbox",
    kbox_eccentric: "lastKbox",
    KBOX_HEAVY: "lastKbox",
    KBOX_ECCENTRIC: "lastKbox",
    keyRide: "lastKeyRide",
    KEY_RIDE: "lastKeyRide",
    cwi: "lastCwi",
    CWI: "lastCwi",
    CWI_COLD: "lastCwi",
    rmt: "lastRmt",
    rmt_heavy: "lastRmt",
    RMT_HEAVY: "lastRmt",
    RMT_K5_MAX: "lastRmt",
    RMT_ISOCAPNIC: "lastRmt",
    env: "lastEnv",
    core_heat: "lastEnv",
    CORE_HEAT: "lastEnv",
    HEAT_OR_HYPOXIA: "lastEnv",
  };
  const targetKey = keyMap[String(type ?? "")];
  const ledger = readEcosystemLedger(storageImpl);
  if (!targetKey) return ledger;

  const atIso =
    typeof meta?.at === "string" && Number.isFinite(Date.parse(meta.at))
      ? meta.at
      : new Date().toISOString();
  const cleanMeta = { at: atIso };
  if (meta && typeof meta === "object") {
    for (const [k, v] of Object.entries(meta)) {
      if (k === "at") continue;
      if (typeof v === "string") cleanMeta[k] = v;
      else if (typeof v === "number") {
        const fin = toFiniteOrNull(v);
        if (fin !== null) cleanMeta[k] = fin;
      }
    }
  }
  ledger.interferenceTimestamps[targetKey] = cleanMeta;
  return writeLedger(ledger, storageImpl);
}

export function updateQuinzaineState(quinzaineState = {}, storageImpl = null) {
  const ledger = readEcosystemLedger(storageImpl);
  ledger.quinzaineState = {
    ...(ledger.quinzaineState ?? {}),
    ...(quinzaineState && typeof quinzaineState === "object" ? quinzaineState : {}),
    updatedAt: new Date().toISOString(),
  };
  return writeLedger(ledger, storageImpl);
}

/**
 * Enregistre le résumé du Bilan du soir dans `ECOSYSTEM_ACTIVITY_LEDGER_V1`
 * sans jamais modifier ni écraser les drapeaux matinaux `readinessFlags` / `readinessMeta`.
 * @param {Record<string, unknown>} summary
 * @param {Storage | null} [storageImpl=null]
 */
export function recordEveningCheckin(summary = {}, storageImpl = null) {
  const ledger = readEcosystemLedger(storageImpl);
  const candidate = normalizeEveningCheckin({
    ...(summary && typeof summary === "object" ? summary : {}),
    date:
      typeof summary?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(summary.date)
        ? summary.date
        : getLocalDateKey(),
    updatedAt: new Date().toISOString(),
  });
  if (!candidate) return ledger;
  ledger.eveningCheckin = candidate;
  return writeLedger(ledger, storageImpl);
}

export function evaluateInterferenceLocks(timestamps = {}, nowMs = Date.now()) {
  const safeNow = toFiniteOrNull(nowMs) ?? Date.now();
  const ts = timestamps && typeof timestamps === "object" ? timestamps : {};
  const locks = [];

  const hoursSince = (entry) => {
    if (!entry || typeof entry.at !== "string") return null;
    const ms = Date.parse(entry.at);
    if (!Number.isFinite(ms)) return null;
    const diffH = (safeNow - ms) / 3600000;
    return diffH >= 0 ? diffH : null;
  };

  const hKbox = hoursSince(ts.lastKbox);
  if (hKbox !== null) {
    if (hKbox < INTERFERENCE_WINDOWS_H.KBOX_TO_CWI) {
      locks.push({
        rule: "KBOX_HEAVY_TO_CWI_COLD",
        blockedTarget: "CWI_COLD",
        remainingHours: Math.round((INTERFERENCE_WINDOWS_H.KBOX_TO_CWI - hKbox) * 100) / 100,
        fallbackMode: "Dive Reflex / KAATSU",
      });
    }
    if (hKbox < INTERFERENCE_WINDOWS_H.KBOX_TO_KEY_OR_RUN) {
      locks.push({
        rule: "KBOX_HEAVY_TO_KEY_OR_RUN",
        blockedTarget: "KEY_RIDE_OR_RUN",
        remainingHours: Math.round((INTERFERENCE_WINDOWS_H.KBOX_TO_KEY_OR_RUN - hKbox) * 100) / 100,
        fallbackMode: null,
      });
    }
  }

  const hEnv = hoursSince(ts.lastEnv);
  if (hEnv !== null && hEnv < INTERFERENCE_WINDOWS_H.ENV_TO_CWI) {
    locks.push({
      rule: "HEAT_OR_HYPOXIA_TO_CWI_COLD",
      blockedTarget: "CWI_COLD",
      remainingHours: Math.round((INTERFERENCE_WINDOWS_H.ENV_TO_CWI - hEnv) * 100) / 100,
      fallbackMode: null,
    });
  }

  const hCwi = hoursSince(ts.lastCwi);
  if (hCwi !== null && hCwi < INTERFERENCE_WINDOWS_H.CWI_TO_KBOX_OR_SPRINT) {
    locks.push({
      rule: "CWI_COLD_TO_KBOX_OR_SPRINT",
      blockedTarget: "KBOX_HEAVY_OR_SPRINT",
      remainingHours: Math.round((INTERFERENCE_WINDOWS_H.CWI_TO_KBOX_OR_SPRINT - hCwi) * 100) / 100,
      fallbackMode: null,
    });
  }

  const hRmt = hoursSince(ts.lastRmt);
  if (hRmt !== null && hRmt < INTERFERENCE_WINDOWS_H.RMT_TO_KEY) {
    locks.push({
      rule: "RMT_K5_MAX_TO_KEY_RIDE",
      blockedTarget: "KEY_RIDE",
      remainingHours: Math.round((INTERFERENCE_WINDOWS_H.RMT_TO_KEY - hRmt) * 100) / 100,
      fallbackMode: "PAP 10 min",
    });
  }

  return locks;
}

export function getActiveInterferenceLocks(nowMs = Date.now(), storageImpl = null) {
  const ledger = readEcosystemLedger(storageImpl);
  return evaluateInterferenceLocks(ledger.interferenceTimestamps, nowMs);
}

/**
 * Importe et normalise un registre `ECOSYSTEM_ACTIVITY_LEDGER_V1` complet.
 * @param {unknown} rawLedger
 * @param {Storage | null} [storageImpl=null]
 * @param {{ notify?: boolean }} [options]
 */
export function importEcosystemLedger(rawLedger, storageImpl = null, options = {}) {
  if (!rawLedger || typeof rawLedger !== "object" || Array.isArray(rawLedger)) {
    throw new Error("ECOSYSTEM_ACTIVITY_LEDGER_V1 invalide : objet attendu.");
  }
  const normalized = normalizeLedger(rawLedger);
  return writeLedger(normalized, storageImpl, options);
}
