/**
 * Vue SPA native WebMental (`modules/seances/webmental/view.js`, Lot 3).
 * - Réutilise `catalog.js` (`PROTOCOLS`), `engine.js` (`selectJitaiProtocol`, `buildPettlepScript`), `betEngine.js`.
 * - Branche le capteur BLE FC/RMSSD et le chrono sur le singleton `shared/sessionPlayer.js`.
 * - Remonte vers `ecosystemLedger` + `enqueueUnifiedEvent({ source_module: "webmental", event_type: "mental_session_completed" })`.
 */

import { clearEl, h } from "../../../shared/dom.js";
import { formatPlayerClock, getSessionPlayer, PLAYER_STATUS } from "../../../shared/sessionPlayer.js";
import { JITAI_CONTEXTS, PROTOCOLS } from "./catalog.js";
import { buildPettlepScript, selectJitaiProtocol } from "./engine.js";
import { generateBetTrial } from "./betEngine.js";

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {(() => void) | null} */
let unsubscribePlayer = null;

function getProtocolTitle(proto) {
  return String(proto?.title || proto?.name || proto?.id || "Protocole Mental");
}

function formatProtocolDuration(proto) {
  const sec = Number(proto?.durationSec ?? (proto?.durationMin ?? 5) * 60);
  if (!Number.isFinite(sec) || sec <= 0) return "5 min";
  if (sec < 60) return `${Math.round(sec)} s`;
  const mins = Math.round(sec / 60);
  return `${mins} min`;
}

function getProtocolCategory(proto) {
  const ctxInfo = proto?.context && JITAI_CONTEXTS ? JITAI_CONTEXTS[proto.context] : null;
  return String(ctxInfo?.label || proto?.category || proto?.framework || "Mental");
}

function buildMentalPhases(protocol) {
  const rawSteps = Array.isArray(protocol?.steps) ? protocol.steps : [];
  if (rawSteps.length > 0) {
    return rawSteps.map((s, idx) => ({
      id: `step_${idx + 1}`,
      label: s.label || s.title || `Étape ${idx + 1}`,
      kind: "work",
      durationSec: Math.max(15, Math.round(Number(s.durationSec ?? s.duration ?? 60) || 60)),
      cue: s.cue || s.instruction || "",
    }));
  }
  const totalSec = Math.max(30, Math.round(Number(protocol?.durationSec ?? (protocol?.durationMin ?? 5) * 60)));
  return [
    { id: "focus", label: getProtocolTitle(protocol), kind: "work", durationSec: totalSec, cue: "Ancrage respiratoire et attention" },
  ];
}

