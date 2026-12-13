/**
 * Vue SPA native Tabata Pro (`modules/seances/tabatapro/view.js`, Lot 3).
 * - Branchée sur le singleton `shared/sessionPlayer.js` (horloge 60 fps + audio + mini-barre persistante).
 * - Préserve `tabata_pro_custom_v2`, `tabata_pro_settings_v2`, `tabata_pro_quick_v2` + miroir `sport_hub_db_v2` (`catalogs_custom`).
 * - Validation stricte `WORKOUT_ID_RE` et remontée `ecosystemLedger` + `enqueueUnifiedEvent`.
 */

import { clearEl, h, safeJsonParse } from "../../../shared/dom.js";
import { getSportHubDb } from "../../../shared/db.js";
import { formatPlayerClock, getSessionPlayer, PLAYER_STATUS } from "../../../shared/sessionPlayer.js";

export const WORKOUT_ID_RE = /^[a-z0-9_-]{1,48}$/i;
const STORAGE_CUSTOM = "tabata_pro_custom_v2";
const STORAGE_SETTINGS = "tabata_pro_settings_v2";
const STORAGE_QUICK = "tabata_pro_quick_v2";

const DEFAULT_PRESETS = Object.freeze([
  { id: "tabata-classic", name: "Tabata Classique 4 min", workSec: 20, restSec: 10, rounds: 8, prepSec: 5 },
  { id: "hiit-30-30", name: "Billat 30/30 × 10", workSec: 30, restSec: 30, rounds: 10, prepSec: 10 },
  { id: "core-40-20", name: "Gainage 40/20 × 6", workSec: 40, restSec: 20, rounds: 6, prepSec: 5 },
  { id: "emom-60", name: "EMOM 60s × 8", workSec: 50, restSec: 10, rounds: 8, prepSec: 5 },
]);

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {(() => void) | null} */
let unsubscribePlayer = null;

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
    // Quota ou lecture seule
  }
}

function buildPhasesFromWorkout(w) {
  const phases = [];
  const prep = Math.max(0, Math.round(Number(w.prepSec) || 0));
  const work = Math.max(5, Math.round(Number(w.workSec) || 20));
  const rest = Math.max(0, Math.round(Number(w.restSec) || 10));
  const rounds = Math.max(1, Math.min(60, Math.round(Number(w.rounds) || 8)));
  if (prep > 0) {
    phases.push({ id: "prep", label: "Préparation", kind: "prep", durationSec: prep, cue: "Prépare-toi" });
  }
  for (let r = 1; r <= rounds; r += 1) {
    phases.push({
      id: `work_${r}`,
      label: `Travail ${r}/${rounds}`,
      kind: "work",
      durationSec: work,
      cue: `Effort ${r}`,
    });
    if (rest > 0 && r < rounds) {
      phases.push({
        id: `rest_${r}`,
        label: `Repos ${r}/${rounds}`,
        kind: "rest",
        durationSec: rest,
        cue: "Repos",
      });
    }
  }
  return phases;
}

