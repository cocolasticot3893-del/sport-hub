/**
 * Vue SPA native Reset T6-T7 (`modules/seances/reset-t6t7/view.js`, Lot 3).
 * - Protocole mobilité thoracique 6 min (4 blocs guidés) sur `shared/sessionPlayer.js`.
 * - Préserve `t6t7_logs`, `t6t7_settings`, `t6t7_last_notif_v1`, export `.ics`.
 * - Remonte vers `ecosystemLedger` + `enqueueUnifiedEvent({ source_module: "reset-t6t7", event_type: "mobility_completed" })`.
 */

import { clearEl, h, safeJsonParse } from "../../../shared/dom.js";
import { HUB_EVENTS } from "../../../shared/hubBridge.js";
import { formatPlayerClock, getSessionPlayer, PLAYER_STATUS } from "../../../shared/sessionPlayer.js";
import {
  readIntervalsChartHistory,
  readTestHistory,
  syncTestHistoryFromIntervals,
} from "../../../shared/testHistorySync.js";
import { mountTestHistoryWidget } from "../../../shared/testHistoryWidget.js";

const LOGS_KEY = "t6t7_logs";
const SETTINGS_KEY = "t6t7_settings";

const T6T7_PHASES = Object.freeze([
  { id: "costal", label: "Respiration costale postérieure", kind: "prep", durationSec: 90, cue: "Expire long, ouvre les côtes arrière" },
  { id: "ext-t6t7", label: "Extension thoracique T6-T7 sur rouleau", kind: "work", durationSec: 90, cue: "Extension douce milieu du dos" },
  { id: "open-book", label: "Open Book rotation G/D (45s/côté)", kind: "work", durationSec: 90, cue: "Suis la main du regard" },
  { id: "thread-needle", label: "Thread the Needle G/D (45s/côté)", kind: "work", durationSec: 90, cue: "Décompression scapulaire lente" },
]);

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {(() => void) | null} */
let unsubscribePlayer = null;
/** @type {(() => void) | null} */
let unsubscribeBridge = null;
/** @type {{ update: () => void, destroy: () => void } | null} */
let activeHistoryWidget = null;
let activeMountToken = 0;