export async function mount(container, ctx = {}) {
  unmount();
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const player = ctx.sessionPlayer || getSessionPlayer();

  const protocols = Array.isArray(PROTOCOLS) ? PROTOCOLS : [];
  let selectedId = protocols[0]?.id ?? null;

  const clockEl = h("div", { __doc: doc, className: "wm-clock tabular-nums" }, "00:00");
  const phaseEl = h("p", { __doc: doc, className: "native-meta-line" }, "Protocoles JITAI, PETTLEP & BET cognitif.");
  const bleBadge = h("span", { __doc: doc, className: "seance-badge" }, "BLE FC : déconnecté");
  const progressFill = h("div", { __doc: doc, className: "seance-progress-fill" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const gridEl = h("div", { __doc: doc, className: "seance-grid" });
  const pettlepBox = h("p", { __doc: doc, className: "native-meta-line" }, "");

  async function logMentalDone(protocol, durationSec, bleSnap) {
    if (ctx.dataClient && typeof ctx.dataClient.enqueueUnifiedEvent === "function") {
      try {
        await ctx.dataClient.enqueueUnifiedEvent({
          source_module: "webmental",
          event_type: "mental_session_completed",
          payload: {
            protocol_id: protocol?.id ?? "mental",
            name: getProtocolTitle(protocol),
            duration_s: Math.round(durationSec),
            hr_bpm: bleSnap?.hrBpm ?? null,
            rmssd_ms: bleSnap?.rmssdMs ?? null,
          },
        });
      } catch {
        // Outbox best-effort
      }
    }
    feedbackEl.dataset.tone = "ok";
    feedbackEl.textContent = `Protocole « ${getProtocolTitle(protocol)} » enregistré.`;
    ctx.onReadinessUpdated?.();
  }

  function renderProtocols() {
    clearEl(gridEl);
    for (const proto of protocols.slice(0, 12)) {
      const active = proto.id === selectedId;
      gridEl.appendChild(
        h(
          "article",
          { __doc: doc, className: `seance-card${active ? " is-active" : ""}` },
          h("strong", { __doc: doc }, getProtocolTitle(proto)),
          h("span", { __doc: doc, className: "native-kpi-label" }, `${formatProtocolDuration(proto)} · ${getProtocolCategory(proto)}`),
          h(
            "button",
            {
              __doc: doc,
              type: "button",
              className: active ? "btn btn-primary btn-sm" : "btn btn-sm",
              onClick: () => {
                selectedId = proto.id;
                renderProtocols();
              },
            },
            active ? "Sélectionné" : "Choisir"
          )
        )
      );
    }
  }

  function launchSelected() {
    const proto = protocols.find((p) => p.id === selectedId) || protocols[0];
    if (!proto) return;
    player.start({
      moduleId: "webmental",
      title: `WebMental — ${getProtocolTitle(proto)}`,
      phases: buildMentalPhases(proto),
      audioEnabled: true,
      meta: { protocolId: proto.id },
      onComplete: (summary) => logMentalDone(proto, summary.totalDurationSec, summary.ble),
    });
  }

  function recommendJitai() {
    try {
      const rec = selectJitaiProtocol?.({ context: "PRE_SESSION", arousal: 6, fatigue: 4 });
      if (rec?.protocol?.id) {
        selectedId = rec.protocol.id;
        renderProtocols();
        feedbackEl.dataset.tone = "ok";
        feedbackEl.textContent = `JITAI recommande : ${getProtocolTitle(rec.protocol)}.`;
      }
      const script = buildPettlepScript?.({ context: "CLIMB", cue: "Cadence fluide" });
      if (script?.summary || typeof script === "string") {
        pettlepBox.textContent = typeof script === "string" ? script : String(script.summary || "");
      }
    } catch {
      feedbackEl.textContent = "Sélection JITAI indisponible.";
    }
  }

  function previewBetTrial() {
    try {
      const trial = generateBetTrial?.({ seed: Date.now() % 10000, index: 1, mode: "stroop" });
      feedbackEl.dataset.tone = "ok";
      feedbackEl.textContent = trial
        ? `Essai BET généré (${trial.task || "stroop"}) : stimulus « ${trial.word || trial.cue || "GO"} ».`
        : "Essai BET prêt.";
    } catch {
      feedbackEl.textContent = "Moteur BET prêt.";
    }
  }

  const root = h(
    "div",
    { __doc: doc, className: "native-view-stack" },
    h(
      "article",
      { __doc: doc, className: "section-card" },
      h("h2", { __doc: doc, className: "section-title" }, "🧠 WebMental — JITAI, PETTLEP & BET"),
      clockEl,
      phaseEl,
      bleBadge,
      h("div", { __doc: doc, className: "seance-progress-track" }, progressFill),
      h(
        "div",
        { __doc: doc, className: "native-actions" },
        h("button", { __doc: doc, type: "button", className: "btn btn-primary", onClick: launchSelected }, "▶ Lancer le protocole"),
        h("button", { __doc: doc, type: "button", className: "btn", onClick: recommendJitai }, "🎯 Recommandation JITAI"),
        h("button", { __doc: doc, type: "button", className: "btn", onClick: previewBetTrial }, "⚡ Test BET"),
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: "btn btn-sm",
            onClick: async () => {
              try {
                await player.connectBleHr();
                feedbackEl.dataset.tone = "ok";
                feedbackEl.textContent = "Capteur FC BLE connecté (persistant inter-vues).";
              } catch (err) {
                feedbackEl.dataset.tone = "error";
                feedbackEl.textContent = String(err?.message || err);
              }
            },
          },
          "📡 Connecter FC BLE"
        )
      ),
      pettlepBox,
      feedbackEl
    ),
    h("article", { __doc: doc, className: "section-card" }, h("h3", { __doc: doc, className: "section-title" }, "Protocoles mentaux"), gridEl)
  );

  clearEl(container);
  container.appendChild(root);
  renderProtocols();

  unsubscribePlayer = player.subscribe((snap) => {
    bleBadge.textContent = snap.ble.hrConnected
      ? `BLE FC : ${snap.ble.hrBpm ?? "—"} bpm${snap.ble.rmssdMs ? ` · RMSSD ${snap.ble.rmssdMs} ms` : ""}`
      : "BLE FC : déconnecté";
    const isMine = snap.moduleId === "webmental" && (snap.status === PLAYER_STATUS.RUNNING || snap.status === PLAYER_STATUS.PAUSED);
    if (isMine && snap.currentPhase) {
      clockEl.textContent = formatPlayerClock(snap.phaseRemainingSec);
      phaseEl.textContent = `${snap.currentPhase.label} — ${snap.currentPhase.cue}`;
      progressFill.style.width = `${Math.round(snap.totalProgress * 100)}%`;
    } else if (snap.status === PLAYER_STATUS.IDLE) {
      clockEl.textContent = "00:00";
      progressFill.style.width = "0%";
    }
  });
}

export function unmount() {
  if (unsubscribePlayer) {
    unsubscribePlayer();
    unsubscribePlayer = null;
  }
  if (activeContainer) {
    clearEl(activeContainer);
    activeContainer = null;
  }
}
