/**
 * Utilitaires partagés des vues natives Readiness (Lot 2).
 * - Normalisation date locale ISO (`YYYY-MM-DD`), z-score sur historique local.
 * - Persistance locale sécurisée (`safeJsonParse`), `ecosystemLedger` (source="direct"),
 *   `enqueueUnifiedEvent` (Outbox SportCore) et envoi optionnel vers Intervals.icu Wellness.
 * - Zéro `innerHTML`, 100 % Vanilla ESM compatible Node.js tests et navigateur.
 */

import { safeJsonParse } from "../../shared/dom.js";
import { enqueueUnifiedEvent } from "../../shared/dataClient.js";
import { updateReadinessFlags } from "../../shared/ecosystemLedger.js";
import { loadVault } from "../../shared/vault.js";

export function todayLocalIso(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function readLocalArray(key, storageImpl = null) {
  const ls = storageImpl ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (!ls) return [];
  try {
    const raw = ls.getItem(key);
    if (!raw) return [];
    const parsed = safeJsonParse(raw, []);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeLocalArray(key, list, maxItems = 120, storageImpl = null) {
  const ls = storageImpl ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (!ls) return;
  try {
    ls.setItem(key, JSON.stringify(list.slice(0, maxItems)));
  } catch {
    // Quota ou stockage restreint
  }
}

/**
 * Calcule le z-score d'une valeur par rapport à une série numérique historique (min 3 points).
 * @param {number} value
 * @param {number[]} history
 * @returns {number | null}
 */
export function computeLocalZScore(value, history) {
  if (!Number.isFinite(value) || !Array.isArray(history)) return null;
  const clean = history.filter((n) => typeof n === "number" && Number.isFinite(n));
  if (clean.length < 3) return null;
  const mean = clean.reduce((acc, n) => acc + n, 0) / clean.length;
  const variance = clean.reduce((acc, n) => acc + (n - mean) ** 2, 0) / (clean.length - 1);
  const sd = Math.sqrt(variance);
  if (!Number.isFinite(sd) || sd < 1e-6) return null;
  return (value - mean) / sd;
}

/**
 * Traduit un z-score en drapeau `GREEN` / `AMBER` / `RED`.
 * @param {number | null} z
 * @param {boolean} [invert=false] True si une valeur plus haute est défavorable (PVT, asymétrie).
 * @returns {"GREEN" | "AMBER" | "RED"}
 */
export function flagFromZScore(z, invert = false) {
  if (typeof z !== "number" || !Number.isFinite(z)) return "GREEN";
  const eff = invert ? -z : z;
  if (eff <= -1.5) return "RED";
  if (eff <= -0.75) return "AMBER";
  return "GREEN";
}

/**
 * Envoie un patch Wellness vers Intervals.icu si configuré dans `GLOBAL_ATHLETE_VAULT_V1`.
 * Ne lève jamais d'exception non gérée : retourne `{ ok, skipped, status, message }`.
 */
export async function pushWellnessToIntervals(
  wellnessPatch,
  { dateIso = todayLocalIso(), storageImpl = null, fetchImpl = globalThis.fetch } = {}
) {
  const vault = loadVault(storageImpl);
  const athleteId = String(vault.INTERVALS_ATHLETE_ID ?? "").trim();
  const apiKey = String(vault.INTERVALS_API_KEY ?? "").trim();
  if (!apiKey || !athleteId || athleteId === "0" || typeof fetchImpl !== "function") {
    return { ok: false, skipped: true, status: 0, message: "Intervals.icu non configuré (local uniquement)." };
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { ok: false, skipped: true, status: 0, message: "Hors-ligne : enregistré localement." };
  }

  const basic =
    typeof globalThis.btoa === "function"
      ? globalThis.btoa(`API_KEY:${apiKey}`)
      : globalThis.Buffer.from(`API_KEY:${apiKey}`).toString("base64");

  const url = `https://intervals.icu/api/v1/athlete/${encodeURIComponent(athleteId)}/wellness/${encodeURIComponent(dateIso)}`;
  try {
    const resp = await fetchImpl(url, {
      method: "PUT",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(wellnessPatch),
    });
    if (!resp.ok) {
      return { ok: false, skipped: false, status: resp.status, message: `Intervals HTTP ${resp.status}` };
    }
    return { ok: true, skipped: false, status: resp.status, message: "Synchronisé sur Intervals.icu" };
  } catch {
    return { ok: false, skipped: false, status: 0, message: "Erreur réseau Intervals.icu (sauvé localement)" };
  }
}

/**
 * Enregistre un résultat Readiness à la fois dans `ecosystemLedger` (`source="direct"`),
 * dans `unified_outbox` (`enqueueUnifiedEvent`) et optionnellement sur Intervals.icu.
 */
export async function commitReadinessMeasurement({
  sourceModule,
  eventType,
  dateIso = todayLocalIso(),
  payload,
  ledgerFlags = null,
  intervalsPatch = null,
  dataClient = null,
  storageImpl = null,
  fetchImpl = globalThis.fetch,
}) {
  if (ledgerFlags && typeof ledgerFlags === "object") {
    updateReadinessFlags(ledgerFlags, storageImpl, { source: "direct" });
  }

  const enqueueFn = dataClient?.enqueueUnifiedEvent ?? enqueueUnifiedEvent;
  const outboxRes = await enqueueFn({
    source_module: sourceModule,
    event_type: eventType,
    event_date: dateIso,
    payload,
  });

  let intervalsRes = { ok: false, skipped: true, status: 0, message: "Non requis" };
  if (intervalsPatch && Object.keys(intervalsPatch).length > 0) {
    intervalsRes = await pushWellnessToIntervals(intervalsPatch, {
      dateIso,
      storageImpl,
      fetchImpl,
    });
  }

  return { outbox: outboxRes, intervals: intervalsRes };
}