export async function mount(container, ctx = {}) {
  unmount();
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;
  const player = ctx.sessionPlayer || getSessionPlayer();

  let customWorkouts = readJson(STORAGE_CUSTOM, [], storage);
  if (!Array.isArray(customWorkouts)) customWorkouts = [];
  const settings = readJson(STORAGE_SETTINGS, { audio: true, voice: false }, storage);
  const quick = readJson(STORAGE_QUICK, { workSec: 20, restSec: 10, rounds: 8, prepSec: 5 }, storage);

  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const clockEl = h("div", { __doc: doc, className: "tp-clock tabular-nums" }, "00:00");
  const phaseLabelEl = h("p", { __doc: doc, className: "native-meta-line" }, "Prêt à démarrer un intervalle.");
  const progressFill = h("div", { __doc: doc, className: "seance-progress-fill" });
  const presetsGrid = h("div", { __doc: doc, className: "seance-grid" });

  const inputName = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "text", placeholder: "Nom personnalisé (optionnel)" })
  );
  const inputWork = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "number", min: "5", max: "600", value: String(quick.workSec ?? 20) })
  );
  const inputRest = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "number", min: "0", max: "600", value: String(quick.restSec ?? 10) })
  );
  const inputRounds = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "number", min: "1", max: "60", value: String(quick.rounds ?? 8) })
  );

  async function onSessionCompleted(summary) {
    feedbackEl.dataset.tone = "ok";
    feedbackEl.textContent = `Séance « ${summary.title} » terminée (${Math.round(summary.totalDurationSec)} s).`;
    if (ctx.dataClient && typeof ctx.dataClient.enqueueUnifiedEvent === "function") {
      try {
        await ctx.dataClient.enqueueUnifiedEvent({
          source_module: "tabatapro",
          event_type: "session_completed",
          payload: {
            title: summary.title,
            duration_s: Math.round(summary.totalDurationSec),
            workout_id: summary.meta?.workoutId ?? "quick",
            completed_at: summary.completedAt,
          },
        });
      } catch {
        // Outbox best-effort
      }
    }
    ctx.onReadinessUpdated?.();
  }

  function startWorkout(w) {
    const phases = buildPhasesFromWorkout(w);
    player.start({
      moduleId: "tabatapro",
      title: w.name || "Tabata Pro",
      phases,
      audioEnabled: settings.audio !== false,
      voiceEnabled: Boolean(settings.voice),
      meta: { workoutId: w.id },
      onComplete: onSessionCompleted,
    });
  }

  function persistCustom() {
    writeJson(STORAGE_CUSTOM, customWorkouts, storage);
    try {
      getSportHubDb()
        .putRecord("catalogs_custom", { id: STORAGE_CUSTOM, items: customWorkouts })
        .catch(() => {});
    } catch {
      // IndexedDB optionnel
    }
  }

  function renderPresets() {
    clearEl(presetsGrid);
    const all = [...DEFAULT_PRESETS, ...customWorkouts];
    for (const w of all) {
      const isCustom = !DEFAULT_PRESETS.some((d) => d.id === w.id);
      const totalSec = (Number(w.prepSec) || 0) + (Number(w.workSec) || 20) * (Number(w.rounds) || 8) +
        (Number(w.restSec) || 0) * Math.max(0, (Number(w.rounds) || 8) - 1);
      presetsGrid.appendChild(
        h(
          "article",
          { __doc: doc, className: "seance-card" },
          h("strong", { __doc: doc }, w.name),
          h(
            "span",
            { __doc: doc, className: "native-kpi-label tabular-nums" },
            `${w.workSec}s travail / ${w.restSec}s repos × ${w.rounds} (${formatPlayerClock(totalSec)})`
          ),
          h(
            "div",
            { __doc: doc, className: "native-actions" },
            h(
              "button",
              { __doc: doc, type: "button", className: "btn btn-primary btn-sm", onClick: () => startWorkout(w) },
              "▶ Lancer"
            ),
            isCustom
              ? h(
                  "button",
                  {
                    __doc: doc,
                    type: "button",
                    className: "btn btn-ghost btn-sm",
                    onClick: () => {
                      customWorkouts = customWorkouts.filter((x) => x.id !== w.id);
                      persistCustom();
                      renderPresets();
                    },
                  },
                  "Supprimer"
                )
              : null
          )
        )
      );
    }
  }

  const quickForm = h(
    "form",
    {
      __doc: doc,
      className: "native-form",
      onSubmit: (ev) => {
        ev.preventDefault();
        const workSec = Math.max(5, Math.round(Number(inputWork.value) || 20));
        const restSec = Math.max(0, Math.round(Number(inputRest.value) || 10));
        const rounds = Math.max(1, Math.min(60, Math.round(Number(inputRounds.value) || 8)));
        const nextQuick = { workSec, restSec, rounds, prepSec: 5 };
        writeJson(STORAGE_QUICK, nextQuick, storage);
        startWorkout({ id: "quick-timer", name: inputName.value.trim() || `Intervalle ${workSec}/${restSec}`, ...nextQuick });
      },
    },
    h(
      "div",
      { __doc: doc, className: "native-field-grid" },
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Travail (s)"), inputWork),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Repos (s)"), inputRest),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Tours"), inputRounds),
      h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Nom (optionnel)"), inputName)
    ),
    h(
      "div",
      { __doc: doc, className: "native-actions" },
      h("button", { __doc: doc, type: "submit", className: "btn btn-primary" }, "▶ Démarrer le chrono"),
      h(
        "button",
        {
          __doc: doc,
          type: "button",
          className: "btn",
          onClick: () => {
            const name = inputName.value.trim();
            if (!name) {
              feedbackEl.dataset.tone = "error";
              feedbackEl.textContent = "Saisis un nom pour sauvegarder ce preset.";
              return;
            }
            const rawId = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || `custom-${Date.now()}`;
            if (!WORKOUT_ID_RE.test(rawId)) {
              feedbackEl.dataset.tone = "error";
              feedbackEl.textContent = "Identifiant de preset invalide.";
              return;
            }
            const item = {
              id: rawId,
              name,
              workSec: Math.max(5, Math.round(Number(inputWork.value) || 20)),
              restSec: Math.max(0, Math.round(Number(inputRest.value) || 10)),
              rounds: Math.max(1, Math.min(60, Math.round(Number(inputRounds.value) || 8))),
              prepSec: 5,
            };
            customWorkouts = [item, ...customWorkouts.filter((x) => x.id !== item.id)];
            persistCustom();
            renderPresets();
            feedbackEl.dataset.tone = "ok";
            feedbackEl.textContent = `Preset « ${item.name} » sauvegardé.`;
          },
        },
        "💾 Enregistrer preset"
      )
    )
  );

  const playerControls = h(
    "div",
    { __doc: doc, className: "native-actions" },
    h("button", { __doc: doc, type: "button", className: "btn btn-sm", onClick: () => player.pause() }, "⏸ Pause"),
    h("button", { __doc: doc, type: "button", className: "btn btn-sm", onClick: () => player.resume() }, "▶ Reprendre"),
    h("button", { __doc: doc, type: "button", className: "btn btn-sm", onClick: () => player.skipPhase() }, "⏭ Phase suiv."),
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm", onClick: () => player.stop() }, "■ Stop")
  );

  const root = h(
    "div",
    { __doc: doc, className: "native-view-stack" },
    h(
      "article",
      { __doc: doc, className: "section-card" },
      h("h2", { __doc: doc, className: "section-title" }, "⏱ Tabata Pro — Chrono 60 fps"),
      clockEl,
      phaseLabelEl,
      h("div", { __doc: doc, className: "seance-progress-track" }, progressFill),
      playerControls,
      feedbackEl
    ),
    h("article", { __doc: doc, className: "section-card" }, h("h3", { __doc: doc, className: "section-title" }, "Chrono rapide & personnalisé"), quickForm),
    h("article", { __doc: doc, className: "section-card" }, h("h3", { __doc: doc, className: "section-title" }, "Presets disponibles"), presetsGrid)
  );

  clearEl(container);
  container.appendChild(root);
  renderPresets();

  unsubscribePlayer = player.subscribe((snap) => {
    const isMine = snap.moduleId === "tabatapro" && (snap.status === PLAYER_STATUS.RUNNING || snap.status === PLAYER_STATUS.PAUSED);
    if (isMine && snap.currentPhase) {
      clockEl.textContent = formatPlayerClock(snap.phaseRemainingSec);
      phaseLabelEl.textContent = `${snap.title} — ${snap.currentPhase.label} (${snap.phaseIndex + 1}/${snap.phaseCount})`;
      progressFill.style.width = `${Math.round(snap.totalProgress * 100)}%`;
    } else if (snap.status === PLAYER_STATUS.IDLE) {
      clockEl.textContent = "00:00";
      phaseLabelEl.textContent = "Prêt à démarrer un intervalle.";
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
