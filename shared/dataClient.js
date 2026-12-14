/**
 * Client Dual-Mode PC / Mobile orchestré par le Shell (`shared/dataClient.js`, Lot 1).
 * 1. `LIVE_PC` : sondage rapide (600 ms) vers `sport-core serve` (`127.0.0.1:8091` ou `https://*.ts.net`),
 *    chargement `GET /api/v1/bootstrap`, cache `sport_hub_db_v2`, flush `unified_outbox`.
 * 2. `DRIVE_SNAPSHOT` : repli automatique via `pullJsonSnapshotFromDrive` + déchiffrement WebCrypto AES-GCM.
 * 3. `OFFLINE_CACHE` : dernier snapshot valide depuis `sport_hub_db_v2` avec horodatage de fraîcheur.
 */

import { decryptJsonPayload, encryptJsonPayload, isEncryptedEnvelope } from "./cryptoSync.js";
import { getSportHubDb } from "./db.js";
import { pullJsonSnapshotFromDrive, pushJsonSnapshotToDrive } from "./driveSync.js";
import { HUB_EVENTS } from "./hubBridge.js";
import { loadVault } from "./vault.js";

export const DATA_MODES = Object.freeze({
  LIVE_PC: "LIVE_PC",
  TOKEN_REQUIRED: "TOKEN_REQUIRED",
  DRIVE_SNAPSHOT: "DRIVE_SNAPSHOT",
  OFFLINE_CACHE: "OFFLINE_CACHE",
});

export const DEFAULT_SPORT_CORE_URL = "http://127.0.0.1:8091";
export const DEFAULT_PROBE_TIMEOUT_MS = 600;
export const DEFAULT_API_TIMEOUT_MS = 8000;
export const DRIVE_BUNDLE_SNAPSHOT_KEY = "sport_hub_bundle_v1";
export const SNAPSHOT_RECORD_ID = "sport_hub_bundle_v1";

/**
 * Résout l'URL SportCore par défaut : utilise `window.location.origin` si servi localement
 * (`127.0.0.1`, `localhost`, `::1`), sinon `DEFAULT_SPORT_CORE_URL`.
 * @param {string} [raw=""]
 */
export function resolveSportCoreUrl(raw = "") {
  const cleaned = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
  if (cleaned) return cleaned;
  if (typeof window !== "undefined" && window.location) {
    const host = String(window.location.hostname || "").toLowerCase();
    const proto = String(window.location.protocol || "").toLowerCase();
    if (
      (proto === "http:" || proto === "https:") &&
      (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]")
    ) {
      return String(window.location.origin || "").replace(/\/+$/, "") || DEFAULT_SPORT_CORE_URL;
    }
  }
  return DEFAULT_SPORT_CORE_URL;
}

function normalizeBaseUrl(raw) {
  return resolveSportCoreUrl(raw);
}