function getStorage(storageImpl) {
  if (storageImpl && typeof storageImpl.getItem === "function") return storageImpl;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readJson(key, fallback, storageImpl) {
  const ls = getStorage(storageImpl);
  if (!ls) return fallback;
  try {
    const raw = ls.getItem(key);
    return raw ? safeJsonParse(raw, fallback) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, val, storageImpl) {
  const ls = getStorage(storageImpl);
  if (!ls) return;
  try {
    ls.setItem(key, JSON.stringify(val));
  } catch {
    // ignore
  }
}

function buildIcsContent(reminderTime = "18:30") {
  const [hh = "18", mm = "30"] = String(reminderTime).split(":");
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//SportHub//Reset T6-T7//FR",
    "BEGIN:VEVENT",
    `UID:reset-t6t7-${ymd}@sporthub.local`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${ymd}T${hh.padStart(2, "0")}${mm.padStart(2, "0")}00`,
    "DURATION:PT6M",
    "RRULE:FREQ=DAILY",
    "SUMMARY:Reset Thoracique T6-T7 (6 min)",
    "DESCRIPTION:Respiration costale, extension T6-T7, Open Book, Thread the Needle.",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

export async function mount(container, ctx = {}) {
  unmount();
  activeMountToken += 1;
  const myMountToken = activeMountToken;
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;
  const player = ctx.sessionPlayer || getSessionPlayer();

  let logs = readTestHistory("t6t7", storage);
  if (!Array.isArray(logs)) logs = [];
  const settings = readJson(SETTINGS_KEY, { reminderTime: "18:30", voice: false }, storage);

  const btnSyncHistory = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "↻ Sync Intervals")
  );

  const clockEl = h("div", { __doc: doc, className: "t6-clock tabular-nums" }, "06:00");
  const phaseEl = h("p", { __doc: doc, className: "native-meta-line" }, "4 blocs × 90 s — décompression thoracique complète.");
  const progressFill = h("div", { __doc: doc, className: "seance-progress-fill" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const historyList = h("ul", { __doc: doc, className: "native-history-list" });
  const inputRelief = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "number", min: "1", max: "5", value: "4" })
  );
  const inputReminder = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "time", value: String(settings.reminderTime || "18:30") })
  );

  function renderHistory() {
    clearEl(historyList);
    if (logs.length === 0) {
      historyList.appendChild(h("li", { __doc: doc, className: "native-empty" }, "Aucune séance Reset T6-T7 enregistrée."));
      return;
    }
    for (const item of logs.slice(0, 7)) {
      historyList.appendChild(
        h(
          "li",
          { __doc: doc, className: "native-history-item" },
          h("span", { __doc: doc }, `${String(item.date || item.at || "").slice(0, 10)} — ${item.durationSec || 360}s`),
          h("strong", { __doc: doc }, `Soulagement ${item.relief ?? 4}/5`)
        )
      );
    }
  }

  async function logMobilityDone(durationSec = 360) {
    const relief = Math.min(5, Math.max(1, Math.round(Number(inputRelief.value) || 4)));
    const nowIso = new Date().toISOString();
    const entry = { date: nowIso.slice(0, 10), at: nowIso, durationSec, relief };
    logs = [entry, ...logs].slice(0, 120);
    writeJson(LOGS_KEY, logs, storage);
    renderHistory();
    activeHistoryWidget?.update();

    if (ctx.dataClient && typeof ctx.dataClient.enqueueUnifiedEvent === "function") {
      try {
        await ctx.dataClient.enqueueUnifiedEvent({
          source_module: "reset-t6t7",
          event_type: "mobility_completed",
          event_date: entry.date,
          payload: { duration_s: durationSec, relief_score: relief, protocol: "reset_t6t7_6min" },
        });
      } catch {
        // Outbox best-effort
      }
    }
    feedbackEl.dataset.tone = "ok";
    feedbackEl.textContent = "Reset T6-T7 enregistré (historique + outbox SportCore).";
    ctx.bridge?.notifyLedgerUpdated?.({ sourceModule: "reset-t6t7" });
    ctx.onReadinessUpdated?.();
  }

  function startProtocol() {
    player.start({
      moduleId: "reset-t6t7",
      title: "Reset Thoracique T6-T7",
      phases: [...T6T7_PHASES],
      audioEnabled: true,
      voiceEnabled: Boolean(settings.voice),
      onComplete: (summary) => logMobilityDone(Math.round(summary.totalDurationSec)),
    });
  }

  function downloadIcs() {
    const nextSettings = { ...settings, reminderTime: inputReminder.value || "18:30" };
    writeJson(SETTINGS_KEY, nextSettings, storage);
    if (typeof Blob === "undefined" || typeof URL === "undefined" || !doc && typeof document === "undefined") {
      feedbackEl.textContent = "Rappel sauvegardé.";
      return;
    }
    const blob = new Blob([buildIcsContent(nextSettings.reminderTime)], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = h("a", { __doc: doc, href: url, download: "reset-t6t7-quotidien.ics" });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    feedbackEl.dataset.tone = "ok";
    feedbackEl.textContent = "Calendrier .ics téléchargé.";
  }

  const historyChartHost = h("div", { __doc: doc, className: "native-history-chart-slot" });

  const root = h(
    "div",
    { __doc: doc, className: "native-view-stack" },
    h(
      "article",
      { __doc: doc, className: "section-card" },
      h("h2", { __doc: doc, className: "section-title" }, "🧘 Reset T6-T7 — Mobilité thoracique 6 min"),
      clockEl,
      phaseEl,
      h("div", { __doc: doc, className: "seance-progress-track" }, progressFill),
      h(
        "div",
        { __doc: doc, className: "native-actions" },
        h("button", { __doc: doc, type: "button", className: "btn btn-primary", onClick: startProtocol }, "▶ Lancer 6 min"),
        h("button", { __doc: doc, type: "button", className: "btn", onClick: () => player.pause() }, "⏸ Pause"),
        h("button", { __doc: doc, type: "button", className: "btn", onClick: () => player.skipPhase() }, "⏭ Bloc suiv."),
        h("button", { __doc: doc, type: "button", className: "btn btn-ghost", onClick: () => logMobilityDone(360) }, "✓ Valider fait"),
        btnSyncHistory
      ),
      feedbackEl
    ),
    h(
      "article",
      { __doc: doc, className: "section-card" },
      h("h3", { __doc: doc, className: "section-title" }, "Blocs du protocole"),
      h(
        "div",
        { __doc: doc, className: "seance-grid" },
        ...T6T7_PHASES.map((p, idx) =>
          h(
            "div",
            { __doc: doc, className: "seance-card" },
            h("strong", { __doc: doc }, `${idx + 1}. ${p.label}`),
            h("span", { __doc: doc, className: "native-kpi-label" }, `${p.durationSec}s — ${p.cue}`)
          )
        )
      )
    ),
    h(
      "article",
      { __doc: doc, className: "section-card" },
      h("h3", { __doc: doc, className: "section-title" }, "Ressenti & Rappel calendrier (.ics)"),
      h(
        "div",
        { __doc: doc, className: "native-field-grid" },
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Soulagement perçu (1-5)"), inputRelief),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Heure rappel quotidien"), inputReminder)
      ),
      h(
        "div",
        { __doc: doc, className: "native-actions" },
        h("button", { __doc: doc, type: "button", className: "btn btn-sm", onClick: downloadIcs }, "📅 Exporter .ics")
      ),
      historyList
    ),
    historyChartHost
  );

  clearEl(container);
  container.appendChild(root);
  activeHistoryWidget = mountTestHistoryWidget(historyChartHost, {
    title: "📈 Suivi Reset T6-T7 — Soulagement perçu",
    subtitle: "Mobilité thoracique",
    unit: "/5",
    decimals: 1,
    primaryLabel: "Soulagement",
    primaryColor: "#34D399",
    target: { value: 4, label: "Cible 4/5", color: "rgba(95, 168, 238, 0.75)" },
    secondaryMetric: {
      label: "Durée moy.",
      unit: "s",
      decimals: 0,
      mode: "mean",
      getValue: (item) => item?.durationSec ?? 360,
    },
    getData: () => readIntervalsChartHistory("t6t7", storage),
    getValue: (item) => item?.relief,
    sourceLabel: "Source : Intervals.icu",
    emptyMessage: "Aucune mesure Reset T6-T7 sur Intervals.icu. Clique sur « ↻ Sync Intervals » ou configure tes clés.",
    bridge: ctx.bridge ?? null,
    doc,
  });

  async function refreshIntervalsHistory({ announce = false } = {}) {
    btnSyncHistory.disabled = true;
    const bundle = typeof ctx.getBundle === "function" ? ctx.getBundle() : null;
    const res = await syncTestHistoryFromIntervals("t6t7", {
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
      bundleDaily: bundle?.cockpit_today?.daily_28d ?? null,
      bridge: ctx.bridge ?? null,
    });
    if (myMountToken !== activeMountToken) return res;
    btnSyncHistory.disabled = false;
    logs = res.entries;
    renderHistory();
    activeHistoryWidget?.update();
    if (announce) {
      feedbackEl.dataset.tone = res.ok ? "ok" : res.offline || res.skipped ? "warn" : "error";
      feedbackEl.textContent = res.message;
    }
    return res;
  }

  btnSyncHistory.addEventListener("click", () => {
    refreshIntervalsHistory({ announce: true }).catch(() => {});
  });

  renderHistory();
  refreshIntervalsHistory({ announce: false }).catch(() => {});

  if (ctx.bridge && typeof ctx.bridge.subscribe === "function") {
    unsubscribeBridge = ctx.bridge.subscribe((msg) => {
      if (myMountToken !== activeMountToken) return;
      if (msg?.type === HUB_EVENTS.LEDGER_UPDATED || msg?.type === HUB_EVENTS.SNAPSHOT_UPDATED) {
        logs = readTestHistory("t6t7", storage);
        renderHistory();
      }
    });
  }

  unsubscribePlayer = player.subscribe((snap) => {
    const isMine = snap.moduleId === "reset-t6t7" && (snap.status === PLAYER_STATUS.RUNNING || snap.status === PLAYER_STATUS.PAUSED);
    if (isMine && snap.currentPhase) {
      clockEl.textContent = formatPlayerClock(snap.phaseRemainingSec);
      phaseEl.textContent = `${snap.currentPhase.label} — ${snap.currentPhase.cue}`;
      progressFill.style.width = `${Math.round(snap.totalProgress * 100)}%`;
    } else if (snap.status === PLAYER_STATUS.IDLE) {
      clockEl.textContent = "06:00";
      progressFill.style.width = "0%";
    }
  });
}

export function unmount() {
  activeMountToken += 1;
  if (unsubscribePlayer) {
    unsubscribePlayer();
    unsubscribePlayer = null;
  }
  if (unsubscribeBridge) {
    try {
      unsubscribeBridge();
    } catch {
      // ignore
    }
    unsubscribeBridge = null;
  }
  if (activeHistoryWidget) {
    activeHistoryWidget.destroy();
    activeHistoryWidget = null;
  }
  if (activeContainer) {
    clearEl(activeContainer);
    activeContainer = null;
  }
}
