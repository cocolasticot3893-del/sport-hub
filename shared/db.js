/**
 * Couche IndexedDB unifiée (`sport_hub_db_v2`) pour Sport Hub (Lot 0).
 * 7 stores structurés, repli mémoire Node.js, migration legacy non destructive
 * et garde-fou `QuotaExceededError` sur `glycolab30_state_v1`.
 */

import { cloneSafeJsonValue, safeJsonParse } from "./dom.js";

export const SPORT_HUB_DB_NAME = "sport_hub_db_v2";
export const SPORT_HUB_DB_VERSION = 2;

export const SPORT_HUB_STORES = Object.freeze([
  "lakehouse_snapshots",
  "timeseries_cgm_bio",
  "field_tests_history",
  "programs_and_sessions",
  "catalogs_custom",
  "debrief_media_queue",
  "unified_outbox",
]);

export const PROTECTED_LOCALSTORAGE_KEYS = Object.freeze([
  "GLOBAL_ATHLETE_VAULT_V1",
  "INTERVALS_ATHLETE_ID",
  "INTERVALS_API_KEY",
  "GEMINI_API_KEY",
  "LLM_MODEL",
  "ECOSYSTEM_ACTIVITY_LEDGER_V1",
]);

/**
 * Table de correspondance des clés historiques `localStorage` vers les stores `sport_hub_db_v2`.
 */
export const LEGACY_KEY_MAPPINGS = Object.freeze([
  {
    legacyKey: "glycolab30_state_v1",
    store: "timeseries_cgm_bio",
    recordId: "glycolab30_state_v1",
    kind: "single",
  },
  {
    legacyKey: "cmj_telemetry_sessions_v2",
    fallbackLegacyKey: "cmj_telemetry_sessions_v1",
    store: "field_tests_history",
    recordId: "cmj_telemetry_sessions",
    kind: "single",
  },
  {
    legacyKey: ["handgrip", "hist", "v1"].join("_"),
    store: "field_tests_history",
    recordId: "handgrip_hist_v1",
    kind: "single",
  },
  {
    legacyKey: "handgrip_queue_v1",
    store: "field_tests_history",
    recordId: "handgrip_queue_v1",
    kind: "single",
  },
  {
    legacyKey: "neuro_history",
    store: "field_tests_history",
    recordId: "neuro_history",
    kind: "single",
  },
  {
    legacyKey: "wblt_logs",
    store: "field_tests_history",
    recordId: "wblt_logs",
    kind: "single",
  },
  {
    legacyKey: "t6t7_logs",
    store: "field_tests_history",
    recordId: "t6t7_logs",
    kind: "single",
  },
  {
    legacyKey: "WEBRECOVERY_HISTORY_V1",
    store: "programs_and_sessions",
    recordId: "webrecovery_history_v1",
    kind: "single",
  },
  {
    legacyKey: "WEBMENTAL_STATE_V1",
    store: "programs_and_sessions",
    recordId: "webmental_state_v1",
    kind: "single",
  },
  {
    legacyKey: "WEBPLANNER_DB_FALLBACK_V1",
    store: "programs_and_sessions",
    recordId: "webplanner_db_fallback_v1",
    kind: "single",
  },
  {
    legacyKey: "tabata_pro_custom_v2",
    store: "catalogs_custom",
    recordId: "tabata_pro_custom_v2",
    kind: "single",
  },
  {
    legacyKey: "WEBSTRENGTH_USER_EXERCISES_V1",
    store: "catalogs_custom",
    recordId: "webstrength_user_exercises_v1",
    kind: "single",
  },
  {
    legacyKey: "APP_OUTBOX_FALLBACK_V1",
    store: "unified_outbox",
    sourceTag: "shared_app",
    kind: "outbox",
  },
  {
    legacyKey: "WEBBREATH_OUTBOX_FALLBACK_V1",
    store: "unified_outbox",
    sourceTag: "webbreath",
    kind: "outbox",
  },
  {
    legacyKey: "WEBSTRENGTH_OUTBOX_FALLBACK_V1",
    store: "unified_outbox",
    sourceTag: "webstrength",
    kind: "outbox",
  },
]);

function assertValidStore(storeName) {
  if (!SPORT_HUB_STORES.includes(storeName)) {
    throw new Error(`Store IndexedDB Sport Hub inconnu : ${String(storeName)}`);
  }
}

function getDefaultIndexedDb() {
  try {
    const idb = globalThis?.indexedDB;
    if (idb && typeof idb.open === "function") {
      return idb;
    }
  } catch {
    // Environnement sans IndexedDB
  }
  return null;
}

