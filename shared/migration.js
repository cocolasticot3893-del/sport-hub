/**
 * Export / Import JSON de migration Sport Hub (`GLOBAL_ATHLETE_VAULT_V1` + `ECOSYSTEM_ACTIVITY_LEDGER_V1`).
 * Défense anti prototype-pollution stricte : rejette récursivement `__proto__`, `constructor`, `prototype`.
 * Zéro dépendance externe — compatible navigateur et Node.js ESM.
 */

import {
  VAULT_KEY,
  DEFAULT_SECRET_KEYS,
  loadVault,
  saveVault,
} from "./vault.js";
import {
  ECOSYSTEM_LEDGER_KEY,
  readEcosystemLedger,
  importEcosystemLedger,
} from "./ecosystemLedger.js";
import { getHubBridge } from "./hubBridge.js";

export const MIGRATION_SCHEMA_VERSION = "sport-hub-migration-v1";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_IMPORT_JSON_CHARS = 512 * 1024;
const MAX_JSON_DEPTH = 64;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isApiKeyOrSecretField(key) {
  if (DEFAULT_SECRET_KEYS.includes(key)) return true;
  return /(_API_KEY|_SECRET|_TOKEN|_PASSWORD)$/i.test(key);
}

/**
 * Valide récursivement une valeur JSON contre la pollution de prototype
 * et retourne un clone sûr. Lève une erreur dès qu'une clé interdite
 * (`__proto__`, `constructor`, `prototype`) est rencontrée.
 * @template T
 * @param {T} value
 * @param {number} [depth=0]
 * @param {string} [path="$"]
 * @returns {T}
 */
export function validateAndCloneSafeJson(value, depth = 0, path = "$") {
  if (depth > MAX_JSON_DEPTH) {
    throw new Error(`Profondeur JSON excessive (${path}).`);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return /** @type {T} */ (
      value.map((item, idx) =>
        validateAndCloneSafeJson(item, depth + 1, `${path}[${idx}]`)
      )
    );
  }
  const clean = {};
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(
        `Clé interdite détectée (${key}) dans ${path} — import rejeté.`
      );
    }
    const propVal = /** @type {Record<string, unknown>} */ (value)[key];
    Object.defineProperty(clean, key, {
      value: validateAndCloneSafeJson(propVal, depth + 1, `${path}.${key}`),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return /** @type {T} */ (clean);
}

/**
 * Construit l'objet de sauvegarde de migration (`GLOBAL_ATHLETE_VAULT_V1` + `ECOSYSTEM_ACTIVITY_LEDGER_V1`).
 * Si `includeApiKeys` est faux (défaut), purge/omet les clés API et secrets du vault exporté.
 * @param {object} [options]
 * @param {boolean} [options.includeApiKeys=false]
 * @param {Storage | null} [options.storageImpl=null]
 */
export function buildMigrationBackup({
  includeApiKeys = false,
  storageImpl = null,
} = {}) {
  const safeVault = validateAndCloneSafeJson(loadVault(storageImpl));

  if (!includeApiKeys) {
    for (const key of Object.keys(safeVault)) {
      if (isApiKeyOrSecretField(key)) {
        delete safeVault[key];
      }
    }
  }

  const safeLedger = validateAndCloneSafeJson(readEcosystemLedger(storageImpl));

  return {
    schema: MIGRATION_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    includeApiKeys: Boolean(includeApiKeys),
    [VAULT_KEY]: safeVault,
    [ECOSYSTEM_LEDGER_KEY]: safeLedger,
  };
}

/**
 * Sérialise la sauvegarde de migration au format JSON indenté.
 * @param {object} [options]
 * @param {boolean} [options.includeApiKeys=false]
 * @param {Storage | null} [options.storageImpl=null]
 * @returns {string}
 */
export function exportMigrationBackupJson(options = {}) {
  return JSON.stringify(buildMigrationBackup(options), null, 2);
}

/**
 * Valide et importe une sauvegarde JSON de migration dans `localStorage`,
 * puis diffuse les mises à jour via `hubBridge.js`.
 * @param {string} jsonText
 * @param {object} [options]
 * @param {Storage | null} [options.storageImpl=null]
 * @param {{ notifyVaultUpdated?: Function, notifyLedgerUpdated?: Function } | null} [options.bridge=null]
 */
export function importMigrationBackup(
  jsonText,
  { storageImpl = null, bridge = null } = {}
) {
  if (typeof jsonText !== "string" || jsonText.trim().length === 0) {
    throw new Error("Le fichier JSON de sauvegarde est vide.");
  }
  if (jsonText.length > MAX_IMPORT_JSON_CHARS) {
    throw new Error(
      `Le fichier JSON dépasse la taille maximale autorisée (${MAX_IMPORT_JSON_CHARS} caractères).`
    );
  }

  let parsedRaw;
  try {
    parsedRaw = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`JSON de sauvegarde invalide : ${err.message}`);
  }

  if (!isPlainObject(parsedRaw)) {
    throw new Error("La sauvegarde JSON doit être un objet JSON valide.");
  }

  const clean = validateAndCloneSafeJson(parsedRaw);

  const hasVault = VAULT_KEY in clean;
  const hasLedger = ECOSYSTEM_LEDGER_KEY in clean;

  if (!hasVault && !hasLedger) {
    throw new Error(
      `Format non reconnu : ${VAULT_KEY} et/ou ${ECOSYSTEM_LEDGER_KEY} manquant(s).`
    );
  }

  if (hasVault && !isPlainObject(clean[VAULT_KEY])) {
    throw new Error(`${VAULT_KEY} doit être un objet JSON valide.`);
  }
  if (hasLedger && !isPlainObject(clean[ECOSYSTEM_LEDGER_KEY])) {
    throw new Error(`${ECOSYSTEM_LEDGER_KEY} doit être un objet JSON valide.`);
  }

  let savedVault = null;
  let savedLedger = null;

  if (hasVault) {
    savedVault = saveVault(clean[VAULT_KEY], storageImpl);
  }
  if (hasLedger) {
    savedLedger = importEcosystemLedger(clean[ECOSYSTEM_LEDGER_KEY], storageImpl, {
      notify: false,
    });
  }

  const activeBridge =
    bridge ?? (!storageImpl ? getHubBridge("shell-migration") : null);

  if (activeBridge) {
    if (hasVault && typeof activeBridge.notifyVaultUpdated === "function") {
      activeBridge.notifyVaultUpdated({ updatedBy: "migration-import" });
    }
    if (hasLedger && typeof activeBridge.notifyLedgerUpdated === "function") {
      activeBridge.notifyLedgerUpdated({
        updatedBy: "migration-import",
        readinessFlags: savedLedger?.readinessFlags ?? null,
        readinessMeta: savedLedger?.readinessMeta ?? null,
      });
    }
  }

  return {
    vaultImported: hasVault,
    ledgerImported: hasLedger,
    vault: savedVault,
    ledger: savedLedger,
  };
}
