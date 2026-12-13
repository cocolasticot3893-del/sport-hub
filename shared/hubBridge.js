/**
 * Bus léger même origine entre l'App Shell Sport Hub et les modules en iframe.
 * Notifie les mises à jour de `GLOBAL_ATHLETE_VAULT_V1` et `ECOSYSTEM_ACTIVITY_LEDGER_V1`.
 * Zéro dépendance externe — compatible navigateur et Node.js ESM.
 */

export const HUB_CHANNEL_NAME = "SPORT_HUB_BRIDGE_V1";
export const HUB_EVENTS = Object.freeze({
  VAULT_UPDATED: "VAULT_UPDATED",
  LEDGER_UPDATED: "LEDGER_UPDATED",
  MODULE_READY: "MODULE_READY",
  SNAPSHOT_UPDATED: "SNAPSHOT_UPDATED",
});

const VALID_TYPES = new Set(Object.values(HUB_EVENTS));

/**
 * Construit une enveloppe de message normalisée.
 * @param {string} type
 * @param {Record<string, unknown>} [payload={}]
 * @param {string} [source="shell"]
 */
export function createBridgeMessage(type, payload = {}, source = "shell") {
  if (!VALID_TYPES.has(type)) {
    throw new Error(`Type d'événement Hub inconnu : ${String(type)}`);
  }
  const safePayload =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? { ...payload }
      : {};
  return {
    channel: HUB_CHANNEL_NAME,
    type,
    source: typeof source === "string" && source.trim() ? source.trim() : "shell",
    payload: safePayload,
    at: new Date().toISOString(),
  };
}

/**
 * Vérifie qu'un message brut provient bien du bus Sport Hub.
 * @param {unknown} data
 * @returns {boolean}
 */
export function isHubBridgeMessage(data) {
  return Boolean(
    data &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      data.channel === HUB_CHANNEL_NAME &&
      VALID_TYPES.has(data.type)
  );
}

/**
 * Crée une instance de bus (avec BroadcastChannel + postMessage même origine + fallback mémoire).
 * @param {object} [options]
 * @param {string} [options.source="shell"]
 * @param {string} [options.channelName=HUB_CHANNEL_NAME]
 * @param {typeof globalThis.BroadcastChannel | null} [options.BroadcastChannelImpl]
 * @param {Window | null} [options.windowImpl]
 */
export function createHubBridge({
  source = "shell",
  channelName = HUB_CHANNEL_NAME,
  BroadcastChannelImpl = typeof globalThis !== "undefined"
    ? globalThis.BroadcastChannel ?? null
    : null,
  windowImpl = typeof window !== "undefined" ? window : null,
} = {}) {
  /** @type {Set<(msg: ReturnType<typeof createBridgeMessage>) => void>} */
  const listeners = new Set();
  /** @type {BroadcastChannel | null} */
  let bc = null;

  if (typeof BroadcastChannelImpl === "function") {
    try {
      bc = new BroadcastChannelImpl(channelName);
    } catch {
      bc = null;
    }
  }

  function dispatch(msg) {
    if (!isHubBridgeMessage(msg)) return;
    for (const fn of listeners) {
      try {
        fn(msg);
      } catch {
        // Un listener défaillant ne doit jamais casser le bus
      }
    }
  }

  function onBroadcastMessage(event) {
    dispatch(event?.data);
  }

  function onWindowMessage(event) {
    if (
      windowImpl?.location?.origin &&
      event?.origin &&
      event.origin !== windowImpl.location.origin
    ) {
      return;
    }
    dispatch(event?.data);
  }

  function onStorageEvent(event) {
    if (!event?.key) return;
    if (event.key === "GLOBAL_ATHLETE_VAULT_V1") {
      dispatch(createBridgeMessage(HUB_EVENTS.VAULT_UPDATED, { key: event.key }, "storage"));
    } else if (event.key === "ECOSYSTEM_ACTIVITY_LEDGER_V1") {
      dispatch(createBridgeMessage(HUB_EVENTS.LEDGER_UPDATED, { key: event.key }, "storage"));
    }
  }

  if (bc) {
    bc.addEventListener("message", onBroadcastMessage);
  }
  if (windowImpl && typeof windowImpl.addEventListener === "function") {
    windowImpl.addEventListener("message", onWindowMessage);
    windowImpl.addEventListener("storage", onStorageEvent);
  }

  function publish(type, payload = {}) {
    const msg = createBridgeMessage(type, payload, source);
    if (bc) {
      try {
        bc.postMessage(msg);
      } catch {
        // Canal fermé
      }
    }
    const targetOrigin = windowImpl?.location?.origin;
    if (
      windowImpl &&
      windowImpl.parent &&
      windowImpl.parent !== windowImpl &&
      typeof windowImpl.parent.postMessage === "function" &&
      targetOrigin &&
      targetOrigin !== "null"
    ) {
      try {
        windowImpl.parent.postMessage(msg, targetOrigin);
      } catch {
        // Ignorer si contexte restreint
      }
    }
    dispatch(msg);
    return msg;
  }

  function subscribe(listener) {
    if (typeof listener !== "function") {
      throw new Error("hubBridge.subscribe requiert une fonction callback.");
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function close() {
    listeners.clear();
    if (bc) {
      bc.removeEventListener("message", onBroadcastMessage);
      try {
        bc.close();
      } catch {
        // Déjà fermé
      }
      bc = null;
    }
    if (windowImpl && typeof windowImpl.removeEventListener === "function") {
      windowImpl.removeEventListener("message", onWindowMessage);
      windowImpl.removeEventListener("storage", onStorageEvent);
    }
  }

  return {
    channelName,
    source,
    publish,
    notifyVaultUpdated: (payload = {}) => publish(HUB_EVENTS.VAULT_UPDATED, payload),
    notifyLedgerUpdated: (payload = {}) => publish(HUB_EVENTS.LEDGER_UPDATED, payload),
    notifyModuleReady: (moduleId) =>
      publish(HUB_EVENTS.MODULE_READY, { moduleId: String(moduleId ?? "") }),
    subscribe,
    close,
  };
}

let singletonBridge = null;

/** Retourne le bus singleton par défaut dans le contexte courant. */
export function getHubBridge(source = "module") {
  if (!singletonBridge) {
    singletonBridge = createHubBridge({ source });
  }
  return singletonBridge;
}