function getDefaultLocalStorage() {
  try {
    if (
      typeof window === "undefined" &&
      typeof process !== "undefined" &&
      Boolean(process.versions?.node)
    ) {
      const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
      const hasStorageFileFlag =
        Array.isArray(process.execArgv) &&
        process.execArgv.some((arg) => arg.startsWith("--localstorage-file"));
      if (desc && typeof desc.get === "function" && !hasStorageFileFlag) {
        return null;
      }
    }
    const ls = globalThis?.localStorage;
    if (ls && typeof ls.getItem === "function" && typeof ls.setItem === "function") {
      return ls;
    }
  } catch {
    // localStorage inaccessible
  }
  return null;
}

/**
 * Détecte une erreur de dépassement de quota `localStorage` sur tous les moteurs navigateur.
 * @param {unknown} err
 * @returns {boolean}
 */
export function isQuotaExceededError(err) {
  if (!err || typeof err !== "object") return false;
  const e = /** @type {{ name?: string, code?: number, message?: string }} */ (err);
  return (
    e.name === "QuotaExceededError" ||
    e.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    e.code === 22 ||
    e.code === 1014 ||
    /quota/i.test(String(e.message ?? ""))
  );
}

/**
 * Crée une instance de base de données `sport_hub_db_v2` (IndexedDB native ou repli mémoire).
 * @param {{ idb?: IDBFactory | null, dbName?: string, dbVersion?: number }} [options]
 */
