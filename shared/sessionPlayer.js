/**
 * Active Session Player 60 fps persistant détenu par l'App Shell (`shared/sessionPlayer.js`, Lot 3).
 * - Horloge monotone `performance.now()` + `requestAnimationFrame` (zéro dérive sur écran mobile verrouillé).
 * - Moteur audio WebAudio pré-schedulé + synthèse vocale optionnelle (`speechSynthesis`).
 * - Gestion `navigator.wakeLock` avec relâchement systématique à la pause / arrêt.
 * - Enveloppe Web Bluetooth persistante (FC GATT 0x180D + Oxymètre 0x1822) survivant aux changements de vue.
 * - Mini-barre persistante rendue en DOM déclaratif pur (`shared/dom.js`, zéro `innerHTML`).
 */

import { clearEl, h } from "./dom.js";

export const PLAYER_STATUS = Object.freeze({
  IDLE: "IDLE",
  RUNNING: "RUNNING",
  PAUSED: "PAUSED",
  COMPLETED: "COMPLETED",
});

const HR_SERVICE_UUID = 0x180d;
const HR_MEASUREMENT_CHAR_UUID = 0x2a37;
const PLX_SERVICE_UUID = 0x1822;
const PLX_CONTINUOUS_CHAR_UUID = 0x2a5f;

/**
 * Formate une durée en secondes en `MM:SS` (ou `HH:MM:SS` si >= 1h).
 * @param {number} totalSeconds
 * @returns {string}
 */
