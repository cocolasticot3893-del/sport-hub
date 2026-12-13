/**
 * Coffre-fort local unifié partagé entre les applications 01_SPORT_BIO
 * (WebStrength, WebBreath, WebRecovery, WebNeuro, PhysioPulse).
 * Partage la clé `GLOBAL_ATHLETE_VAULT_V1` sans jamais écraser les clés tierces
 * tout en synchronisant les 4 clés plates `FLAT_KEYS`.
 * Zéro dépendance externe — compatible navigateur et Node.js ESM.
 */

export const VAULT_KEY = "GLOBAL_ATHLETE_VAULT_V1";

export const FLAT_KEYS = Object.freeze([
  "INTERVALS_ATHLETE_ID",
  "INTERVALS_API_KEY",
  "GEMINI_API_KEY",
  "LLM_MODEL",
]);

export const DEFAULT_SECRET_KEYS = Object.freeze([
  "INTERVALS_API_KEY",
  "GEMINI_API_KEY",
  "DRIVE_WEBHOOK_URL",
  "DRIVE_WEBHOOK_SECRET",
  "sportCoreToken",
  "syncPassphrase",
]);

export const DEFAULT_VAULT = Object.freeze({
  INTERVALS_ATHLETE_ID: "0",
  INTERVALS_API_KEY: "",
  GEMINI_API_KEY: "",
  LLM_MODEL: "gemini-4-hydrogen",
  DRIVE_WEBHOOK_URL: "",
  DRIVE_WEBHOOK_SECRET: "",
  sportCoreUrl: "",
  sportCoreToken: "",
  syncPassphrase: "",
  CP_WATTS: 400,
  W_PRIME_J: 25000,
  updatedAt: null,
});

const RETIRED_GEMINI_MODELS = new Set([
  "gemini-1.5-flash",
  "gemini-1.5-pro",
  "gemini-2.0-flash",
]);

function normalizeLlmModelId(candidate, fallbackModel = DEFAULT_VAULT.LLM_MODEL) {
  const cleanFallback =
    typeof fallbackModel === "string" && fallbackModel.trim() && fallbackModel.trim() !== "auto"
      ? fallbackModel.trim().replace(/^models\//, "")
      : DEFAULT_VAULT.LLM_MODEL;
  if (typeof candidate !== "string") {
    return cleanFallback;
  }
  const cleaned = candidate.trim().replace(/^models\//, "");
  if (!cleaned || cleaned === "auto" || RETIRED_GEMINI_MODELS.has(cleaned.toLowerCase())) {
    return cleanFallback;
  }
  return cleaned;
}

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_SAFE_COPY_DEPTH = 64;

/**
 * Nettoie récursivement une valeur brute contre toute pollution de prototype.
 * @template T
 * @param {T} value
 * @param {number} [depth=0]
 * @returns {T}
 */
function sanitizeSafeValue(value, depth = 0) {
  if (depth > MAX_SAFE_COPY_DEPTH) {
    throw new Error("Profondeur JSON excessive dans le coffre-fort.");
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return /** @type {T} */ (
      value.map((item) => sanitizeSafeValue(item, depth + 1))
    );
  }
  const clean = {};
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    Object.defineProperty(clean, key, {
      value: sanitizeSafeValue(
        /** @type {Record<string, unknown>} */ (value)[key],
        depth + 1
      ),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return /** @type {T} */ (clean);
}

/**
 * Retourne `globalThis.localStorage` s'il est accessible sans exception, sinon `null`.
 * @returns {Storage | null}
 */
function getSafeLocalStorage() {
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
    if (
      ls &&
      typeof ls.getItem === "function" &&
      typeof ls.setItem === "function"
    ) {
      return ls;
    }
  } catch {
    // Contexte restreint ou Node.js sans WebStorage activé
  }
  return null;
}

/**
 * Copie récursivement les propriétés sûres d'un objet brut vers un objet neuf
 * sans pollution de prototype (avec garde de profondeur).
 * @param {unknown} source
 * @param {number} [depth=0]
 * @returns {Record<string, unknown>}
 */
export function copySafeProperties(source, depth = 0) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return {};
  }
  return /** @type {Record<string, unknown>} */ (sanitizeSafeValue(source, depth));
}

/**
 * Parse un objet JSON de manière défensive (retourne `{}` si invalide ou non-objet,
 * et filtre les clés dangereuses `__proto__`, `constructor`, `prototype`).
 * @param {string | null} raw
 * @returns {Record<string, unknown>}
 */
function parseVaultObject(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return copySafeProperties(parsed);
    }
  } catch {
    // JSON corrompu ignoré
  }
  return {};
}