export function createSportHubDb({
  idb = undefined,
  dbName = SPORT_HUB_DB_NAME,
  dbVersion = SPORT_HUB_DB_VERSION,
} = {}) {
  const effectiveIdb = idb === undefined ? getDefaultIndexedDb() : idb;
  /** @type {Map<string, Map<string, Record<string, unknown>>>} */
  const memoryStores = new Map(SPORT_HUB_STORES.map((s) => [s, new Map()]));
  /** @type {Promise<IDBDatabase> | null} */
  let dbPromise = null;

  function openNativeDb() {
    if (!effectiveIdb) {
      return Promise.reject(new Error("IndexedDB indisponible"));
    }
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      let req;
      try {
        req = effectiveIdb.open(dbName, dbVersion);
      } catch (err) {
        dbPromise = null;
        reject(err);
        return;
      }

      req.onupgradeneeded = () => {
        const db = req.result;
        for (const storeName of SPORT_HUB_STORES) {
          if (!db.objectStoreNames.contains(storeName)) {
            db.createObjectStore(storeName, { keyPath: "id" });
          }
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error(`Échec ouverture IndexedDB ${dbName}`));
      };

      req.onblocked = () => {
        dbPromise = null;
        reject(new Error(`Ouverture IndexedDB ${dbName} bloquée`));
      };
    });

    return dbPromise;
  }

  async function withStore(storeName, mode, idbOp, memOp) {
    assertValidStore(storeName);
    if (!effectiveIdb) {
      return memOp(memoryStores.get(storeName));
    }
    try {
      const db = await openNativeDb();
      return await idbOp(db);
    } catch {
      return memOp(memoryStores.get(storeName));
    }
  }

  /**
   * Insère ou remplace un enregistrement muni d'une clé primaire `id` non vide.
   * @param {string} storeName
   * @param {Record<string, unknown>} record
   */
  async function putRecord(storeName, record) {
    assertValidStore(storeName);
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error("L'enregistrement IndexedDB doit être un objet.");
    }
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id) {
      throw new Error(`L'enregistrement du store ${storeName} doit posséder un champ 'id' non vide.`);
    }
    const safeRecord = {
      ...cloneSafeJsonValue(record),
      id,
      updatedAt:
        typeof record.updatedAt === "string" && record.updatedAt
          ? record.updatedAt
          : new Date().toISOString(),
    };

    await withStore(
      storeName,
      "readwrite",
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          tx.objectStore(storeName).put(safeRecord);
          tx.oncomplete = () => resolve(safeRecord);
          tx.onerror = () => reject(tx.error || new Error(`Échec put sur ${storeName}`));
          tx.onabort = () => reject(tx.error || new Error(`Transaction annulée sur ${storeName}`));
        }),
      (mem) => {
        mem.set(id, structuredClone(safeRecord));
        return safeRecord;
      }
    );

    return safeRecord;
  }

  /**
   * Lit un enregistrement par son `id` (`null` si absent).
   * @param {string} storeName
   * @param {string} id
   * @returns {Promise<Record<string, unknown> | null>}
   */
  async function getRecord(storeName, id) {
    assertValidStore(storeName);
    const cleanId = typeof id === "string" ? id.trim() : "";
    if (!cleanId) return null;

    return withStore(
      storeName,
      "readonly",
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, "readonly");
          const req = tx.objectStore(storeName).get(cleanId);
          req.onsuccess = () =>
            resolve(req.result ? cloneSafeJsonValue(req.result) : null);
          req.onerror = () => reject(req.error || new Error(`Échec get sur ${storeName}`));
        }),
      (mem) => {
        const hit = mem.get(cleanId);
        return hit ? structuredClone(hit) : null;
      }
    );
  }

  /**
   * Retourne tous les enregistrements d'un store.
   * @param {string} storeName
   * @returns {Promise<Array<Record<string, unknown>>>}
   */
  async function getAllRecords(storeName) {
    assertValidStore(storeName);
    return withStore(
      storeName,
      "readonly",
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, "readonly");
          const req = tx.objectStore(storeName).getAll();
          req.onsuccess = () =>
            resolve(
              Array.isArray(req.result)
                ? req.result.map((item) => cloneSafeJsonValue(item))
                : []
            );
          req.onerror = () => reject(req.error || new Error(`Échec getAll sur ${storeName}`));
        }),
      (mem) => Array.from(mem.values(), (v) => structuredClone(v))
    );
  }

  /**
   * Supprime un enregistrement par `id`.
   * @param {string} storeName
   * @param {string} id
   * @returns {Promise<boolean>}
   */
  async function deleteRecord(storeName, id) {
    assertValidStore(storeName);
    const cleanId = typeof id === "string" ? id.trim() : "";
    if (!cleanId) return false;

    return withStore(
      storeName,
      "readwrite",
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          tx.objectStore(storeName).delete(cleanId);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error || new Error(`Échec delete sur ${storeName}`));
        }),
      (mem) => mem.delete(cleanId)
    );
  }

  /**
   * Compte les enregistrements d'un store.
   * @param {string} storeName
   * @returns {Promise<number>}
   */
  async function countRecords(storeName) {
    assertValidStore(storeName);
    return withStore(
      storeName,
      "readonly",
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, "readonly");
          const req = tx.objectStore(storeName).count();
          req.onsuccess = () => resolve(Number(req.result) || 0);
          req.onerror = () => reject(req.error || new Error(`Échec count sur ${storeName}`));
        }),
      (mem) => mem.size
    );
  }

  /**
   * Vide un store spécifique.
   * @param {string} storeName
   */
  async function clearStore(storeName) {
    assertValidStore(storeName);
    await withStore(
      storeName,
      "readwrite",
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          tx.objectStore(storeName).clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error || new Error(`Échec clear sur ${storeName}`));
        }),
      (mem) => {
        mem.clear();
      }
    );
  }

  function close() {
    if (dbPromise) {
      dbPromise.then((db) => db.close()).catch(() => {});
      dbPromise = null;
    }
  }

  return {
    DB_NAME: dbName,
    DB_VERSION: dbVersion,
    STORES: SPORT_HUB_STORES,
    isNativeIdb: Boolean(effectiveIdb),
    putRecord,
    getRecord,
    getAllRecords,
    deleteRecord,
    countRecords,
    clearStore,
    close,
  };
}

const defaultSportHubDb = createSportHubDb();

export function getSportHubDb() {
  return defaultSportHubDb;
}