function generateEventUuid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID().replace(/-/g, "");
  }
  return `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function todayIsoDate() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(50, timeoutMs));
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Crée un orchestrateur de synchronisation Dual-Mode injectable pour le Shell et les tests.
 * @param {object} [options]
 * @param {ReturnType<typeof getSportHubDb>} [options.db]
 * @param {Storage | null} [options.storageImpl=null]
 * @param {typeof globalThis.fetch} [options.fetchImpl=globalThis.fetch]
 * @param {{ publish?: (type: string, payload?: Record<string, unknown>) => void } | null} [options.bridge=null]
 * @param {number} [options.probeTimeoutMs=600]
 */
export function createDataClient({
  db = null,
  storageImpl = null,
  fetchImpl = globalThis.fetch,
  bridge = null,
  probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
} = {}) {
  const targetDb = db || getSportHubDb();

  async function getCachedBootstrapBundle() {
    const rec = await targetDb.getRecord("lakehouse_snapshots", SNAPSHOT_RECORD_ID);
    if (!rec || !rec.bundle || typeof rec.bundle !== "object") {
      return null;
    }
    return {
      bundle: /** @type {Record<string, unknown>} */ (rec.bundle),
      fetchedAt: typeof rec.fetchedAt === "string" ? rec.fetchedAt : rec.updatedAt || null,
      sourceMode: typeof rec.sourceMode === "string" ? rec.sourceMode : DATA_MODES.OFFLINE_CACHE,
    };
  }

  async function saveBootstrapCache(bundle, sourceMode) {
    const fetchedAt = new Date().toISOString();
    await targetDb.putRecord("lakehouse_snapshots", {
      id: SNAPSHOT_RECORD_ID,
      sourceMode,
      fetchedAt,
      bundle,
    });
    if (bridge && typeof bridge.publish === "function") {
      bridge.publish(HUB_EVENTS.SNAPSHOT_UPDATED, { mode: sourceMode, fetchedAt });
    }
    return fetchedAt;
  }

  async function probeLiveApi(baseUrl) {
    if (typeof fetchImpl !== "function") return false;
    try {
      const resp = await fetchWithTimeout(
        fetchImpl,
        `${baseUrl}/api/v1/health`,
        { method: "GET", headers: { Accept: "application/json" } },
        probeTimeoutMs
      );
      if (!resp.ok) return false;
      const health = await resp.json();
      return Boolean(health && health.status === "ok" && health.db_exists !== false);
    } catch {
      return false;
    }
  }

  async function flushUnifiedOutbox({ vaultOverride = null } = {}) {
    const vault = vaultOverride || loadVault(storageImpl);
    const baseUrl = normalizeBaseUrl(vault.sportCoreUrl);
    const token = String(vault.sportCoreToken ?? "").trim();
    if (!token || typeof fetchImpl !== "function") {
      return { flushed: 0, remaining: await targetDb.countRecords("unified_outbox") };
    }

    const records = await targetDb.getAllRecords("unified_outbox");
    const validEvents = [];
    const idByUuid = new Map();
    for (const rec of records) {
      const evUuid = String(rec.event_uuid || rec.external_id || "").replace(/[^A-Za-z0-9_-]/g, "");
      if (evUuid.length < 8) continue;
      idByUuid.set(evUuid, String(rec.id));
      validEvents.push({
        event_uuid: evUuid.slice(0, 128),
        source_module: String(rec.source_module || rec.source || "shell")
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, "")
          .slice(0, 48) || "shell",
        event_type: String(rec.event_type || "field_event")
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, "")
          .slice(0, 48) || "field_event",
        event_date:
          typeof rec.event_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rec.event_date)
            ? rec.event_date
            : todayIsoDate(),
        payload:
          rec.payload && typeof rec.payload === "object" && !Array.isArray(rec.payload)
            ? rec.payload
            : {},
      });
    }

    if (validEvents.length === 0) {
      return { flushed: 0, remaining: records.length };
    }

    const resp = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/api/v1/ingest/outbox`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-SportCore-Token": token,
        },
        body: JSON.stringify({ events: validEvents }),
      },
      DEFAULT_API_TIMEOUT_MS
    );

    if (!resp.ok) {
      throw new Error(`Échec flush Outbox SportCore (HTTP ${resp.status}).`);
    }
    const body = await resp.json();
    let flushed = 0;
    for (const item of Array.isArray(body?.results) ? body.results : []) {
      const recId = idByUuid.get(item.event_uuid);
      if (recId && (item.status === "ingested" || item.already_ingested === true)) {
        await targetDb.deleteRecord("unified_outbox", recId);
        flushed += 1;
      }
    }
    return {
      flushed,
      remaining: await targetDb.countRecords("unified_outbox"),
    };
  }

  /**
   * Synchronise selon la cascade Dual-Mode : `LIVE_PC` -> `DRIVE_SNAPSHOT` -> `OFFLINE_CACHE`.
   */
  async function syncDataSource() {
    const vault = loadVault(storageImpl);
    const baseUrl = normalizeBaseUrl(vault.sportCoreUrl);
    const token = String(vault.sportCoreToken ?? "").trim();

    // 1. Mode LIVE_PC (API locale 127.0.0.1:8091 / window.location.origin ou Tailscale https://*.ts.net)
    let pcAuthRequired = false;
    if (await probeLiveApi(baseUrl)) {
      if (!token) {
        pcAuthRequired = true;
      } else {
        try {
          const bootResp = await fetchWithTimeout(
            fetchImpl,
            `${baseUrl}/api/v1/bootstrap`,
            {
              method: "GET",
              headers: {
                Accept: "application/json",
                "X-SportCore-Token": token,
              },
            },
            DEFAULT_API_TIMEOUT_MS
          );
          if (bootResp.ok) {
            const bundle = await bootResp.json();
            const fetchedAt = await saveBootstrapCache(bundle, DATA_MODES.LIVE_PC);
            let flushedCount = 0;
            try {
              const flushRes = await flushUnifiedOutbox({ vaultOverride: vault });
              flushedCount = flushRes.flushed;
            } catch {
              // L'outbox sera rejouée au prochain cycle
            }
            return {
              mode: DATA_MODES.LIVE_PC,
              bundle,
              fetchedAt,
              flushedCount,
              error: null,
            };
          }
          if (bootResp.status === 401 || bootResp.status === 403) {
            pcAuthRequired = true;
          }
        } catch {
          // Bascule transparente vers DRIVE_SNAPSHOT
        }
      }
    }

    // 2. Mode DRIVE_SNAPSHOT (repli chiffré AES-GCM via webhook Google Drive)
    const driveUrl = String(vault.DRIVE_WEBHOOK_URL ?? "").trim();
    const passphrase = String(vault.syncPassphrase ?? "").trim();
    if (driveUrl && passphrase && typeof fetchImpl === "function") {
      try {
        const pulled = await pullJsonSnapshotFromDrive({
          webhookUrl: driveUrl,
          secret: String(vault.DRIVE_WEBHOOK_SECRET ?? "").trim(),
          snapshotKey: DRIVE_BUNDLE_SNAPSHOT_KEY,
          fetchImpl,
          requireAppsScript: false,
        });
        if (pulled.found && pulled.data && isEncryptedEnvelope(pulled.data)) {
          const bundle = await decryptJsonPayload(pulled.data, passphrase);
          const fetchedAt = await saveBootstrapCache(bundle, DATA_MODES.DRIVE_SNAPSHOT);
          return {
            mode: DATA_MODES.DRIVE_SNAPSHOT,
            bundle,
            fetchedAt,
            flushedCount: 0,
            error: null,
          };
        }
      } catch {
        // Bascule transparente vers OFFLINE_CACHE
      }
    }

    // 3. Mode TOKEN_REQUIRED (PC joignable mais token manquant/invalide) ou OFFLINE_CACHE
    const cached = await getCachedBootstrapBundle();
    return {
      mode: pcAuthRequired ? DATA_MODES.TOKEN_REQUIRED : DATA_MODES.OFFLINE_CACHE,
      bundle: cached?.bundle ?? null,
      fetchedAt: cached?.fetchedAt ?? null,
      flushedCount: 0,
      error: pcAuthRequired ? "token_required" : null,
    };
  }

  /**
   * Chiffre le bundle courant en AES-GCM 256 bits et le pousse sur Google Drive pour le Pixel.
   */
  async function pushEncryptedMobileSnapshot(explicitBundle = null) {
    const vault = loadVault(storageImpl);
    const driveUrl = String(vault.DRIVE_WEBHOOK_URL ?? "").trim();
    const passphrase = String(vault.syncPassphrase ?? "").trim();
    if (!driveUrl || !passphrase) {
      throw new Error(
        "Configurez l'URL Webhook Google Drive et la phrase secrète AES-GCM dans Paramètres."
      );
    }
    const bundle = explicitBundle || (await getCachedBootstrapBundle())?.bundle;
    if (!bundle) {
      throw new Error("Aucun bundle Lakehouse disponible à chiffrer et pousser.");
    }
    const envelope = await encryptJsonPayload(bundle, passphrase);
    const res = await pushJsonSnapshotToDrive({
      webhookUrl: driveUrl,
      secret: String(vault.DRIVE_WEBHOOK_SECRET ?? "").trim(),
      snapshotKey: DRIVE_BUNDLE_SNAPSHOT_KEY,
      filename: `${DRIVE_BUNDLE_SNAPSHOT_KEY}.json`,
      payload: envelope,
      app: "sport-hub",
      timeoutMs: 30000,
      fetchImpl,
      requireAppsScript: false,
    });
    return { ok: true, fileName: res.fileName, encrypted: true };
  }

  /**
   * Normalise et empile un événement terrain dans `unified_outbox`, puis tente un flush opportuniste.
   */
  async function enqueueUnifiedEvent({
    event_uuid = "",
    source_module,
    event_type,
    event_date = todayIsoDate(),
    payload = {},
    autoFlush = true,
  }) {
    const uuid =
      typeof event_uuid === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(event_uuid.trim())
        ? event_uuid.trim()
        : generateEventUuid();
    const record = {
      id: `outbox:${uuid}`,
      event_uuid: uuid,
      source_module: String(source_module || "shell").toLowerCase(),
      event_type: String(event_type || "field_event").toLowerCase(),
      event_date:
        typeof event_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(event_date)
          ? event_date
          : todayIsoDate(),
      payload: payload && typeof payload === "object" ? payload : {},
      createdAt: new Date().toISOString(),
    };
    await targetDb.putRecord("unified_outbox", record);

    let flushed = 0;
    if (autoFlush) {
      try {
        const res = await flushUnifiedOutbox();
        flushed = res.flushed;
      } catch {
        // Conservé dans unified_outbox jusqu'au prochain retour réseau
      }
    }
    return { event_uuid: uuid, queued: flushed === 0, flushed };
  }

  /**
   * Déclenche une synchronisation Lakehouse complète 1-clic (`POST /api/v1/sync/run`) sur PC.
   */
  async function triggerLakehouseSync({ vaultOverride = null, timeoutMs = 120_000 } = {}) {
    const vault = vaultOverride || loadVault(storageImpl);
    const baseUrl = normalizeBaseUrl(vault.sportCoreUrl);
    const token = String(vault.sportCoreToken ?? "").trim();
    if (!token || typeof fetchImpl !== "function") {
      throw new Error("Mode LIVE_PC requis (configure URL + Token SportCore dans Paramètres ⚙).");
    }
    const resp = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/api/v1/sync/run`,
      {
        method: "POST",
        headers: { Accept: "application/json", "X-SportCore-Token": token },
      },
      timeoutMs
    );
    if (resp.status === 409) {
      throw new Error("Une synchronisation Lakehouse est déjà en cours.");
    }
    if (!resp.ok) {
      let detail = "";
      try {
        const errJson = await resp.json();
        if (errJson && typeof errJson.detail === "string" && errJson.detail.trim()) {
          detail = ` — ${errJson.detail.trim()}`;
        }
      } catch {
        // Ignorer si corps non-JSON
      }
      throw new Error(`Échec synchronisation Lakehouse (HTTP ${resp.status})${detail}.`);
    }
    const data = await resp.json();
    let fetchedAt = data?.synced_at || new Date().toISOString();
    if (data?.bootstrap && typeof data.bootstrap === "object") {
      fetchedAt = await saveBootstrapCache(data.bootstrap, DATA_MODES.LIVE_PC);
    }
    return {
      ok: Boolean(data?.ok),
      partial: Boolean(data?.partial),
      warnings: Array.isArray(data?.warnings) ? data.warnings : [],
      syncedAt: fetchedAt,
      summary: data?.summary || {},
      bundle: data?.bootstrap || null,
    };
  }

  return {
    syncDataSource,
    triggerLakehouseSync,
    pushEncryptedMobileSnapshot,
    enqueueUnifiedEvent,
    flushUnifiedOutbox,
    getCachedBootstrapBundle,
  };
}

const defaultDataClient = createDataClient();
export const syncDataSource = defaultDataClient.syncDataSource;
export const triggerLakehouseSync = defaultDataClient.triggerLakehouseSync;
export const pushEncryptedMobileSnapshot = defaultDataClient.pushEncryptedMobileSnapshot;
export const enqueueUnifiedEvent = defaultDataClient.enqueueUnifiedEvent;
export const flushUnifiedOutbox = defaultDataClient.flushUnifiedOutbox;
export const getCachedBootstrapBundle = defaultDataClient.getCachedBootstrapBundle;