/**
 * Normalise une chaîne de configuration.
 * @param {unknown} value
 * @param {string} fallback
 * @returns {string}
 */
export function normalizeString(value, fallback) {
  if (typeof value !== "string") {
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
    return fallback;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

/**
 * Normalise un entier ou flottant borné positif (arrondi au dixième).
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function normalizePositiveNumber(value, fallback, min, max) {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(n * 10) / 10));
}

/**
 * Clone profondément une valeur JSON-compatible pour éviter les mutations partagées.
 * @template T
 * @param {T} value
 * @returns {T}
 */
function cloneValue(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  try {
    return structuredClone(value);
  } catch {
    return Array.isArray(value) ? /** @type {T} */ ([...value]) : /** @type {T} */ ({ ...value });
  }
}

/**
 * Crée une instance de coffre-fort paramétrée pour une application spécifique.
 * @param {object} [config]
 * @param {string} [config.vaultKey="GLOBAL_ATHLETE_VAULT_V1"] Clé de stockage principale.
 * @param {readonly string[]} [config.flatKeys=FLAT_KEYS] Clés plates synchronisées dans `localStorage`.
 * @param {Record<string, unknown>} [config.defaults={}] Clés et valeurs par défaut propres à l'application.
 * @param {Record<string, (value: unknown, merged: Record<string, unknown>, defaults: Record<string, unknown>) => unknown>} [config.normalizers={}] Normaliseurs par clé spécifique.
 * @param {Record<string, unknown>} [config.resetDefaults] Valeurs réinitialisées par `resetVault()` (par défaut : `config.defaults`).
 * @param {boolean} [config.defaultIncludeSecrets=false] Comportement par défaut de `exportVaultJson()`.
 * @param {readonly string[]} [config.secretKeys=DEFAULT_SECRET_KEYS] Clés masquées quand `includeSecrets === false`.
 */
export function createVault({
  vaultKey = VAULT_KEY,
  flatKeys = FLAT_KEYS,
  defaults = {},
  normalizers = {},
  resetDefaults,
  defaultIncludeSecrets = false,
  secretKeys = DEFAULT_SECRET_KEYS,
} = {}) {
  const effectiveVaultKey =
    typeof vaultKey === "string" && vaultKey.trim() ? vaultKey.trim() : VAULT_KEY;
  const effectiveFlatKeys = Object.freeze(
    Array.isArray(flatKeys) && flatKeys.length > 0 ? [...flatKeys] : [...FLAT_KEYS]
  );
  const safeAppDefaults = copySafeProperties(defaults);
  const effectiveDefaults = Object.freeze({
    ...DEFAULT_VAULT,
    ...safeAppDefaults,
  });
  const effectiveNormalizers = copySafeProperties(normalizers);
  const effectiveResetDefaults = copySafeProperties(
    resetDefaults !== undefined ? resetDefaults : safeAppDefaults
  );
  const effectiveSecretKeys = Object.freeze(
    Array.isArray(secretKeys) ? [...secretKeys] : [...DEFAULT_SECRET_KEYS]
  );

  /** Repli mémoire utilisé uniquement si `globalThis.localStorage` est indisponible (Node.js). */
  const memoryFallback = new Map();

  /**
   * Lit une clé brute depuis `localStorage` ou le repli mémoire.
   * @param {string} key
   * @returns {string | null}
   */
  function safeGetItem(key, storageImpl = null) {
    const ls =
      storageImpl && typeof storageImpl.getItem === "function"
        ? storageImpl
        : getSafeLocalStorage();
    if (ls) {
      try {
        return ls.getItem(key);
      } catch {
        return null;
      }
    }
    return memoryFallback.has(key) ? memoryFallback.get(key) : null;
  }

  /**
   * Écrit une clé brute dans `localStorage` ou le repli mémoire.
   * @param {string} key
   * @param {string} value
   * @param {Storage | null} [storageImpl=null]
   */
  function safeSetItem(key, value, storageImpl = null) {
    const ls =
      storageImpl && typeof storageImpl.setItem === "function"
        ? storageImpl
        : getSafeLocalStorage();
    if (ls) {
      try {
        ls.setItem(key, String(value));
        return;
      } catch {
        // Quota dépassé ou stockage en lecture seule : repli mémoire silencieux
      }
    }
    memoryFallback.set(key, String(value));
  }

  /**
   * Normalise les clés partagées et propres à l'app en préservant toutes les clés tierces.
   * @param {Record<string, unknown>} rawSource
   * @param {Record<string, unknown>} [flatFallback]
   * @returns {Record<string, unknown>}
   */
  function normalizeVaultRecord(rawSource, flatFallback = {}) {
    const merged = { ...rawSource };

    for (const key of effectiveFlatKeys) {
      const candidate = merged[key] ?? flatFallback[key];
      const fallbackVal =
        typeof effectiveDefaults[key] === "string"
          ? effectiveDefaults[key]
          : "";
      merged[key] = normalizeString(candidate, fallbackVal);
    }

    merged.LLM_MODEL = normalizeLlmModelId(
      merged.LLM_MODEL ?? flatFallback.LLM_MODEL,
      String(effectiveDefaults.LLM_MODEL ?? DEFAULT_VAULT.LLM_MODEL)
    );

    merged.DRIVE_WEBHOOK_URL = normalizeString(
      merged.DRIVE_WEBHOOK_URL,
      String(effectiveDefaults.DRIVE_WEBHOOK_URL ?? "")
    );
    merged.DRIVE_WEBHOOK_SECRET = normalizeString(
      merged.DRIVE_WEBHOOK_SECRET,
      String(effectiveDefaults.DRIVE_WEBHOOK_SECRET ?? "")
    );
    merged.sportCoreUrl = normalizeString(
      merged.sportCoreUrl,
      String(effectiveDefaults.sportCoreUrl ?? "")
    );
    merged.sportCoreToken = normalizeString(
      merged.sportCoreToken,
      String(effectiveDefaults.sportCoreToken ?? "")
    );
    merged.syncPassphrase = normalizeString(
      merged.syncPassphrase,
      String(effectiveDefaults.syncPassphrase ?? "")
    );
    merged.CP_WATTS = normalizePositiveNumber(
      merged.CP_WATTS,
      Number(effectiveDefaults.CP_WATTS) || 400,
      50,
      1000
    );
    merged.W_PRIME_J = normalizePositiveNumber(
      merged.W_PRIME_J,
      Number(effectiveDefaults.W_PRIME_J) || 25000,
      2000,
      60000
    );

    for (const [key, defaultVal] of Object.entries(safeAppDefaults)) {
      if (key in effectiveNormalizers && typeof effectiveNormalizers[key] === "function") {
        merged[key] = effectiveNormalizers[key](
          merged[key],
          merged,
          effectiveDefaults
        );
      } else if (merged[key] === undefined) {
        merged[key] = cloneValue(defaultVal);
      }
    }

    for (const [key, fn] of Object.entries(effectiveNormalizers)) {
      if (!(key in safeAppDefaults) && typeof fn === "function") {
        merged[key] = fn(merged[key], merged, effectiveDefaults);
      }
    }

    merged.updatedAt =
      typeof merged.updatedAt === "string" && merged.updatedAt.trim().length > 0
        ? merged.updatedAt
        : null;

    return merged;
  }

  function readFlatValues(storageImpl = null) {
    /** @type {Record<string, string>} */
    const flatValues = {};
    for (const key of effectiveFlatKeys) {
      const val = safeGetItem(key, storageImpl);
      if (typeof val === "string" && val.trim().length > 0) {
        flatValues[key] = val.trim();
      }
    }
    return flatValues;
  }

  /**
   * Charge le coffre-fort en préservant les clés tierces et en synchronisant les clés plates.
   * @param {Storage | null} [storageImpl=null]
   * @returns {Record<string, unknown>}
   */
  function loadVault(storageImpl = null) {
    const existing = parseVaultObject(safeGetItem(effectiveVaultKey, storageImpl));
    const flatValues = readFlatValues(storageImpl);
    return normalizeVaultRecord(existing, flatValues);
  }

  /**
   * Sauvegarde atomiquement un patch dans `GLOBAL_ATHLETE_VAULT_V1` et `FLAT_KEYS`
   * en préservant toutes les clés tierces et en empêchant tout écrasement accidentel de `LLM_MODEL`.
   * @param {Record<string, unknown>} [patch={}]
   * @param {Storage | null} [storageImpl=null]
   * @returns {Record<string, unknown>}
   */
  function saveVault(patch = {}, storageImpl = null) {
    const rawCurrent = parseVaultObject(safeGetItem(effectiveVaultKey, storageImpl));
    const flatValues = readFlatValues(storageImpl);
    const current = normalizeVaultRecord(rawCurrent, flatValues);
    const incoming = copySafeProperties(patch);

    if (
      "LLM_MODEL" in incoming &&
      (incoming.LLM_MODEL === null ||
        incoming.LLM_MODEL === undefined ||
        String(incoming.LLM_MODEL).trim() === "" ||
        String(incoming.LLM_MODEL).trim() === "auto")
    ) {
      delete incoming.LLM_MODEL;
    }

    const nextRev = (Number(rawCurrent.rev) > 0 ? Math.floor(Number(rawCurrent.rev)) : 0) + 1;
    const combined = {
      ...rawCurrent,
      ...current,
      ...incoming,
      rev: nextRev,
      updatedAt: new Date().toISOString(),
    };

    const normalized = normalizeVaultRecord(combined, flatValues);
    normalized.rev = nextRev;

    safeSetItem(effectiveVaultKey, JSON.stringify(normalized), storageImpl);
    for (const key of effectiveFlatKeys) {
      safeSetItem(key, String(normalized[key] ?? ""), storageImpl);
    }

    return normalized;
  }

  /**
   * Réinitialise les réglages propres à l'application aux valeurs par défaut
   * sans jamais écraser les clés tierces ni les clés partagées.
   * @param {Record<string, unknown>} [overrideResetDefaults]
   * @returns {Record<string, unknown>}
   */
  function resetVault(overrideResetDefaults) {
    const current = parseVaultObject(safeGetItem(effectiveVaultKey));
    const sourceReset =
      overrideResetDefaults !== undefined
        ? copySafeProperties(overrideResetDefaults)
        : effectiveResetDefaults;

    /** @type {Record<string, unknown>} */
    const resetValues = {};
    for (const [k, v] of Object.entries(sourceReset)) {
      resetValues[k] = cloneValue(v);
    }

    const resetPatch = {
      ...current,
      ...resetValues,
      updatedAt: new Date().toISOString(),
    };

    const normalized = normalizeVaultRecord(resetPatch);
    safeSetItem(effectiveVaultKey, JSON.stringify(normalized));

    for (const key of effectiveFlatKeys) {
      safeSetItem(key, String(normalized[key] ?? ""));
    }

    return normalized;
  }

  /**
   * Exporte le contenu du coffre-fort au format JSON.
   * @param {object} [options]
   * @param {boolean} [options.includeSecrets]
   * @param {readonly string[]} [options.maskKeys]
   * @returns {string}
   */
  function exportVaultJson({
    includeSecrets = defaultIncludeSecrets,
    maskKeys = effectiveSecretKeys,
  } = {}) {
    const vault = loadVault();
    if (!includeSecrets) {
      for (const key of maskKeys) {
        if (!DANGEROUS_KEYS.has(key)) {
          vault[key] = "";
        }
      }
    }
    return JSON.stringify(vault, null, 2);
  }

  /**
   * Déclenche le téléchargement navigateur d'un export JSON du coffre-fort.
   * @param {object} [options]
   * @param {boolean} [options.includeSecrets]
   * @param {string} [options.filename="global-athlete-vault.json"]
   */
  function downloadVaultJson(options = {}) {
    const json = exportVaultJson(options);
    if (
      typeof document === "undefined" ||
      typeof Blob === "undefined" ||
      typeof URL === "undefined"
    ) {
      return json;
    }
    const filename =
      typeof options.filename === "string" && options.filename.trim()
        ? options.filename.trim()
        : "global-athlete-vault.json";
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return json;
  }

  /**
   * Importe un JSON de coffre-fort, le fusionne avec les clés tierces existantes et persiste.
   * @param {string} jsonText
   * @param {Storage | null} [storageImpl=null]
   * @returns {Record<string, unknown>}
   */
  function importVaultJson(jsonText, storageImpl = null) {
    if (typeof jsonText !== "string") {
      throw new Error("Le JSON du coffre-fort est vide.");
    }
    const cleanText =
      jsonText.charCodeAt(0) === 0xfeff ? jsonText.slice(1).trim() : jsonText.trim();
    if (cleanText.length === 0) {
      throw new Error("Le JSON du coffre-fort est vide.");
    }

    if (cleanText.length > 65536) {
      throw new Error(
        "Le JSON du coffre-fort dépasse la taille maximale autorisée (65536 caractères)."
      );
    }

    let parsed;
    try {
      parsed = JSON.parse(cleanText);
    } catch (err) {
      throw new Error(`JSON de coffre-fort invalide : ${err.message}`);
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Le coffre-fort importé doit être un objet JSON valide.");
    }

    const source =
      parsed[effectiveVaultKey] &&
      typeof parsed[effectiveVaultKey] === "object" &&
      !Array.isArray(parsed[effectiveVaultKey])
        ? parsed[effectiveVaultKey]
        : parsed;

    return saveVault(/** @type {Record<string, unknown>} */ (source), storageImpl);
  }

  return {
    VAULT_KEY: effectiveVaultKey,
    FLAT_KEYS: effectiveFlatKeys,
    DEFAULT_VAULT: effectiveDefaults,
    loadVault,
    saveVault,
    resetVault,
    exportVaultJson,
    downloadVaultJson,
    importVaultJson,
  };
}

const defaultVault = createVault();

export const loadVault = defaultVault.loadVault;
export const saveVault = defaultVault.saveVault;
export const resetVault = defaultVault.resetVault;
export const exportVaultJson = defaultVault.exportVaultJson;
export const downloadVaultJson = defaultVault.downloadVaultJson;
export const importVaultJson = defaultVault.importVaultJson;

export const GEMINI_MODELS_CACHE_KEY = "SPORT_HUB_GEMINI_MODELS_V1";
export const GEMINI_MODELS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const GEMINI_FALLBACK_MODELS = Object.freeze([
  "gemini-4-hydrogen",
  "gemini-4-argon",
  "gemini-3.8-flash",
  "gemini-3-flash",
  "gemini-2.5-flash",
]);

const GEMINI_MODELS_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const EXCLUDED_GEMINI_MODEL_RE =
  /(?:nano[\s_-]?banana|imagen|veo|tts|audio|embedding|aqa|deep[\s_-]?research|antigravity|computer[\s_-]?use|robotics|lyria|gemma|learnlm|exp[\s_-]?image|image[\s_-]?generation|native[\s_-]?audio|live-)/i;

const FAMILY_RANKS = [
  ["hydrogen", 60],
  ["argon", 55],
  ["carbon", 50],
  ["ultra", 48],
  ["pro", 45],
];

/**
 * Retourne la liste de secours ordonnée des modèles Gemini.
 * @returns {Array<{ id: string, displayName: string }>}
 */
export function getFallbackGeminiModels() {
  return GEMINI_FALLBACK_MODELS.map((id) => ({ id, displayName: id }));
}

function parseGeminiVersion(lowerId) {
  const match = /^gemini-(\d+)(?:\.(\d+))?(?:-|$)/.exec(lowerId);
  if (!match) return { major: 0, minor: 0 };
  return {
    major: Number(match[1]),
    minor: match[2] ? Number(match[2]) : 0,
  };
}

function getGeminiFamilyRank(lowerId) {
  for (const [token, rank] of FAMILY_RANKS) {
    if (lowerId.includes(token)) return rank;
  }
  if (lowerId.includes("flash")) {
    return lowerId.includes("lite") ? 30 : 40;
  }
  return 20;
}

function scoreGeminiModel(id) {
  const lowerId = id.toLowerCase();
  const { major, minor } = parseGeminiVersion(lowerId);
  const familyRank = getGeminiFamilyRank(lowerId);
  const isStable = /(?:^|[-_.])(?:preview|exp(?:erimental)?|latest)(?:[-_.]|\d|$)/.test(lowerId)
    ? 0
    : 1;
  const isDatedSnapshot = /-(?:\d{3}|\d{2}-\d{2,4}|\d{4}-\d{2}-\d{2}|\d{8})$/.test(lowerId)
    ? 1
    : 0;
  return [major, minor, familyRank, isStable, -isDatedSnapshot];
}

function compareGeminiEntries(a, b) {
  for (let i = 0; i < a.tuple.length; i += 1) {
    if (b.tuple[i] !== a.tuple[i]) {
      return b.tuple[i] - a.tuple[i];
    }
  }
  return a.id.localeCompare(b.id);
}

function toGeminiCandidate(raw) {
  const isStr = typeof raw === "string";
  const rawName = isStr ? raw : raw?.name ?? raw?.id ?? "";
  const id = String(rawName).trim().replace(/^models\//i, "");
  if (!id || !/^gemini-/i.test(id)) return null;

  const methods = !isStr && Array.isArray(raw?.supportedGenerationMethods)
    ? raw.supportedGenerationMethods
    : null;
  if (methods && !methods.includes("generateContent")) return null;

  const rawDisplay = !isStr && typeof raw?.displayName === "string" ? raw.displayName.trim() : "";
  const displayName = rawDisplay || id;
  if (EXCLUDED_GEMINI_MODEL_RE.test(id) || EXCLUDED_GEMINI_MODEL_RE.test(displayName)) {
    return null;
  }

  return {
    id,
    displayName,
    normId: id.toLowerCase(),
    normDisplay: displayName.replace(/\s+/g, " ").toLowerCase(),
    tuple: scoreGeminiModel(id),
  };
}

/**
 * Filtre, déduplique et classe les modèles Gemini selon la règle commune.
 * @param {unknown[]} rawModels
 * @returns {Array<{ id: string, displayName: string }>}
 */
export function filterAndRankGeminiModels(rawModels) {
  if (!Array.isArray(rawModels)) return [];
  const candidates = rawModels.map(toGeminiCandidate).filter(Boolean);
  candidates.sort(compareGeminiEntries);

  const seenIds = new Set();
  const seenDisplay = new Set();
  const ranked = [];
  for (const item of candidates) {
    if (seenIds.has(item.normId) || seenDisplay.has(item.normDisplay)) continue;
    seenIds.add(item.normId);
    seenDisplay.add(item.normDisplay);
    ranked.push({ id: item.id, displayName: item.displayName });
  }
  return ranked;
}

/**
 * Sélectionne le meilleur modèle Gemini disponible (ou le 1er modèle trié si absent/obsolète).
 * @param {Array<string | { id?: string }>} models
 * @param {string} [savedModel=""]
 * @returns {string}
 */
export function selectPreferredGeminiModel(models, savedModel = "") {
  const list = Array.isArray(models) && models.length > 0 ? models : getFallbackGeminiModels();
  const ids = list.map((m) => (typeof m === "string" ? m : m?.id)).filter(Boolean);
  const cleanSaved = typeof savedModel === "string" ? savedModel.trim().replace(/^models\//i, "") : "";
  if (cleanSaved && ids.includes(cleanSaved)) {
    return cleanSaved;
  }
  return ids[0] || GEMINI_FALLBACK_MODELS[0];
}

function readGeminiModelsCache(storageImpl, allowStale = false) {
  const ls = storageImpl ?? getSafeLocalStorage();
  if (!ls) return null;
  try {
    const raw = ls.getItem(GEMINI_MODELS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.models)) return null;
    const age = Date.now() - Number(parsed.updatedAt || 0);
    if (!allowStale && age > GEMINI_MODELS_CACHE_TTL_MS) return null;
    const ranked = filterAndRankGeminiModels(parsed.models);
    return ranked.length > 0 ? ranked : null;
  } catch {
    return null;
  }
}

function writeGeminiModelsCache(models, storageImpl) {
  const ls = storageImpl ?? getSafeLocalStorage();
  if (!ls) return;
  try {
    ls.setItem(
      GEMINI_MODELS_CACHE_KEY,
      JSON.stringify({ updatedAt: Date.now(), models })
    );
  } catch {
    // Quota ou stockage restreint
  }
}

async function fetchPaginatedGeminiModels(cleanKey, fetchImpl) {
  const collected = [];
  let pageToken = "";
  for (let page = 0; page < 10; page += 1) {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
    const url = `${GEMINI_MODELS_ENDPOINT}?pageSize=100${tokenParam}`;
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { "x-goog-api-key": cleanKey },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (Array.isArray(data?.models)) {
      collected.push(...data.models);
    }
    pageToken = typeof data?.nextPageToken === "string" ? data.nextPageToken.trim() : "";
    if (!pageToken) break;
  }
  return collected;
}

/**
 * Récupère, filtre et met en cache (24h) les modèles Gemini live, avec fallback hors-ligne.
 * @param {string} apiKey
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh=false]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {Storage | null} [options.storageImpl]
 * @returns {Promise<Array<{ id: string, displayName: string }>>}
 */
export async function fetchLiveGeminiModels(
  apiKey,
  { forceRefresh = false, fetchImpl = globalThis.fetch, storageImpl = null } = {}
) {
  if (!forceRefresh) {
    const cached = readGeminiModelsCache(storageImpl, false);
    if (cached) return cached;
  }

  const cleanKey = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!cleanKey || typeof fetchImpl !== "function") {
    return readGeminiModelsCache(storageImpl, true) ?? getFallbackGeminiModels();
  }

  try {
    const rawModels = await fetchPaginatedGeminiModels(cleanKey, fetchImpl);
    const ranked = filterAndRankGeminiModels(rawModels);
    if (ranked.length > 0) {
      writeGeminiModelsCache(ranked, storageImpl);
      return ranked;
    }
  } catch {
    // Hors-ligne ou erreur réseau/API : repli sur cache ou liste statique
  }

  return readGeminiModelsCache(storageImpl, true) ?? getFallbackGeminiModels();
}
