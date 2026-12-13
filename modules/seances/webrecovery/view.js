/**
 * Vue SPA native WebRecovery (`modules/seances/webrecovery/view.js`, Lot 3).
 * - Réutilise `catalog.js` (`PROTOCOLS`), `engine.js` (`isColdExercise`).
 * - Branche le chrono et l'oxymètre BLE sur le singleton `shared/sessionPlayer.js`.
 * - Intègre le raccourci 1-tap `Reset T6-T7`, applique les verrous d'interférence
 *   (`kBox->CWI 6h`, `CORE->CWI 4h`, `CWI->kBox 1.5h`) et remonte vers `ecosystemLedger` + `enqueueUnifiedEvent`.
 */

import { clearEl, h } from "../../../shared/dom.js";
import {
  getActiveInterferenceLocks,
  recordInterferenceEvent,
} from "../../../shared/ecosystemLedger.js";
import { formatPlayerClock, getSessionPlayer, PLAYER_STATUS } from "../../../shared/sessionPlayer.js";
import { PROTOCOLS } from "./catalog.js";

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {(() => void) | null} */
let unsubscribePlayer = null;

function isProtocolCold(proto) {
  return /cwi|froid|cold|bain|cryo/i.test(`${proto?.id || ""} ${proto?.name || ""} ${proto?.family || ""}`);
}

function isProtocolHeat(proto) {
  return /heat|chaleur|sauna|core|therm/i.test(`${proto?.id || ""} ${proto?.name || ""} ${proto?.family || ""}`);
}

function buildRecoveryPhases(proto) {
  if (Array.isArray(proto?.phases) && proto.phases.length > 0) {
    return proto.phases.map((p, idx) => ({
      id: `rec_${idx + 1}`,
      label: p.label || p.name || `Phase ${idx + 1}`,
      kind: p.kind || "work",
      durationSec: Math.max(15, Math.round(Number(p.durationSec ?? p.duration ?? 60) || 60)),
      cue: p.cue || "",
    }));
  }
  const sec = Math.max(60, Math.round(Number(proto?.durationSec ?? (proto?.durationMin ?? 8) * 60)));
  return [{ id: "rec_main", label: proto?.name || "Récupération", kind: "work", durationSec: sec, cue: "Relâchement parasympathique" }];
}

