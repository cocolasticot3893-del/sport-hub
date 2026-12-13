/**
 * Chiffrement / déchiffrement client 100 % natif WebCrypto (AES-GCM 256 bits).
 * Conçu pour protéger les snapshots et journaux synchronisés via Google Drive
 * sans aucune dépendance externe, compatible Chrome / Pixel Android et Node.js 20+.
 *
 * Format d'enveloppe JSON versionnée :
 * `{ v: 1, alg: "AES-GCM-256", kdf: "PBKDF2-SHA256", iter: 210000, salt, iv, ct }`
 */

import { cloneSafeJsonValue, safeJsonParse } from "./dom.js";

export const CRYPTO_ENVELOPE_VERSION = 1;
export const CRYPTO_ALGORITHM_LABEL = "AES-GCM-256";
export const CRYPTO_KDF_LABEL = "PBKDF2-SHA256";
export const PBKDF2_ITERATIONS = 210_000;
export const SALT_BYTE_LENGTH = 16;
export const IV_BYTE_LENGTH = 12;
export const MIN_PASSPHRASE_LENGTH = 8;

function getWebCrypto() {
  const c = globalThis?.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== "function") {
    throw new Error("API WebCrypto (crypto.subtle) indisponible dans cet environnement.");
  }
  return c;
}

/**
 * Encode un `Uint8Array` en chaîne Base64 standard.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToBase64(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError("bytesToBase64 attend un Uint8Array.");
  }
  if (typeof globalThis.Buffer === "function") {
    return globalThis.Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return globalThis.btoa(binary);
}

/**
 * Décode une chaîne Base64 standard en `Uint8Array`.
 * @param {string} b64
 * @returns {Uint8Array}
 */
export function base64ToBytes(b64) {
  if (typeof b64 !== "string" || !b64.trim()) {
    throw new Error("Chaîne Base64 vide ou invalide.");
  }
  const clean = b64.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    throw new Error("Format Base64 malformé.");
  }
  if (typeof globalThis.Buffer === "function") {
    const buf = globalThis.Buffer.from(clean, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = globalThis.atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function validatePassphrase(passphrase) {
  if (typeof passphrase !== "string" || passphrase.trim().length < MIN_PASSPHRASE_LENGTH) {
    throw new Error(
      `La phrase secrète de synchronisation doit contenir au moins ${MIN_PASSPHRASE_LENGTH} caractères.`
    );
  }
  return passphrase;
}

async function deriveAesGcmKey(webCrypto, passphrase, saltBytes, iterations, usages) {
  const encoder = new TextEncoder();
  const baseKey = await webCrypto.subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return webCrypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    {
      name: "AES-GCM",
      length: 256,
    },
    false,
    usages
  );
}

/**
 * Indique si une valeur correspond à une enveloppe chiffrée `AES-GCM-256` valide.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isEncryptedEnvelope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const env = /** @type {Record<string, unknown>} */ (value);
  return (
    env.v === CRYPTO_ENVELOPE_VERSION &&
    env.alg === CRYPTO_ALGORITHM_LABEL &&
    env.kdf === CRYPTO_KDF_LABEL &&
    typeof env.iter === "number" &&
    Number.isInteger(env.iter) &&
    env.iter >= PBKDF2_ITERATIONS &&
    typeof env.salt === "string" &&
    env.salt.length > 0 &&
    typeof env.iv === "string" &&
    env.iv.length > 0 &&
    typeof env.ct === "string" &&
    env.ct.length > 0
  );
}

/**
 * Chiffre une charge utile JSON-sérialisable en enveloppe `AES-GCM-256` + `PBKDF2-SHA256`.
 * @param {unknown} payload
 * @param {string} passphrase
 * @returns {Promise<{ v: 1, alg: "AES-GCM-256", kdf: "PBKDF2-SHA256", iter: number, salt: string, iv: string, ct: string }>}
 */
export async function encryptJsonPayload(payload, passphrase) {
  const validPass = validatePassphrase(passphrase);
  if (payload === undefined) {
    throw new Error("La charge utile à chiffrer ne peut pas être undefined.");
  }
  const safePayload = cloneSafeJsonValue(payload);
  const plaintext = new TextEncoder().encode(JSON.stringify(safePayload));

  const webCrypto = getWebCrypto();
  const salt = webCrypto.getRandomValues(new Uint8Array(SALT_BYTE_LENGTH));
  const iv = webCrypto.getRandomValues(new Uint8Array(IV_BYTE_LENGTH));
  const key = await deriveAesGcmKey(webCrypto, validPass, salt, PBKDF2_ITERATIONS, ["encrypt"]);

  const cipherBuf = await webCrypto.subtle.encrypt(
    { name: "AES-GCM", iv, tagLength: 128 },
    key,
    plaintext
  );

  return {
    v: CRYPTO_ENVELOPE_VERSION,
    alg: CRYPTO_ALGORITHM_LABEL,
    kdf: CRYPTO_KDF_LABEL,
    iter: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuf)),
  };
}

/**
 * Déchiffre et valide une enveloppe JSON `AES-GCM-256` (objet ou chaîne JSON).
 * Lève une erreur si la phrase secrète est erronée, si le texte chiffré / tag GCM
 * a été altéré, ou si le JSON déchiffré contient une clé de pollution de prototype.
 *
 * @template T
 * @param {string | Record<string, unknown>} envelopeOrJson
 * @param {string} passphrase
 * @returns {Promise<T>}
 */
export async function decryptJsonPayload(envelopeOrJson, passphrase) {
  const validPass = validatePassphrase(passphrase);
  const envelope =
    typeof envelopeOrJson === "string"
      ? safeJsonParse(envelopeOrJson)
      : cloneSafeJsonValue(envelopeOrJson);

  if (!isEncryptedEnvelope(envelope)) {
    throw new Error("Enveloppe chiffrée invalide ou version non supportée.");
  }

  const salt = base64ToBytes(/** @type {string} */ (envelope.salt));
  const iv = base64ToBytes(/** @type {string} */ (envelope.iv));
  const ct = base64ToBytes(/** @type {string} */ (envelope.ct));

  if (salt.byteLength !== SALT_BYTE_LENGTH) {
    throw new Error(`Longueur de sel invalide (${salt.byteLength} octets, attendu ${SALT_BYTE_LENGTH}).`);
  }
  if (iv.byteLength !== IV_BYTE_LENGTH) {
    throw new Error(`Longueur d'IV invalide (${iv.byteLength} octets, attendu ${IV_BYTE_LENGTH}).`);
  }
  // Tag d'authentification GCM = 16 octets minimum
  if (ct.byteLength < 17) {
    throw new Error("Texte chiffré AES-GCM tronqué ou invalide.");
  }

  const webCrypto = getWebCrypto();
  const key = await deriveAesGcmKey(
    webCrypto,
    validPass,
    salt,
    /** @type {number} */ (envelope.iter),
    ["decrypt"]
  );

  let plainBuf;
  try {
    plainBuf = await webCrypto.subtle.decrypt(
      { name: "AES-GCM", iv, tagLength: 128 },
      key,
      ct
    );
  } catch {
    throw new Error("Échec du déchiffrement AES-GCM : phrase secrète incorrecte ou données altérées.");
  }

  const jsonText = new TextDecoder("utf-8", { fatal: true }).decode(plainBuf);
  return safeJsonParse(jsonText);
}
