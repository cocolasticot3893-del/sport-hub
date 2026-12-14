/**
 * Vue SPA native WebStrength (`modules/seances/webstrength/view.js`, Lot 3).
 * - Réutilise `catalog.js` (`getAllCatalogExercises`), `engine.js` (`calculateSessionMetrics`) et les 60 SVG `assets/exos/*.svg`.
 * - Délègue les repos/timers au singleton `shared/sessionPlayer.js`.
 * - Applique le verrou `CWI -> kBox/Sprint (1,5h)` et enregistre `kbox_eccentric` dans `ecosystemLedger`
 *   (verrous 6h CWI + 30h vélo > SV2 / course) + `enqueueUnifiedEvent`.
 */

import { clearEl, h } from "../../../shared/dom.js";
import {
  getActiveInterferenceLocks,
  recordInterferenceEvent,
} from "../../../shared/ecosystemLedger.js";
import { formatPlayerClock, getSessionPlayer, PLAYER_STATUS } from "../../../shared/sessionPlayer.js";
import { getAllCatalogExercises } from "./catalog.js";
import { calculateSessionMetrics } from "./engine.js";

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {(() => void) | null} */
let unsubscribePlayer = null;

const FALLBACK_EXO_ICON = "./modules/seances/webstrength/icon.svg";

