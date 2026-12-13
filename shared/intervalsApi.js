/**
 * Client HTTP Intervals.icu unifié pour Sport Hub (`shared/intervalsApi.js`, Lot 3).
 * - Basic Auth `API_KEY:<key>` résolue depuis `shared/vault.js`.
 * - Timeout propre + retry exponentiel léger avec jitter sur HTTP 429 / 5xx.
 * - Helpers communs : `fetchWellness`, `putWellness`, `fetchActivities`, `fetchEvents`, `uploadWorkout`, `createManualActivity`.
 */

import { loadVault } from "./vault.js";

export const INTERVALS_API_BASE = "https://intervals.icu/api/v1";
export const DEFAULT_INTERVALS_TIMEOUT_MS = 12_000;
export const DEFAULT_MAX_RETRIES = 2;

function encodeBase64Utf8(str) {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(str, "utf8").toString("base64");
  }
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/**
 * Construit l'en-tête HTTP Basic Auth `API_KEY:<apiKey>`.
 * @param {string} apiKey
 */
export function buildIntervalsAuthHeader(apiKey) {
  const clean = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!clean) {
    throw new Error("Clé API Intervals.icu manquante dans le coffre-fort.");
  }
  return `Basic ${encodeBase64Utf8(`API_KEY:${clean}`)}`;
}

/**
 * Normalise et valide l'identifiant athlète (`0` ou `i?<digits>`).
 * @param {string | number} athleteId
 */
export function normalizeAthleteId(athleteId) {
  const raw = athleteId === undefined || athleteId === null ? "0" : String(athleteId).trim();
  const clean = raw === "" ? "0" : raw;
  if (!/^(0|i?\d+)$/.test(clean)) {
    throw new Error(`Identifiant athlète Intervals.icu invalide : "${clean}"`);
  }
  return encodeURIComponent(clean);
}

/**
 * Résout les identifiants Intervals.icu (paramètres explicites ou `shared/vault.js`).
 * @param {{ athleteId?: string, apiKey?: string, storageImpl?: Storage | null }} [opts]
 */
export function resolveIntervalsCredentials({ athleteId, apiKey, storageImpl = null } = {}) {
  const vault = loadVault(storageImpl);
  const resolvedId = normalizeAthleteId(athleteId ?? vault.INTERVALS_ATHLETE_ID ?? "0");
  const resolvedKey = String(apiKey ?? vault.INTERVALS_API_KEY ?? "").trim();
  if (!resolvedKey) {
    throw new Error("Clé API Intervals.icu non configurée (Paramètres ⚙).");
  }
  return { athleteId: resolvedId, apiKey: resolvedKey };
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Exécute une requête REST Intervals.icu avec timeout et retry léger (429 / 5xx).
 */
export async function intervalsRequest(
  path,
  {
    method = "GET",
    body = undefined,
    athleteId = undefined,
    apiKey = undefined,
    storageImpl = null,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_INTERVALS_TIMEOUT_MS,
    maxRetries = DEFAULT_MAX_RETRIES,
  } = {}
) {
  if (typeof fetchImpl !== "function") {
    throw new Error("Implémentation fetch indisponible.");
  }
  const creds = resolveIntervalsCredentials({ athleteId, apiKey, storageImpl });
  const cleanPath = String(path || "").startsWith("/") ? path : `/${path}`;
  const url = `${INTERVALS_API_BASE}/athlete/${creds.athleteId}${cleanPath}`;

  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
    try {
      const headers = {
        Authorization: buildIntervalsAuthHeader(creds.apiKey),
        Accept: "application/json",
      };
      const init = { method, headers, signal: controller.signal };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        init.body = typeof body === "string" ? body : JSON.stringify(body);
      }

      const resp = await fetchImpl(url, init);
      if (resp.ok) {
        const ct = resp.headers?.get?.("content-type") || "";
        if (resp.status === 204) return null;
        if (ct.includes("application/json")) return await resp.json();
        const txt = await resp.text();
        try {
          return JSON.parse(txt);
        } catch {
          return txt;
        }
      }

      const retryable = resp.status === 429 || resp.status >= 500;
      lastError = new Error(`Intervals.icu HTTP ${resp.status}`);
      if (!retryable || attempt === maxRetries) {
        throw lastError;
      }
      const backoff = 300 * Math.pow(2, attempt) + Math.floor(Math.random() * 150);
      await sleepMs(backoff);
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries) throw err;
      const isAbort = err?.name === "AbortError";
      const isTransient = isAbort || /HTTP (429|5\d\d)/.test(String(err?.message || ""));
      if (!isTransient) throw err;
      const backoff = 300 * Math.pow(2, attempt) + Math.floor(Math.random() * 120);
      await sleepMs(backoff);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("Erreur Intervals.icu inconnue.");
}

export function fetchWellness({ oldest, newest, ...opts } = {}) {
  const qs = new URLSearchParams();
  if (oldest) qs.set("oldest", String(oldest));
  if (newest) qs.set("newest", String(newest));
  const suffix = qs.toString() ? `/wellness?${qs.toString()}` : "/wellness";
  return intervalsRequest(suffix, { method: "GET", ...opts });
}

export function putWellness(dateIso, payload, opts = {}) {
  const safeDate = String(dateIso || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(safeDate)) {
    throw new Error(`Date wellness invalide : "${safeDate}"`);
  }
  return intervalsRequest(`/wellness/${safeDate}`, {
    method: "PUT",
    body: payload,
    ...opts,
  });
}

export function fetchActivities({ oldest, newest, ...opts } = {}) {
  const qs = new URLSearchParams();
  if (oldest) qs.set("oldest", String(oldest));
  if (newest) qs.set("newest", String(newest));
  const suffix = qs.toString() ? `/activities?${qs.toString()}` : "/activities";
  return intervalsRequest(suffix, { method: "GET", ...opts });
}

export function fetchEvents({ oldest, newest, ...opts } = {}) {
  const qs = new URLSearchParams();
  if (oldest) qs.set("oldest", String(oldest));
  if (newest) qs.set("newest", String(newest));
  const suffix = qs.toString() ? `/events?${qs.toString()}` : "/events";
  return intervalsRequest(suffix, { method: "GET", ...opts });
}

export function uploadWorkout(eventPayload, opts = {}) {
  return intervalsRequest("/events", {
    method: "POST",
    body: eventPayload,
    ...opts,
  });
}

export function createManualActivity(activityPayload, opts = {}) {
  return intervalsRequest("/activities/manual", {
    method: "POST",
    body: activityPayload,
    ...opts,
  });
}