export function formatPlayerClock(totalSeconds) {
  const safe = Math.max(0, Math.ceil(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hrs > 0 ? `${String(hrs).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Normalise la liste des phases d'une séance.
 * @param {Array<Record<string, unknown>>} rawPhases
 */
function normalizePhases(rawPhases) {
  if (!Array.isArray(rawPhases)) return [];
  const out = [];
  for (let i = 0; i < rawPhases.length; i += 1) {
    const p = rawPhases[i];
    if (!p || typeof p !== "object") continue;
    const durationSec = Number(p.durationSec ?? p.duration ?? 0);
    if (!Number.isFinite(durationSec) || durationSec <= 0) continue;
    out.push({
      id: typeof p.id === "string" && p.id ? p.id : `phase_${i + 1}`,
      label: typeof p.label === "string" && p.label.trim() ? p.label.trim() : `Phase ${i + 1}`,
      kind: typeof p.kind === "string" && p.kind ? p.kind : "work",
      durationSec,
      cue: typeof p.cue === "string" ? p.cue : "",
      beepFreq: Number.isFinite(Number(p.beepFreq)) ? Number(p.beepFreq) : null,
      meta: p.meta && typeof p.meta === "object" ? { ...p.meta } : {},
    });
  }
  return out;
}

/**
 * Décode une trame GATT Heart Rate (0x2A37) légère pour le pont BLE persistant.
 * @param {DataView} view
 */
function decodeHrFrame(view) {
  if (!view || view.byteLength < 2) return { hr: null, rrMs: [] };
  const flags = view.getUint8(0);
  const isUint16 = (flags & 0x01) !== 0;
  const hasEnergy = (flags & 0x08) !== 0;
  const hasRr = (flags & 0x10) !== 0;
  let offset = 1;
  let hr = null;
  if (isUint16 && offset + 2 <= view.byteLength) {
    hr = view.getUint16(offset, true);
    offset += 2;
  } else {
    hr = view.getUint8(offset);
    offset += 1;
  }
  if (hasEnergy) offset += 2;
  const rrMs = [];
  if (hasRr) {
    while (offset + 2 <= view.byteLength) {
      const raw = view.getUint16(offset, true);
      offset += 2;
      const ms = Math.round((raw / 1024) * 1000);
      if (ms >= 300 && ms <= 2000) rrMs.push(ms);
    }
  }
  return { hr, rrMs };
}

/**
 * Calcule le RMSSD sur un buffer RR glissant.
 * @param {number[]} rrList
 * @returns {number | null}
 */
function computeRmssdQuick(rrList) {
  if (!Array.isArray(rrList) || rrList.length < 6) return null;
  let sumSq = 0;
  let count = 0;
  for (let i = 1; i < rrList.length; i += 1) {
    const diff = rrList[i] - rrList[i - 1];
    if (Math.abs(diff) <= rrList[i - 1] * 0.25) {
      sumSq += diff * diff;
      count += 1;
    }
  }
  if (count < 4) return null;
  return Math.round(Math.sqrt(sumSq / count) * 10) / 10;
}

/**
 * Crée une instance d'Active Session Player (singleton Shell ou instance testable sous Node.js).
 * @param {object} [options]
 * @param {() => number} [options.nowFn] Horloge monotone en ms (par défaut `performance.now`).
 * @param {(cb: FrameRequestCallback) => number} [options.rafFn]
 * @param {(id: number) => void} [options.cancelRafFn]
 * @param {Navigator | null} [options.navigatorRef]
 */
export function createSessionPlayer({
  nowFn = () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  rafFn = (cb) =>
    typeof globalThis.requestAnimationFrame === "function"
      ? globalThis.requestAnimationFrame(cb)
      : /** @type {any} */ (setTimeout(() => cb(nowFn()), 16)),
  cancelRafFn = (id) =>
    typeof globalThis.cancelAnimationFrame === "function"
      ? globalThis.cancelAnimationFrame(id)
      : clearTimeout(id),
  navigatorRef = typeof navigator !== "undefined" ? navigator : null,
} = {}) {
  /** @type {Set<(snapshot: ReturnType<typeof getState>) => void>} */
  const listeners = new Set();

  let status = PLAYER_STATUS.IDLE;
  let sessionId = null;
  let moduleId = null;
  let title = "";
  let phases = [];
  let phaseIndex = 0;
  let phaseStartedAtMs = 0;
  let phaseElapsedBeforePauseMs = 0;
  let totalElapsedSec = 0;
  let totalDurationSec = 0;
  let audioEnabled = true;
  let voiceEnabled = false;
  let meta = {};
  /** @type {((summary: Record<string, unknown>) => void) | null} */
  let onCompleteCb = null;

  /** @type {number | null} */
  let activeRafId = null;
  let lastCountdownBeepSec = -1;
  /** @type {AudioContext | null} */
  let audioCtx = null;
  /** @type {any} */
  let wakeLockSentinel = null;

  // État Web Bluetooth persistant inter-vues
  const bleState = {
    hrConnected: false,
    hrDeviceName: "",
    hrBpm: null,
    rmssdMs: null,
    rrBuffer: /** @type {number[]} */ ([]),
    oximeterConnected: false,
    oximeterDeviceName: "",
    spo2: null,
    pulseRate: null,
    _hrDevice: /** @type {any} */ (null),
    _oxDevice: /** @type {any} */ (null),
  };

  function ensureAudioContext() {
    if (!audioEnabled) return null;
    if (audioCtx) {
      if (audioCtx.state === "suspended" && typeof audioCtx.resume === "function") {
        audioCtx.resume().catch(() => {});
      }
      return audioCtx;
    }
    const Ctor = globalThis.AudioContext || /** @type {any} */ (globalThis).webkitAudioContext;
    if (typeof Ctor !== "function") return null;
    try {
      audioCtx = new Ctor();
      return audioCtx;
    } catch {
      return null;
    }
  }

  function playTone(freq = 660, durationSec = 0.12, gainPeak = 0.18) {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + durationSec + 0.02);
    } catch {
      // Audio bloqué par politique navigateur
    }
  }

  function speakCue(text) {
    if (!voiceEnabled || !text) return;
    try {
      const synth = globalThis.speechSynthesis;
      if (!synth || typeof globalThis.SpeechSynthesisUtterance !== "function") return;
      synth.cancel();
      const utt = new globalThis.SpeechSynthesisUtterance(String(text));
      utt.lang = "fr-FR";
      utt.rate = 1.05;
      synth.speak(utt);
    } catch {
      // Synthèse vocale indisponible
    }
  }

  async function acquireWakeLock() {
    try {
      if (navigatorRef?.wakeLock && typeof navigatorRef.wakeLock.request === "function") {
        if (!wakeLockSentinel) {
          wakeLockSentinel = await navigatorRef.wakeLock.request("screen");
          wakeLockSentinel?.addEventListener?.("release", () => {
            wakeLockSentinel = null;
          });
        }
      }
    } catch {
      wakeLockSentinel = null;
    }
  }

  function releaseWakeLock() {
    if (wakeLockSentinel && typeof wakeLockSentinel.release === "function") {
      const ref = wakeLockSentinel;
      wakeLockSentinel = null;
      ref.release().catch(() => {});
    }
  }

  function cancelLoop() {
    if (activeRafId !== null) {
      cancelRafFn(activeRafId);
      activeRafId = null;
    }
  }

  function computeCurrentPhaseElapsedSec(nowMs) {
    if (status === PLAYER_STATUS.IDLE || status === PLAYER_STATUS.COMPLETED) return 0;
    const elapsedMs =
      status === PLAYER_STATUS.PAUSED
        ? phaseElapsedBeforePauseMs
        : Math.max(0, nowMs - phaseStartedAtMs);
    return elapsedMs / 1000;
  }

  function computePriorPhasesDurationSec() {
    let sum = 0;
    for (let i = 0; i < phaseIndex && i < phases.length; i += 1) {
      sum += phases[i].durationSec;
    }
    return sum;
  }

  function getState() {
    const nowMs = nowFn();
    const currentPhase = phases[phaseIndex] || null;
    const phaseElapsedSec = currentPhase
      ? Math.min(currentPhase.durationSec, computeCurrentPhaseElapsedSec(nowMs))
      : 0;
    const phaseRemainingSec = currentPhase
      ? Math.max(0, currentPhase.durationSec - phaseElapsedSec)
      : 0;
    const priorSec = computePriorPhasesDurationSec();
    const effectiveTotalElapsed =
      status === PLAYER_STATUS.COMPLETED
        ? totalDurationSec
        : Math.min(totalDurationSec, priorSec + phaseElapsedSec);
    const totalRemainingSec = Math.max(0, totalDurationSec - effectiveTotalElapsed);

    return {
      status,
      sessionId,
      moduleId,
      title,
      phases,
      phaseIndex,
      phaseCount: phases.length,
      currentPhase,
      phaseElapsedSec,
      phaseRemainingSec,
      phaseProgress: currentPhase ? Math.min(1, phaseElapsedSec / currentPhase.durationSec) : 0,
      totalElapsedSec: effectiveTotalElapsed,
      totalDurationSec,
      totalRemainingSec,
      totalProgress: totalDurationSec > 0 ? Math.min(1, effectiveTotalElapsed / totalDurationSec) : 0,
      audioEnabled,
      voiceEnabled,
      meta,
      hasActiveTimer: activeRafId !== null,
      ble: {
        hrConnected: bleState.hrConnected,
        hrDeviceName: bleState.hrDeviceName,
        hrBpm: bleState.hrBpm,
        rmssdMs: bleState.rmssdMs,
        oximeterConnected: bleState.oximeterConnected,
        oximeterDeviceName: bleState.oximeterDeviceName,
        spo2: bleState.spo2,
        pulseRate: bleState.pulseRate,
      },
    };
  }

  function emit() {
    const snap = getState();
    for (const fn of listeners) {
      try {
        fn(snap);
      } catch {
        // Isoler les erreurs des vues abonnées
      }
    }
  }

  function announcePhaseStart(phase) {
    if (!phase) return;
    lastCountdownBeepSec = -1;
    const freq =
      phase.beepFreq ??
      (phase.kind === "work" ? 880 : phase.kind === "rest" ? 520 : 660);
    playTone(freq, 0.16, 0.2);
    speakCue(phase.cue || phase.label);
  }

  function finishSession() {
    cancelLoop();
    releaseWakeLock();
    status = PLAYER_STATUS.COMPLETED;
    totalElapsedSec = totalDurationSec;
    playTone(1046, 0.28, 0.22);
    speakCue("Séance terminée");
    const summary = {
      sessionId,
      moduleId,
      title,
      totalDurationSec,
      completedAt: new Date().toISOString(),
      meta: { ...meta },
      ble: {
        hrBpm: bleState.hrBpm,
        rmssdMs: bleState.rmssdMs,
        spo2: bleState.spo2,
      },
    };
    const cb = onCompleteCb;
    onCompleteCb = null;
    emit();
    if (typeof cb === "function") {
      try {
        cb(summary);
      } catch {
        // Callback erreur isolée
      }
    }
  }

  function tick(frameNowMs) {
    if (status !== PLAYER_STATUS.RUNNING) {
      activeRafId = null;
      return;
    }
    const nowMs = Number.isFinite(frameNowMs) ? frameNowMs : nowFn();
    let currentPhase = phases[phaseIndex];
    if (!currentPhase) {
      finishSession();
      return;
    }

    let elapsedSec = Math.max(0, (nowMs - phaseStartedAtMs) / 1000);
    while (currentPhase && elapsedSec >= currentPhase.durationSec) {
      const overshootMs = (elapsedSec - currentPhase.durationSec) * 1000;
      phaseIndex += 1;
      currentPhase = phases[phaseIndex];
      if (!currentPhase) {
        finishSession();
        return;
      }
      phaseStartedAtMs = nowMs - overshootMs;
      announcePhaseStart(currentPhase);
      elapsedSec = Math.max(0, (nowMs - phaseStartedAtMs) / 1000);
    }

    const remCeil = Math.ceil(currentPhase.durationSec - elapsedSec);
    if (remCeil <= 3 && remCeil >= 1 && remCeil !== lastCountdownBeepSec) {
      lastCountdownBeepSec = remCeil;
      playTone(440, 0.08, 0.14);
    }

    emit();
    if (status === PLAYER_STATUS.RUNNING) {
      activeRafId = rafFn(tick);
    }
  }

  /**
   * Démarre une séance multi-phases.
   * @param {object} sessionSpec
   */
  function start(sessionSpec = {}) {
    const normalized = normalizePhases(sessionSpec.phases);
    if (normalized.length === 0) {
      throw new Error("SessionPlayer.start requiert au moins une phase avec durationSec > 0.");
    }
    cancelLoop();
    sessionId =
      typeof sessionSpec.sessionId === "string" && sessionSpec.sessionId
        ? sessionSpec.sessionId
        : `sess_${Date.now().toString(36)}`;
    moduleId = typeof sessionSpec.moduleId === "string" ? sessionSpec.moduleId : null;
    title = typeof sessionSpec.title === "string" && sessionSpec.title ? sessionSpec.title : "Séance active";
    phases = normalized;
    phaseIndex = 0;
    totalDurationSec = phases.reduce((acc, p) => acc + p.durationSec, 0);
    totalElapsedSec = 0;
    phaseElapsedBeforePauseMs = 0;
    phaseStartedAtMs = nowFn();
    audioEnabled = sessionSpec.audioEnabled !== false;
    voiceEnabled = Boolean(sessionSpec.voiceEnabled);
    meta = sessionSpec.meta && typeof sessionSpec.meta === "object" ? { ...sessionSpec.meta } : {};
    onCompleteCb = typeof sessionSpec.onComplete === "function" ? sessionSpec.onComplete : null;
    status = PLAYER_STATUS.RUNNING;

    acquireWakeLock();
    announcePhaseStart(phases[0]);
    emit();
    activeRafId = rafFn(tick);
    return getState();
  }

  function pause() {
    if (status !== PLAYER_STATUS.RUNNING) return getState();
    cancelLoop();
    phaseElapsedBeforePauseMs = Math.max(0, nowFn() - phaseStartedAtMs);
    status = PLAYER_STATUS.PAUSED;
    releaseWakeLock();
    emit();
    return getState();
  }

  function resume() {
    if (status !== PLAYER_STATUS.PAUSED) return getState();
    phaseStartedAtMs = nowFn() - phaseElapsedBeforePauseMs;
    status = PLAYER_STATUS.RUNNING;
    acquireWakeLock();
    emit();
    activeRafId = rafFn(tick);
    return getState();
  }

  function skipPhase() {
    if (status !== PLAYER_STATUS.RUNNING && status !== PLAYER_STATUS.PAUSED) {
      return getState();
    }
    phaseIndex += 1;
    phaseElapsedBeforePauseMs = 0;
    phaseStartedAtMs = nowFn();
    if (phaseIndex >= phases.length) {
      finishSession();
      return getState();
    }
    announcePhaseStart(phases[phaseIndex]);
    emit();
    return getState();
  }

  function stop() {
    cancelLoop();
    releaseWakeLock();
    status = PLAYER_STATUS.IDLE;
    sessionId = null;
    moduleId = null;
    title = "";
    phases = [];
    phaseIndex = 0;
    phaseStartedAtMs = 0;
    phaseElapsedBeforePauseMs = 0;
    totalElapsedSec = 0;
    totalDurationSec = 0;
    meta = {};
    onCompleteCb = null;
    lastCountdownBeepSec = -1;
    emit();
    return getState();
  }

  function setOptions({ audio, voice } = {}) {
    if (typeof audio === "boolean") audioEnabled = audio;
    if (typeof voice === "boolean") voiceEnabled = voice;
    emit();
  }

  async function connectBleHr() {
    if (!navigatorRef?.bluetooth || typeof navigatorRef.bluetooth.requestDevice !== "function") {
      throw new Error("Web Bluetooth indisponible sur ce navigateur.");
    }
    const device = await navigatorRef.bluetooth.requestDevice({
      filters: [{ services: [HR_SERVICE_UUID] }],
    });
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(HR_SERVICE_UUID);
    const char = await service.getCharacteristic(HR_MEASUREMENT_CHAR_UUID);
    bleState._hrDevice = device;
    bleState.hrConnected = true;
    bleState.hrDeviceName = device.name || "Capteur FC";
    device.addEventListener("gattserverdisconnected", () => {
      bleState.hrConnected = false;
      bleState.hrBpm = null;
      emit();
    });
    char.addEventListener("characteristicvaluechanged", (ev) => {
      const val = ev?.target?.value;
      if (!val) return;
      const decoded = decodeHrFrame(val);
      if (decoded.hr !== null) bleState.hrBpm = decoded.hr;
      if (decoded.rrMs.length > 0) {
        bleState.rrBuffer.push(...decoded.rrMs);
        if (bleState.rrBuffer.length > 60) {
          bleState.rrBuffer.splice(0, bleState.rrBuffer.length - 60);
        }
        bleState.rmssdMs = computeRmssdQuick(bleState.rrBuffer);
      }
      emit();
    });
    await char.startNotifications();
    emit();
    return getState().ble;
  }

  async function connectBleOximeter() {
    if (!navigatorRef?.bluetooth || typeof navigatorRef.bluetooth.requestDevice !== "function") {
      throw new Error("Web Bluetooth indisponible sur ce navigateur.");
    }
    const device = await navigatorRef.bluetooth.requestDevice({
      filters: [{ services: [PLX_SERVICE_UUID] }, { services: [HR_SERVICE_UUID] }],
    });
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(PLX_SERVICE_UUID);
    const char = await service.getCharacteristic(PLX_CONTINUOUS_CHAR_UUID);
    bleState._oxDevice = device;
    bleState.oximeterConnected = true;
    bleState.oximeterDeviceName = device.name || "Oxymètre BLE";
    device.addEventListener("gattserverdisconnected", () => {
      bleState.oximeterConnected = false;
      bleState.spo2 = null;
      emit();
    });
    char.addEventListener("characteristicvaluechanged", (ev) => {
      const view = ev?.target?.value;
      if (!view || view.byteLength < 2) return;
      const spo2Byte = view.getUint8(1);
      if (spo2Byte >= 50 && spo2Byte <= 100) bleState.spo2 = spo2Byte;
      if (view.byteLength >= 3) {
        const pr = view.getUint8(2);
        if (pr >= 25 && pr <= 250) bleState.pulseRate = pr;
      }
      emit();
    });
    await char.startNotifications();
    emit();
    return getState().ble;
  }

  function disconnectBle() {
    try {
      bleState._hrDevice?.gatt?.disconnect?.();
    } catch {
      // ignore
    }
    try {
      bleState._oxDevice?.gatt?.disconnect?.();
    } catch {
      // ignore
    }
    bleState.hrConnected = false;
    bleState.oximeterConnected = false;
    bleState.hrBpm = null;
    bleState.rmssdMs = null;
    bleState.spo2 = null;
    bleState.pulseRate = null;
    bleState.rrBuffer = [];
    emit();
  }

  /**
   * Abonne une vue ou la mini-barre aux mises à jour d'état.
   * @param {(state: ReturnType<typeof getState>) => void} fn
   * @returns {() => void}
   */
  function subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    listeners.add(fn);
    fn(getState());
    return () => {
      listeners.delete(fn);
    };
  }

  /**
   * Monte la mini-barre persistante en bas de l'App Shell.
   * @param {HTMLElement} hostEl
   * @param {{ onOpenModule?: (moduleId: string) => void, doc?: Document }} [opts]
   */
  function mountMiniBar(hostEl, { onOpenModule = null, doc = undefined } = {}) {
    if (!hostEl) return () => {};

    let latestSnap = getState();
    const clockEl = h("span", { __doc: doc, className: "session-minibar-clock" }, "00:00");
    const titleEl = h("strong", { __doc: doc, className: "session-minibar-title" }, "");
    const phaseEl = h("span", { __doc: doc, className: "session-minibar-phase" }, "");
    const toggleBtn = h(
      "button",
      {
        __doc: doc,
        type: "button",
        className: "btn btn-sm",
        onClick: () => (latestSnap.status === PLAYER_STATUS.RUNNING ? pause() : resume()),
      },
      "⏸ Pause"
    );
    const openBtn = h(
      "button",
      {
        __doc: doc,
        type: "button",
        className: "btn btn-sm btn-primary",
        onClick: () => {
          if (latestSnap.moduleId && typeof onOpenModule === "function") {
            onOpenModule(latestSnap.moduleId);
          }
        },
      },
      "Ouvrir"
    );
    const stopBtn = h(
      "button",
      {
        __doc: doc,
        type: "button",
        className: "btn btn-sm btn-ghost",
        "aria-label": "Arrêter la séance",
        onClick: () => stop(),
      },
      "■ Stop"
    );

    const bar = h(
      "div",
      { __doc: doc, className: "session-minibar-inner", role: "region", "aria-label": "Séance active" },
      h(
        "div",
        { __doc: doc, className: "session-minibar-info" },
        clockEl,
        h("div", { __doc: doc, className: "session-minibar-meta" }, titleEl, phaseEl)
      ),
      h("div", { __doc: doc, className: "session-minibar-actions" }, toggleBtn, openBtn, stopBtn)
    );

    clearEl(hostEl);
    hostEl.appendChild(bar);
    hostEl.hidden = true;

    const renderBar = (snap) => {
      latestSnap = snap;
      const visible =
        snap.status === PLAYER_STATUS.RUNNING || snap.status === PLAYER_STATUS.PAUSED;
      hostEl.hidden = !visible;
      if (!visible) return;

      const phaseLabel = snap.currentPhase ? snap.currentPhase.label : snap.title;
      const bleTag = snap.ble.hrConnected && snap.ble.hrBpm
        ? ` · ❤ ${snap.ble.hrBpm} bpm`
        : snap.ble.oximeterConnected && snap.ble.spo2
        ? ` · SpO2 ${snap.ble.spo2}%`
        : "";

      clockEl.textContent = formatPlayerClock(snap.phaseRemainingSec);
      titleEl.textContent = snap.title || "";
      phaseEl.textContent = `${phaseLabel} (${snap.phaseIndex + 1}/${snap.phaseCount})${bleTag}`;
      toggleBtn.textContent = snap.status === PLAYER_STATUS.RUNNING ? "⏸ Pause" : "▶ Reprendre";
      openBtn.hidden = !(snap.moduleId && typeof onOpenModule === "function");
    };

    return subscribe(renderBar);
  }

  return {
    start,
    pause,
    resume,
    stop,
    skipPhase,
    setOptions,
    getState,
    subscribe,
    mountMiniBar,
    connectBleHr,
    connectBleOximeter,
    disconnectBle,
    playTone,
  };
}

/** @type {ReturnType<typeof createSessionPlayer> | null} */
let sharedPlayerSingleton = null;

/**
 * Retourne le singleton Active Session Player détenu par l'App Shell.
 */
export function getSessionPlayer() {
  if (!sharedPlayerSingleton) {
    sharedPlayerSingleton = createSessionPlayer();
  }
  return sharedPlayerSingleton;
}