function resolveExerciseSvgPath(ex) {
  const rawGuidePath = typeof ex?.guide?.svg_path === "string" ? ex.guide.svg_path.trim() : "";
  if (rawGuidePath) {
    const clean = rawGuidePath.replace(/^\.?\//, "");
    return `./modules/seances/webstrength/${clean}`;
  }
  if (typeof ex?.svgPath === "string" && ex.svgPath.trim()) {
    const clean = ex.svgPath.replace(/^\.?\//, "");
    return `./modules/seances/webstrength/${clean}`;
  }
  if (typeof ex?.id === "string" && /^[a-z0-9_-]+$/i.test(ex.id)) {
    return `./modules/seances/webstrength/assets/exos/${ex.id}.svg`;
  }
  return FALLBACK_EXO_ICON;
}

function isKboxOrHeavy(ex) {
  return /kbox|flywheel|squat|rdl|sprint|plyo/i.test(`${ex?.id || ""} ${ex?.name || ""} ${ex?.equipment || ""}`);
}

export async function mount(container, ctx = {}) {
  unmount();
  activeContainer = container;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;
  const player = ctx.sessionPlayer || getSessionPlayer();

  const exercises = getAllCatalogExercises();
  let selectedId = exercises[0]?.id ?? null;
  /** @type {Array<{ id: string, name: string, sets: number, reps: number, loadKg: number, rpe: number, isKbox: boolean }>} */
  const loggedSets = [];

  const clockEl = h("div", { __doc: doc, className: "ws-clock tabular-nums" }, "00:00");
  const phaseEl = h("p", { __doc: doc, className: "native-meta-line" }, "Force kBox, Excentrique & Gainage — chrono de repos 60 fps.");
  const progressFill = h("div", { __doc: doc, className: "seance-progress-fill" });
  const locksBox = h("div", { __doc: doc, className: "interference-bar" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const searchInput = /** @type {HTMLInputElement} */ (
    h("input", { __doc: doc, type: "search", placeholder: "Filtrer un exercice (kBox, RDL, gainage...)" })
  );
  const inputSets = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "1", max: "12", value: "4" }));
  const inputReps = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "1", max: "40", value: "8" }));
  const inputLoad = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "0", max: "300", step: "0.5", value: "0", placeholder: "kg ou inertie" }));
  const inputRest = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "15", max: "300", value: "120" }));
  const inputRpe = /** @type {HTMLInputElement} */ (h("input", { __doc: doc, type: "number", min: "1", max: "10", value: "8" }));
  const catalogGrid = h("div", { __doc: doc, className: "seance-grid" });
  const sessionList = h("ul", { __doc: doc, className: "native-history-list" });

  function renderLocks() {
    clearEl(locksBox);
    const locks = getActiveInterferenceLocks(Date.now(), storage);
    for (const lock of locks) {
      locksBox.appendChild(
        h("span", { __doc: doc, className: "seance-badge is-warn" }, `⏳ ${lock.rule} (${lock.remainingHours}h)`)
      );
    }
  }

  function renderSessionLog() {
    clearEl(sessionList);
    if (loggedSets.length === 0) {
      sessionList.appendChild(h("li", { __doc: doc, className: "native-empty" }, "Aucun bloc ajouté à la séance en cours."));
      return;
    }
    for (const item of loggedSets) {
      sessionList.appendChild(
        h(
          "li",
          { __doc: doc, className: "native-history-item" },
          h("span", { __doc: doc }, `${item.name} — ${item.sets}×${item.reps}${item.loadKg > 0 ? ` @ ${item.loadKg}` : ""}`),
          h("strong", { __doc: doc }, `RPE ${item.rpe}`)
        )
      );
    }
  }

  function renderCatalog() {
    clearEl(catalogGrid);
    const q = String(searchInput.value || "").trim().toLowerCase();
    const filtered = q
      ? exercises.filter((ex) => `${ex.name || ""} ${ex.id || ""} ${ex.category || ""}`.toLowerCase().includes(q))
      : exercises;

    for (const ex of filtered.slice(0, 12)) {
      const active = ex.id === selectedId;
      catalogGrid.appendChild(
        h(
          "article",
          { __doc: doc, className: `seance-card${active ? " is-active" : ""}` },
          h(
            "div",
            { __doc: doc, className: "native-actions" },
            h("img", {
              __doc: doc,
              className: "seance-exo-thumb",
              src: resolveExerciseSvgPath(ex),
              alt: ex.name || ex.id,
              loading: "lazy",
              decoding: "async",
              onError: (ev) => {
                const img = /** @type {HTMLImageElement | null} */ (ev?.currentTarget || null);
                if (img && img.dataset?.fallbackApplied !== "1") {
                  if (img.dataset) img.dataset.fallbackApplied = "1";
                  img.src = FALLBACK_EXO_ICON;
                }
              },
            }),
            h(
              "div",
              { __doc: doc },
              h("strong", { __doc: doc }, ex.name || ex.id),
              h("div", { __doc: doc, className: "native-kpi-label" }, ex.category || "Force")
            )
          ),
          h(
            "button",
            {
              __doc: doc,
              type: "button",
              className: active ? "btn btn-primary btn-sm" : "btn btn-sm",
              onClick: () => {
                selectedId = ex.id;
                renderCatalog();
              },
            },
            active ? "Sélectionné" : "Choisir"
          )
        )
      );
    }
  }

  function startRestTimer() {
    const restSec = Math.max(15, Math.min(300, Math.round(Number(inputRest.value) || 120)));
    player.start({
      moduleId: "webstrength",
      title: "WebStrength — Repos inter-séries",
      phases: [{ id: "rest", label: `Repos force (${restSec}s)`, kind: "rest", durationSec: restSec, cue: "Récupération nerveuse" }],
      audioEnabled: true,
    });
  }

  function addCurrentExercise() {
    const ex = exercises.find((e) => e.id === selectedId) || exercises[0];
    if (!ex) return;
    loggedSets.push({
      id: ex.id,
      name: ex.name || ex.id,
      sets: Math.max(1, Math.round(Number(inputSets.value) || 4)),
      reps: Math.max(1, Math.round(Number(inputReps.value) || 8)),
      loadKg: Math.max(0, Number(inputLoad.value) || 0),
      rpe: Math.min(10, Math.max(1, Number(inputRpe.value) || 8)),
      isKbox: isKboxOrHeavy(ex),
    });
    renderSessionLog();
    feedbackEl.dataset.tone = "ok";
    feedbackEl.textContent = `Bloc « ${ex.name || ex.id} » ajouté.`;
  }

  async function finalizeStrengthSession() {
    if (loggedSets.length === 0) addCurrentExercise();
    const hasHeavyKbox = loggedSets.some((s) => s.isKbox || s.rpe >= 8);
    if (hasHeavyKbox) {
      recordInterferenceEvent("kbox_eccentric", { blocks: loggedSets.length }, storage);
    }

    let metrics = null;
    try {
      metrics = calculateSessionMetrics?.(
        loggedSets.map((s) => ({ id: s.id, name: s.name, sets: s.sets, reps: s.reps, load: s.loadKg, rpe: s.rpe }))
      );
    } catch {
      metrics = null;
    }

    if (ctx.dataClient && typeof ctx.dataClient.enqueueUnifiedEvent === "function") {
      try {
        await ctx.dataClient.enqueueUnifiedEvent({
          source_module: "webstrength",
          event_type: "strength_session_completed",
          payload: {
            blocks: loggedSets,
            heavy_kbox: hasHeavyKbox,
            total_sets: loggedSets.reduce((a, b) => a + b.sets, 0),
            session_rpe: Math.max(...loggedSets.map((s) => s.rpe)),
            tonnage: metrics?.totalVolume ?? null,
          },
        });
      } catch {
        // Outbox best-effort
      }
    }
    renderLocks();
    feedbackEl.dataset.tone = "ok";
    feedbackEl.textContent = hasHeavyKbox
      ? "Séance Force/kBox clôturée (verrous 6h CWI + 30h vélo > SV2 activés)."
      : "Séance Force clôturée et ajoutée à l'outbox.";
    ctx.onReadinessUpdated?.();
  }

  searchInput.addEventListener("input", renderCatalog);

  const root = h(
    "div",
    { __doc: doc, className: "native-view-stack" },
    h(
      "article",
      { __doc: doc, className: "section-card" },
      h("h2", { __doc: doc, className: "section-title" }, "🏋️ WebStrength — kBox, Force & Excentrique"),
      clockEl,
      phaseEl,
      locksBox,
      h("div", { __doc: doc, className: "seance-progress-track" }, progressFill),
      h(
        "div",
        { __doc: doc, className: "native-field-grid" },
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Séries"), inputSets),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Répétitions"), inputReps),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Charge / Inertie"), inputLoad),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "Repos (s)"), inputRest),
        h("div", { __doc: doc, className: "field" }, h("label", { __doc: doc }, "RPE (1-10)"), inputRpe)
      ),
      h(
        "div",
        { __doc: doc, className: "native-actions" },
        h("button", { __doc: doc, type: "button", className: "btn", onClick: addCurrentExercise }, "+ Ajouter bloc"),
        h("button", { __doc: doc, type: "button", className: "btn", onClick: startRestTimer }, "⏱ Chrono repos"),
        h("button", { __doc: doc, type: "button", className: "btn btn-primary", onClick: finalizeStrengthSession }, "✓ Clôturer séance")
      ),
      feedbackEl,
      sessionList
    ),
    h(
      "article",
      { __doc: doc, className: "section-card" },
      h("h3", { __doc: doc, className: "section-title" }, "Catalogue Force (60 exercices SVG)"),
      searchInput,
      catalogGrid
    )
  );

  clearEl(container);
  container.appendChild(root);
  renderLocks();
  renderSessionLog();
  renderCatalog();

  unsubscribePlayer = player.subscribe((snap) => {
    const isMine = snap.moduleId === "webstrength" && (snap.status === PLAYER_STATUS.RUNNING || snap.status === PLAYER_STATUS.PAUSED);
    if (isMine && snap.currentPhase) {
      clockEl.textContent = formatPlayerClock(snap.phaseRemainingSec);
      phaseEl.textContent = snap.currentPhase.label;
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
