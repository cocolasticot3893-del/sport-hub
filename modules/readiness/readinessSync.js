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
import { getHubBridge } from "../../shared/hubBridge.js";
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
 * Résout les identifiants Intervals.icu avec priorité à une éventuelle config locale historique
 * du module (`cmj_intervals_cfg_v1`, `neuro_cfg`, etc.) et fallback propre vers `GLOBAL_ATHLETE_VAULT_V1`
 * dès qu'un champ local est vide ou absent.
 *
 * @param {{ localConfigKey?: string | null, storageImpl?: Storage | null }} [options]
 * @returns {{ athleteId: string, apiKey: string, source: "local" | "vault" | "mixed" | "none", configured: boolean }}
 */
export function resolveIntervalsCredentials({ localConfigKey = null, storageImpl = null } = {}) {
  const ls = storageImpl ?? (typeof localStorage !== "undefined" ? localStorage : null);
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
      // Config locale illisible -> fallback vault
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
 * Envoie un patch Wellness vers Intervals.icu en utilisant la config locale du module
 * avec fallback automatique vers `GLOBAL_ATHLETE_VAULT_V1`.
 * Ne lève jamais d'exception non gérée : retourne `{ ok, skipped, offline, status, source, message }`.
 */
export async function pushWellnessToIntervals(
  wellnessPatch,
  {
    dateIso = todayLocalIso(),
    localConfigKey = null,
    storageImpl = null,
    fetchImpl = globalThis.fetch,
    navigatorImpl = typeof navigator !== "undefined" ? navigator : null,
  } = {}
) {
  const creds = resolveIntervalsCredentials({ localConfigKey, storageImpl });
  if (!creds.configured || typeof fetchImpl !== "function") {
    return {
      ok: false,
      skipped: true,
      offline: false,
      status: 0,
      source: creds.source,
      message: "Intervals.icu non configuré (local uniquement).",
    };
  }
  if (navigatorImpl && navigatorImpl.onLine === false) {
    return {
      ok: false,
      skipped: true,
      offline: true,
      status: 0,
      source: creds.source,
      message: "Hors-ligne : enregistré localement.",
    };
  }

  const basic =
    typeof globalThis.btoa === "function"
      ? globalThis.btoa(`API_KEY:${creds.apiKey}`)
      : globalThis.Buffer.from(`API_KEY:${creds.apiKey}`).toString("base64");

  const url = `https://intervals.icu/api/v1/athlete/${encodeURIComponent(creds.athleteId)}/wellness/${encodeURIComponent(dateIso)}`;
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
      return {
        ok: false,
        skipped: false,
        offline: false,
        status: resp.status,
        source: creds.source,
        message: `Erreur Intervals.icu (HTTP ${resp.status})`,
      };
    }
    return {
      ok: true,
      skipped: false,
      offline: false,
      status: resp.status,
      source: creds.source,
      message: `Synchronisé Intervals.icu (${dateIso})`,
    };
  } catch {
    return {
      ok: false,
      skipped: false,
      offline: false,
      status: 0,
      source: creds.source,
      message: "Erreur réseau Intervals.icu (sauvé localement)",
    };
  }
}

/**
 * Formate un retour utilisateur clair et sûr (`textContent`) après sauvegarde + synchro.
 * @param {string} summary Résumé court de la mesure (ex: "CMJ 38.4 cm · SNC/Tendon GREEN").
 * @param {{ ledger?: object | null, outbox?: { flushed?: boolean }, intervals?: { ok?: boolean, skipped?: boolean, offline?: boolean, message?: string } }} syncRes
 * @returns {{ tone: "ok" | "warn" | "error", text: string }}
 */
export function formatReadinessFeedback(summary, syncRes) {
  const outboxLabel = syncRes?.outbox?.flushed ? "PC sync" : "en file";
  const ledgerLabel = syncRes?.ledger ? "Ledger OK" : "Local";
  const intervals = syncRes?.intervals ?? { ok: false, skipped: true, offline: false, message: "" };

  let tone = "ok";
  if (intervals.offline) {
    tone = "warn";
  } else if (!intervals.ok && !intervals.skipped) {
    tone = "error";
  } else if (intervals.skipped && intervals.message && intervals.message !== "Non requis") {
    tone = "warn";
  }

  const parts = [summary, ledgerLabel, `Outbox: ${outboxLabel}`];
  if (intervals.message && intervals.message !== "Non requis") {
    parts.push(intervals.message);
  }
  return { tone, text: parts.join(" · ") };
}

/**
 * Enregistre un résultat Readiness à la fois dans `ecosystemLedger` (`source="direct"`),
 * diffuse la mise à jour via `hubBridge.js`, pousse dans `unified_outbox` (`enqueueUnifiedEvent`)
 * et envoie optionnellement vers Intervals.icu.
 */
export async function commitReadinessMeasurement({
  sourceModule,
  eventType,
  dateIso = todayLocalIso(),
  payload,
  ledgerFlags = null,
  intervalsPatch = null,
  localConfigKey = null,
  dataClient = null,
  bridge = null,
  storageImpl = null,
  fetchImpl = globalThis.fetch,
  navigatorImpl = typeof navigator !== "undefined" ? navigator : null,
}) {
  let updatedLedger = null;
  if (ledgerFlags && typeof ledgerFlags === "object") {
    updatedLedger = updateReadinessFlags(ledgerFlags, storageImpl, { source: "direct" });
    const targetBridge = bridge ?? (typeof window !== "undefined" ? getHubBridge(sourceModule || "readiness") : null);
    try {
      targetBridge?.notifyLedgerUpdated?.({
        sourceModule: String(sourceModule ?? "readiness"),
        flags: { ...ledgerFlags },
        updatedAt: updatedLedger.readinessFlags?.updatedAt ?? null,
      });
    } catch {
      // Diffusion bus best-effort
    }
  }

  const enqueueFn = dataClient?.enqueueUnifiedEvent ?? enqueueUnifiedEvent;
  const outboxRes = await enqueueFn({
    source_module: sourceModule,
    event_type: eventType,
    event_date: dateIso,
    payload,
  });

  let intervalsRes = {
    ok: false,
    skipped: true,
    offline: false,
    status: 0,
    source: "none",
    message: "Non requis",
  };
  if (intervalsPatch && Object.keys(intervalsPatch).length > 0) {
    intervalsRes = await pushWellnessToIntervals(intervalsPatch, {
      dateIso,
      localConfigKey,
      storageImpl,
      fetchImpl,
      navigatorImpl,
    });
  }

  return { ledger: updatedLedger, outbox: outboxRes, intervals: intervalsRes };
}