export async function mount(container, ctx = {}) {
  unmount();
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;
  const player = ctx.sessionPlayer || getSessionPlayer();

  const protocols = Array.isArray(PROTOCOLS) ? PROTOCOLS : [];
  let selectedId = protocols[0]?.id ?? null;

  const clockEl = h("div", { __doc: doc, className: "wr-clock tabular-nums" }, "00:00");
  const phaseEl = h("p", { __doc: doc, className: "native-meta-line" }, "Récupération autonome, CWI, KAATSU, IHHT & Mobilité.");
  const bleBadge = h("span", { __doc: doc, className: "seance-badge" }, "Oxymètre BLE : déconnecté");
  const progressFill = h("div", { __doc: doc, className: "seance-progress-fill" });
  const locksBox = h("div", { __doc: doc, className: "interference-bar" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const gridEl = h("div", { __doc: doc, className: "seance-grid" });

  function getCwiLocks() {
    return getActiveInterferenceLocks(Date.now(), storage).filter((l) => l.blockedTarget === "CWI_COLD");
  }

  function renderLocks() {
    clearEl(locksBox);
    const locks = getActiveInterferenceLocks(Date.now(), storage);
    if (locks.length === 0) {
      locksBox.appendChild(h("span", { __doc: doc, className: "seance-badge" }, "✓ Aucune fenêtre d'interférence active"));
      return;
    }
    for (const lock of locks) {
      locksBox.appendChild(
        h(
          "span",
          { __doc: doc, className: "seance-badge is-danger" },
          `⛔ ${lock.rule} (${lock.remainingHours}h)${lock.fallbackMode ? ` → ${lock.fallbackMode}` : ""}`
        )
      );
    }
  }

  async function recordRecoveryDone(proto, durationSec, bleSnap) {
    const cold = isProtocolCold(proto);
    const heat = isProtocolHeat(proto);
    if (cold) {
      recordInterferenceEvent("cwi", { protocolId: proto?.id || "cwi" }, storage);
    } else if (heat) {
      recordInterferenceEvent("core_heat", { protocolId: proto?.id || "heat", durationSec }, storage);
    }

    if (ctx.dataClient && typeof ctx.dataClient.enqueueUnifiedEvent === "function") {
      try {
        await ctx.dataClient.enqueueUnifiedEvent({
          source_module: "webrecovery",
          event_type: "recovery_session_completed",
          payload: {
            protocol_id: proto?.id ?? "recovery",
            name: proto?.name ?? "WebRecovery",
            duration_s: Math.round(durationSec),
            is_cwi: cold,
            is_heat: heat,
            spo2: bleSnap?.spo2 ?? null,
          },
        });
      } catch {
        // Outbox best-effort
      }
    }
    renderLocks();
    feedbackEl.dataset.tone = "ok";
    feedbackEl.textContent = cold
      ? `CWI « ${proto?.name} » enregistré (verrou CWI→kBox/Sprint 1,5h activé).`
      : heat
      ? `Séance chaleur « ${proto?.name} » enregistrée (verrou Chaleur→CWI 4h activé).`
      : `Récupération « ${proto?.name} » enregistrée.`;
    ctx.onReadinessUpdated?.();
  }

  function renderProtocols() {
    clearEl(gridEl);
    const cwiBlocked = getCwiLocks().length > 0;
    for (const proto of protocols.slice(0, 12)) {
      const cold = isProtocolCold(proto);
      const blocked = cold && cwiBlocked;
      const active = proto.id === selectedId;
      gridEl.appendChild(
        h(
          "article",
          { __doc: doc, className: `seance-card${active ? " is-active" : ""}` },
          h("strong", { __doc: doc }, proto.name || proto.id),
          h(
            "span",
            { __doc: doc, className: "native-kpi-label" },
            blocked ? "⛔ Bloqué par fenêtre d'interférence CWI" : `${proto.family || "Récupération"}`
          ),
          h(
            "button",
            {
              __doc: doc,
              type: "button",
              className: active ? "btn btn-primary btn-sm" : "btn btn-sm",
              disabled: blocked,
              onClick: () => {
                selectedId = proto.id;
                renderProtocols();
              },
            },
            blocked ? "Verrouillé" : active ? "Sélectionné" : "Choisir"
          )
        )
      );
    }
  }

  function launchSelected() {
    const proto = protocols.find((p) => p.id === selectedId) || protocols[0];
    if (!proto) return;
    if (isProtocolCold(proto) && getCwiLocks().length > 0) {
      feedbackEl.dataset.tone = "error";
      feedbackEl.textContent = "Bain froid (CWI) bloqué par fenêtre d'interférence active (kBox 6h ou Chaleur 4h).";
      return;
    }
    player.start({
      moduleId: "webrecovery",
      title: `WebRecovery — ${proto.name || proto.id}`,
      phases: buildRecoveryPhases(proto),
      audioEnabled: true,
      meta: { protocolId: proto.id },
      onComplete: (summary) => recordRecoveryDone(proto, summary.totalDurationSec, summary.ble),
    });
  }

  const root = h(
    "div",
    { __doc: doc, className: "native-view-stack" },
    h(
      "article",
      { __doc: doc, className: "section-card" },
      h("h2", { __doc: doc, className: "section-title" }, "🧊 WebRecovery — Récupération & Interférences"),
      clockEl,
      phaseEl,
      bleBadge,
      locksBox,
      h("div", { __doc: doc, className: "seance-progress-track" }, progressFill),
      h(
        "div",
        { __doc: doc, className: "native-actions" },
        h("button", { __doc: doc, type: "button", className: "btn btn-primary", onClick: launchSelected }, "▶ Lancer le protocole"),
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: "btn",
            onClick: () => ctx.openModuleById?.("reset-t6t7"),
          },
          "🧘 Reset T6-T7 (1-tap)"
        ),
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: "btn btn-sm",
            onClick: async () => {
              try {
                await player.connectBleOximeter();
                feedbackEl.dataset.tone = "ok";
                feedbackEl.textContent = "Oxymètre BLE connecté (persistant inter-vues).";
              } catch (err) {
                feedbackEl.dataset.tone = "error";
                feedbackEl.textContent = String(err?.message || err);
              }
            },
          },
          "📡 Oxymètre BLE"
        ),
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: "btn btn-ghost btn-sm",
            onClick: () => {
              const proto = protocols.find((p) => p.id === selectedId) || protocols[0];
              if (proto) recordRecoveryDone(proto, 300, player.getState().ble);
            },
          },
          "✓ Journaliser fait"
        )
      ),
      feedbackEl
    ),
    h("article", { __doc: doc, className: "section-card" }, h("h3", { __doc: doc, className: "section-title" }, "Protocoles disponibles"), gridEl)
  );

  clearEl(container);
  container.appendChild(root);
  renderLocks();
  renderProtocols();

  unsubscribePlayer = player.subscribe((snap) => {
    bleBadge.textContent = snap.ble.oximeterConnected
      ? `Oxymètre BLE : SpO2 ${snap.ble.spo2 ?? "—"}%`
      : "Oxymètre BLE : déconnecté";
    const isMine = snap.moduleId === "webrecovery" && (snap.status === PLAYER_STATUS.RUNNING || snap.status === PLAYER_STATUS.PAUSED);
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