/** Migre idempotemment et sans suppression les clés `localStorage` historiques vers `sport_hub_db_v2`. */
export async function migrateLegacyStorage({
  storage = undefined,
  idb = undefined,
  db = null,
} = {}) {
  const effectiveStorage = storage === undefined ? getDefaultLocalStorage() : storage;
  const targetDb = db || (idb !== undefined ? createSportHubDb({ idb }) : defaultSportHubDb);

  /** @type {string[]} */
  const migratedKeys = [];
  /** @type {Array<{ key: string, reason: string }>} */
  const skippedKeys = [];
  let recordsWritten = 0;

  if (!effectiveStorage || typeof effectiveStorage.getItem !== "function") {
    return {
      db: targetDb,
      migratedKeys,
      skippedKeys,
      recordsWritten,
    };
  }

  for (const mapping of LEGACY_KEY_MAPPINGS) {
    let sourceKey = mapping.legacyKey;
    let raw = null;
    try {
      raw = effectiveStorage.getItem(sourceKey);
      if ((raw === null || raw === "") && mapping.fallbackLegacyKey) {
        const fbRaw = effectiveStorage.getItem(mapping.fallbackLegacyKey);
        if (fbRaw !== null && fbRaw !== "") {
          sourceKey = mapping.fallbackLegacyKey;
          raw = fbRaw;
        }
      }
    } catch {
      skippedKeys.push({ key: sourceKey, reason: "storage_read_error" });
      continue;
    }

    if (raw === null || raw === "") {
      continue;
    }

    let parsed;
    try {
      parsed = safeJsonParse(raw);
    } catch {
      skippedKeys.push({ key: sourceKey, reason: "invalid_or_unsafe_json" });
      continue;
    }

    if (mapping.kind === "outbox") {
      if (!Array.isArray(parsed)) {
        skippedKeys.push({ key: sourceKey, reason: "expected_array" });
        continue;
      }
      let outboxItemWritten = 0;
      for (let idx = 0; idx < parsed.length; idx += 1) {
        const item = parsed[idx];
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const extId =
          typeof item.external_id === "string" && item.external_id.trim()
            ? item.external_id.trim()
            : `legacy_${idx}`;
        const deterministicId = `outbox:${mapping.sourceTag}:${extId}`;
        await targetDb.putRecord(mapping.store, {
          id: deterministicId,
          source: mapping.sourceTag,
          legacyKey: sourceKey,
          external_id: extId,
          payload: item.payload ?? item,
          attempts: Number(item.attempts) || 0,
          lastError: item.lastError ?? null,
          createdAt:
            typeof item.createdAt === "string" && item.createdAt
              ? item.createdAt
              : new Date().toISOString(),
        });
        recordsWritten += 1;
        outboxItemWritten += 1;
      }
      if (outboxItemWritten > 0) {
        migratedKeys.push(sourceKey);
      }
      continue;
    }

    await targetDb.putRecord(mapping.store, {
      id: mapping.recordId,
      legacyKey: sourceKey,
      data: parsed,
    });
    migratedKeys.push(sourceKey);
    recordsWritten += 1;
  }

  return {
    db: targetDb,
    migratedKeys,
    skippedKeys,
    recordsWritten,
  };
}

/** Double-écrit `glycolab30_state_v1` dans `sport_hub_db_v2` et `localStorage` avec garde-fou `QuotaExceededError`. */
export async function saveGlycoStateWithQuotaGuard(
  state,
  { storage = undefined, db = null } = {}
) {
  const effectiveStorage = storage === undefined ? getDefaultLocalStorage() : storage;
  const targetDb = db || defaultSportHubDb;
  const safeState = cloneSafeJsonValue(state);

  let persistedInIdb = false;
  let persistedInLocalStorage = false;
  let quotaExceeded = false;

  try {
    await targetDb.putRecord("timeseries_cgm_bio", {
      id: "glycolab30_state_v1",
      legacyKey: "glycolab30_state_v1",
      data: safeState,
    });
    persistedInIdb = true;
  } catch {
    persistedInIdb = false;
  }

  if (effectiveStorage && typeof effectiveStorage.setItem === "function") {
    try {
      effectiveStorage.setItem("glycolab30_state_v1", JSON.stringify(safeState));
      persistedInLocalStorage = true;
    } catch (err) {
      if (isQuotaExceededError(err)) {
        quotaExceeded = true;
      } else {
        throw err;
      }
    }
  }

  return {
    persistedInIdb,
    persistedInLocalStorage,
    quotaExceeded,
  };
}

/**
 * Lit l'état GlycoLab 30 depuis `sport_hub_db_v2` en priorité, avec repli sur `localStorage`.
 * @param {{
 *   storage?: Pick<Storage, "getItem"> | null,
 *   db?: ReturnType<typeof createSportHubDb> | null
 * }} [options]
 * @returns {Promise<Record<string, unknown> | null>}
 */
export async function loadGlycoStateAsync({ storage = undefined, db = null } = {}) {
  const effectiveStorage = storage === undefined ? getDefaultLocalStorage() : storage;
  const targetDb = db || defaultSportHubDb;

  try {
    const rec = await targetDb.getRecord("timeseries_cgm_bio", "glycolab30_state_v1");
    if (rec && rec.data && typeof rec.data === "object" && !Array.isArray(rec.data)) {
      return /** @type {Record<string, unknown>} */ (rec.data);
    }
  } catch {
    // Repli sur localStorage
  }

  if (effectiveStorage && typeof effectiveStorage.getItem === "function") {
    try {
      const raw = effectiveStorage.getItem("glycolab30_state_v1");
      if (raw) {
        return safeJsonParse(raw, null);
      }
    } catch {
      return null;
    }
  }

  return null;
}
