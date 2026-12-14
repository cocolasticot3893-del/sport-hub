/**
 * Vue SPA native « Bilan du soir » (`modules/readiness/bilan-soir/view.js`).
 * - Questionnaire vespéral 11 champs aligné avec `bilan-soir` et Intervals.icu (`/wellness`) :
 *   `EveningSrpe`, `MuscularStress`, `PhysicalCap`, `CogHours`, `MentalDemand`, `CogLoadUA`,
 *   `FrustrationTilt`, `OverallStress`, `EmotionalBalance`, `FuelingRecov`, `SleepHygiene`.
 * - Ergonomie « 1 seule étape active à la fois » (Physique -> Cognitif -> Stress & Récup).
 * - Persistance locale (`evening_checkin_hist_v1` + lecture legacy `evening_telemetry_records_v1`),
 *   mise à jour `ECOSYSTEM_ACTIVITY_LEDGER_V1` (`eveningCheckin` sans écraser les drapeaux matinaux),
 *   Outbox SportCore (`enqueueUnifiedEvent`), push/pull Intervals.icu (`/wellness`) et courbes historiques.
 * - Zéro `innerHTML` / `outerHTML` / attributs `on*=` (DOM déclaratif `shared/dom.js`).
 */

import { clearEl, h } from "../../../shared/dom.js";
import { enqueueUnifiedEvent } from "../../../shared/dataClient.js";
import { recordEveningCheckin } from "../../../shared/ecosystemLedger.js";
import { getHubBridge, HUB_EVENTS } from "../../../shared/hubBridge.js";
import {
  mergeTestHistory,
  readIntervalsChartHistory,
  readTestHistory,
  recordConfirmedIntervalsEntry,
  syncTestHistoryFromIntervals,
  TEST_HISTORY_SPECS,
} from "../../../shared/testHistorySync.js";
import { mountTestHistoryWidget } from "../../../shared/testHistoryWidget.js";
import {
  formatReadinessFeedback,
  pushWellnessToIntervals,
  resolveIntervalsCredentials,
  todayLocalIso,
  writeLocalArray,
} from "../readinessSync.js";

export const EVENING_STORAGE_KEY = TEST_HISTORY_SPECS.evening.storageKey;
export const EVENING_LOCAL_CFG_KEY = TEST_HISTORY_SPECS.evening.localConfigKey;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const ANCHORS = Object.freeze({
  eveningSrpe: [
    "Repos complet",
    "Très léger (récup active)",
    "Facile (< SV1)",
    "Endurance fondamentale",
    "Modéré (haut Z2)",
    "Tempo / Sweet Spot",
    "Soutenu (approche SV2)",
    "Seuil / Intervalles durs",
    "Très dur (VO2max)",
    "Quasi-maximal",
    "Maximal / Épuisement",
  ],
  muscularStress: [
    "Fibres fluides, aucune raideur",
    "Tensions très légères",
    "Raideur légère post-effort",
    "Raideur modérée localisée",
    "Lourdeur musculaire marquée",
    "Courbatures intenses (kBox / D+)",
    "Dommages musculaires sévères",
  ],
  physicalCap: [
    "Réservoir vide, épuisement",
    "Fatigue énergétique nette",
    "Disponibilité réduite",
    "État fonctionnel standard",
    "Bonne disponibilité énergétique",
    "Très frais et disponible",
    "Plénitude physique totale",
  ],
  mentalDemand: {
    1: "Exécution routinière",
    3: "Attention modérée",
    5: "Calcul et analyse soutenus",
    7: "Haute densité décisionnelle",
    9: "Saturation cognitive proche",
    10: "Saturation cognitive maximale",
  },
  frustrationTilt: {
    1: "Contrôle exécutif total (A-Game)",
    3: "Micro-agacement sans impact",
    5: "Friction modérée (variance/bug)",
    7: "Tension émotionnelle élevée",
    9: "Perte de lucidité / pré-tilt",
    10: "Tilt avéré",
  },
  overallStress: [
    "Journée sereine, zéro friction",
    "Friction externe minimale",
    "Sollicitations légères",
    "Charge allostatique modérée",
    "Imprévus ou contraintes marquées",
    "Forte pression extra-sportive",
    "Surcharge logistique ou sociale",
  ],
  emotionalBalance: [
    "Irritabilité marquée",
    "Humeur basse / réactivité",
    "Légèrement émoussé",
    "Neutre",
    "Calme et recul préservés",
    "Très bonne stabilité affective",
    "Équilibre et sérénité totaux",
  ],
});

const FUELING_OPTIONS = Object.freeze([
  { value: 1, label: "1 · Déficit" },
  { value: 2, label: "2 · Standard" },
  { value: 3, label: "3 · Optimal" },
]);

const SLEEP_TAG_OPTIONS = Object.freeze([
  { id: "none", label: "Aucun" },
  { id: "caffeine", label: "Caféine" },
  { id: "late_meal", label: "Repas tardif" },
  { id: "late_screen", label: "Écrans" },
]);

export const EVENING_STEPS = Object.freeze([
  { id: "physique", label: "1. Physique", title: "1 / 3 · Charge physique & sport", subtitle: "Effort perçu (sRPE), contrainte musculaire et capacité résiduelle." },
  { id: "cognitif", label: "2. Cognitif", title: "2 / 3 · Charge cognitive & mentale", subtitle: "Volume cognitif, exigence décisionnelle et frustration/tilt." },
  { id: "recup", label: "3. Stress & Récup", title: "3 / 3 · Stress, équilibre & hygiène", subtitle: "Stress général, équilibre émotionnel, nutrition et pré-sommeil." },
]);

const CHART_METRICS = Object.freeze([
  {
    id: "cogLoad",
    chip: "🧠 Charge cog. (UA)",
    title: "📈 Bilan du soir — Charge cognitive (UA)",
    subtitle: "CogHours × MentalDemand · Alerte >= 30 UA",
    unit: "UA",
    decimals: 1,
    lowerIsBetter: true,
    primaryLabel: "Charge cog.",
    primaryColor: "#5FA8EE",
    target: { value: 30, label: "Seuil 30 UA", color: "rgba(245, 158, 11, 0.85)" },
    secondaryMetric: {
      label: "Frustration",
      unit: "/10",
      decimals: 1,
      getValue: (item) => item?.frustrationTilt,
    },
    getValue: (item) => item?.cogLoadUA,
  },
  {
    id: "srpe",
    chip: "⚡ Effort sRPE",
    title: "📈 Bilan du soir — Effort & Contrainte physique",
    subtitle: "sRPE (/10), Contrainte musculaire (/6) & Capacité (/6)",
    unit: "/10",
    decimals: 1,
    lowerIsBetter: false,
    primaryLabel: "sRPE",
    primaryColor: "#E56B4E",
    extraSeries: [
      { label: "Musculaire (/6)", color: "#F59E0B", getValue: (item) => item?.muscularStress },
      { label: "Capacité (/6)", color: "#34D399", getValue: (item) => item?.physicalCap },
    ],
    secondaryMetric: {
      label: "Capacité phys.",
      unit: "/6",
      decimals: 1,
      getValue: (item) => item?.physicalCap,
    },
    getValue: (item) => item?.eveningSrpe,
  },
  {
    id: "stress",
    chip: "🧘 Stress & Équilibre",
    title: "📈 Bilan du soir — Stress général & Équilibre",
    subtitle: "Charge allostatique (/6) & Stabilité émotionnelle (/6)",
    unit: "/6",
    decimals: 1,
    lowerIsBetter: true,
    primaryLabel: "Stress (/6)",
    primaryColor: "#F59E0B",
    extraSeries: [
      { label: "Équilibre (/6)", color: "#34D399", getValue: (item) => item?.emotionalBalance },
    ],
    secondaryMetric: {
      label: "Nutrition",
      unit: "/3",
      decimals: 1,
      getValue: (item) => item?.fuelingRecov,
    },
    getValue: (item) => item?.overallStress,
  },
]);

/** @type {HTMLElement | null} */
let activeContainer = null;
/** @type {{ update: () => void, destroy: () => void } | null} */
let activeHistoryWidget = null;
/** @type {(() => void) | null} */
let unsubscribeBridge = null;
/** @type {((active: boolean) => void) | null} */
let activeSetFocusMode = null;
let activeMountToken = 0;

export function getAnchorText(field, val) {
  const ref = ANCHORS[field];
  if (!ref) return "";
  if (Array.isArray(ref)) return ref[val] ?? "";
  const keys = Object.keys(ref).map(Number).sort((a, b) => a - b);
  let chosen = keys[0];
  for (const k of keys) {
    if (val >= k) chosen = k;
  }
  return ref[chosen] ?? "";
}

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function offsetLocalDateIso(offsetDays = 0, now = new Date()) {
  const d = new Date(now.getTime());
  d.setDate(d.getDate() + offsetDays);
  return todayLocalIso(d);
}

/**
 * Construit un enregistrement normalisé et le patch Intervals.icu Wellness (11 champs)
 * à partir de l'état du formulaire « Bilan du soir ».
 */
export function buildEveningPayload(formState, dateIso = todayLocalIso()) {
  const safeDate = ISO_DATE_RE.test(String(dateIso || "").trim())
    ? String(dateIso).trim()
    : todayLocalIso();
  const eveningSrpe = Math.round(clampNum(formState?.eveningSrpe, 0, 10, 4));
  const muscularStress = Math.round(clampNum(formState?.muscularStress, 0, 6, 2));
  const physicalCap = Math.round(clampNum(formState?.physicalCap, 0, 6, 4));
  const cogHours = Math.round(clampNum(formState?.cogHours, 0, 16, 4) * 10) / 10;
  const mentalDemand = Math.round(clampNum(formState?.mentalDemand, 0, 10, 5));
  const cogLoadUA = Math.round(cogHours * mentalDemand * 10) / 10;
  const frustrationTilt = Math.round(clampNum(formState?.frustrationTilt, 0, 10, 2));
  const overallStress = Math.round(clampNum(formState?.overallStress, 0, 6, 2));
  const emotionalBalance = Math.round(clampNum(formState?.emotionalBalance, 0, 6, 4));
  const fuelingRecov = Math.round(clampNum(formState?.fuelingRecov, 0, 3, 2));
  const tagsRaw = Array.isArray(formState?.sleepHygieneTags) && formState.sleepHygieneTags.length > 0
    ? formState.sleepHygieneTags.map((t) => String(t))
    : ["none"];
  const sleepHygiene = tagsRaw.includes("none") ? 1 : 0;

  const entry = {
    date: safeDate,
    eveningSrpe,
    muscularStress,
    physicalCap,
    cogHours,
    mentalDemand,
    cogLoadUA,
    frustrationTilt,
    overallStress,
    emotionalBalance,
    fuelingRecov,
    sleepHygiene,
    sleepHygieneTags: tagsRaw,
    source: "local",
    at: new Date().toISOString(),
  };

  const intervalsPatch = {
    EveningSrpe: eveningSrpe,
    MuscularStress: muscularStress,
    PhysicalCap: physicalCap,
    CogHours: cogHours,
    MentalDemand: mentalDemand,
    CogLoadUA: cogLoadUA,
    FrustrationTilt: frustrationTilt,
    OverallStress: overallStress,
    EmotionalBalance: emotionalBalance,
    FuelingRecov: fuelingRecov,
    SleepHygiene: sleepHygiene,
  };

  return { entry, intervalsPatch };
}

function createDefaultFormState() {
  return {
    eveningSrpe: 4,
    muscularStress: 2,
    physicalCap: 4,
    cogHours: 4.0,
    mentalDemand: 5,
    frustrationTilt: 2,
    overallStress: 2,
    emotionalBalance: 4,
    fuelingRecov: 2,
    sleepHygieneTags: ["none"],
  };
}

function hydrateFormStateFromEntry(entry) {
  const base = createDefaultFormState();
  if (!entry || typeof entry !== "object") return base;
  if (Number.isFinite(Number(entry.eveningSrpe))) base.eveningSrpe = Math.round(clampNum(entry.eveningSrpe, 0, 10, base.eveningSrpe));
  if (Number.isFinite(Number(entry.muscularStress))) base.muscularStress = Math.round(clampNum(entry.muscularStress, 0, 6, base.muscularStress));
  if (Number.isFinite(Number(entry.physicalCap))) base.physicalCap = Math.round(clampNum(entry.physicalCap, 0, 6, base.physicalCap));
  if (Number.isFinite(Number(entry.cogHours))) base.cogHours = Math.round(clampNum(entry.cogHours, 0, 16, base.cogHours) * 10) / 10;
  if (Number.isFinite(Number(entry.mentalDemand))) base.mentalDemand = Math.round(clampNum(entry.mentalDemand, 0, 10, base.mentalDemand));
  if (Number.isFinite(Number(entry.frustrationTilt))) base.frustrationTilt = Math.round(clampNum(entry.frustrationTilt, 0, 10, base.frustrationTilt));
  if (Number.isFinite(Number(entry.overallStress))) base.overallStress = Math.round(clampNum(entry.overallStress, 0, 6, base.overallStress));
  if (Number.isFinite(Number(entry.emotionalBalance))) base.emotionalBalance = Math.round(clampNum(entry.emotionalBalance, 0, 6, base.emotionalBalance));
  if (Number.isFinite(Number(entry.fuelingRecov))) base.fuelingRecov = Math.round(clampNum(entry.fuelingRecov, 1, 3, base.fuelingRecov));
  if (Array.isArray(entry.sleepHygieneTags) && entry.sleepHygieneTags.length > 0) {
    base.sleepHygieneTags = entry.sleepHygieneTags.map((t) => String(t));
  } else if (Number.isFinite(Number(entry.sleepHygiene))) {
    base.sleepHygieneTags = Number(entry.sleepHygiene) >= 0.5 ? ["none"] : ["late_screen"];
  }
  return base;
}

function destroyHistoryWidget() {
  if (activeHistoryWidget) {
    try {
      activeHistoryWidget.destroy();
    } catch {
      // Nettoyage best-effort
    }
    activeHistoryWidget = null;
  }
}

export async function mount(container, ctx = {}) {
  unmount();
  activeMountToken += 1;
  const myMountToken = activeMountToken;
  activeContainer = container;
  activeSetFocusMode = typeof ctx.setFocusMode === "function" ? ctx.setFocusMode : null;
  const doc = ctx.doc ?? undefined;
  const storage = ctx.storageImpl ?? null;

  let history = readTestHistory("evening", storage);
  let selectedDate = todayLocalIso();
  const existingToday = history.find((item) => item.date === selectedDate) ?? null;
  let formState = hydrateFormStateFromEntry(existingToday);
  let activeStepIndex = 0;
  let selectedMetricId = CHART_METRICS[0].id;
  let focusEnabled = false;
  let isSaving = false;

  const dateInput = /** @type {HTMLInputElement} */ (
    h("input", {
      __doc: doc,
      id: "eveningDateInput",
      type: "date",
      className: "evening-date-input tabular-nums",
      value: selectedDate,
      "aria-label": "Date du bilan du soir",
    })
  );
  const btnToday = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "Aujourd'hui")
  );
  const btnYesterday = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "Hier")
  );
  const btnFocus = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "Mode Focus")
  );
  const icuStatusBadge = h("span", { __doc: doc, className: "readiness-icu-pill" });
  const btnSyncHistory = /** @type {HTMLButtonElement} */ (
    h("button", { __doc: doc, type: "button", className: "btn btn-ghost btn-sm" }, "↻ Sync Intervals")
  );

  const stepBar = h("div", {
    __doc: doc,
    className: "checkin-stepper-bar",
    role: "tablist",
    "aria-label": "Étapes du bilan du soir",
  });
  const stepStage = h("div", { __doc: doc, className: "checkin-step-body evening-step-stage" });
  const kpiStrip = h("div", { __doc: doc, className: "native-kpi-row native-kpi-row-compact" });
  const feedbackEl = h("p", { __doc: doc, className: "native-feedback", "aria-live": "polite" });
  const historyList = h("ul", { __doc: doc, className: "native-history-list" });
  const chartMetricTabs = h("div", {
    __doc: doc,
    className: "cockpit-trend-tabs",
    role: "tablist",
    "aria-label": "Métrique historique du bilan du soir",
  });
  const historyChartHost = h("div", { __doc: doc, className: "native-history-chart-slot" });

  function updateIcuBadge() {
    const creds = resolveIntervalsCredentials({ localConfigKey: EVENING_LOCAL_CFG_KEY, storageImpl: storage });
    if (creds.configured) {
      const originLabel =
        creds.source === "vault" ? "Coffre-fort" : creds.source === "local" ? "Config locale" : "Mixte";
      icuStatusBadge.dataset.tone = "ok";
      icuStatusBadge.textContent = `Intervals : prêt (${originLabel})`;
    } else {
      icuStatusBadge.dataset.tone = "warn";
      icuStatusBadge.textContent = "Intervals : local seul";
    }
  }

  function renderKpis() {
    clearEl(kpiStrip);
    const cogLoad = Math.round(formState.cogHours * formState.mentalDemand * 10) / 10;
    const sleepOk = formState.sleepHygieneTags.includes("none");
    const cogFlag = cogLoad >= 30 || formState.frustrationTilt >= 6 ? "AMBER" : "GREEN";
    const physFlag = formState.muscularStress >= 5 || formState.physicalCap <= 1 ? "RED" : "GREEN";

    const cards = [
      ["sRPE", `${formState.eveningSrpe}/10`, null],
      ["Musc. / Cap.", `${formState.muscularStress}/6 · ${formState.physicalCap}/6`, physFlag],
      ["Charge cog.", `${cogLoad.toFixed(1)} UA`, cogFlag],
      ["Pré-sommeil", sleepOk ? "Propre (1)" : "Perturbé (0)", sleepOk ? "GREEN" : "AMBER"],
    ];

    for (const [label, val, flag] of cards) {
      const attrs = { __doc: doc, className: "native-kpi-card" };
      if (flag) attrs.dataset = { flag };
      kpiStrip.appendChild(
        h(
          "div",
          attrs,
          h("span", { __doc: doc, className: "native-kpi-label" }, label),
          h("strong", { __doc: doc, className: "native-kpi-value tabular-nums" }, val)
        )
      );
    }
  }

  function createSliderControl({ id, label, min, max, step = 1, unit = "", field, formatVal }) {
    const current = formState[field];
    const valueEl = h(
      "strong",
      { __doc: doc, className: "evening-slider-value tabular-nums" },
      formatVal ? formatVal(current) : `${current}${unit}`
    );
    const anchorEl = h(
      "span",
      { __doc: doc, className: "evening-slider-anchor" },
      field === "cogHours"
        ? `Charge cumulative : ${(formState.cogHours * formState.mentalDemand).toFixed(1)} UA`
        : getAnchorText(field, Number(current))
    );
    const inputEl = /** @type {HTMLInputElement} */ (
      h("input", {
        __doc: doc,
        id,
        type: "range",
        className: "evening-range",
        min: String(min),
        max: String(max),
        step: String(step),
        value: String(current),
      })
    );

    inputEl.addEventListener("input", () => {
      const num = step < 1 ? Math.round(Number(inputEl.value) * 10) / 10 : Math.round(Number(inputEl.value));
      formState[field] = num;
      valueEl.textContent = formatVal ? formatVal(num) : `${num}${unit}`;
      if (field === "cogHours") {
        anchorEl.textContent = `Charge cumulative : ${(formState.cogHours * formState.mentalDemand).toFixed(1)} UA`;
      } else {
        anchorEl.textContent = getAnchorText(field, num);
        if (field === "mentalDemand") {
          const cogAnchor = stepStage.querySelector?.("[data-cog-load-hint]");
          if (cogAnchor) {
            cogAnchor.textContent = `Charge cumulative : ${(formState.cogHours * formState.mentalDemand).toFixed(1)} UA`;
          }
        }
      }
      renderKpis();
    });

    if (field === "cogHours") {
      anchorEl.dataset.cogLoadHint = "true";
    }

    return h(
      "div",
      { __doc: doc, className: "evening-slider-field" },
      h(
        "div",
        { __doc: doc, className: "evening-slider-head" },
        h("label", { __doc: doc, for: id, className: "evening-slider-label" }, label),
        valueEl
      ),
      inputEl,
      anchorEl
    );
  }

  function renderStepBar() {
    clearEl(stepBar);
    EVENING_STEPS.forEach((step, idx) => {
      const btn = h(
        "button",
        {
          __doc: doc,
          type: "button",
          role: "tab",
          className: "checkin-step-pill",
          dataset: {
            active: String(idx === activeStepIndex),
            stepId: step.id,
          },
          "aria-selected": String(idx === activeStepIndex),
          onClick: () => {
            activeStepIndex = idx;
            renderStep();
          },
        },
        step.label
      );
      stepBar.appendChild(btn);
    });
  }

  async function saveEveningCheckin() {
    if (isSaving) return;
    const rawDate = dateInput.value || dateInput.getAttribute?.("value") || selectedDate;
    const targetDate = String(rawDate || "").trim();
    if (!ISO_DATE_RE.test(targetDate)) {
      feedbackEl.dataset.tone = "error";
      feedbackEl.textContent = "Date invalide (format AAAA-MM-JJ requis).";
      return;
    }

    isSaving = true;
    selectedDate = targetDate;
    const { entry, intervalsPatch } = buildEveningPayload(formState, selectedDate);

    history = mergeTestHistory("evening", [entry], history, 365);
    writeLocalArray(EVENING_STORAGE_KEY, history, 365, storage);

    // Mise à jour ledger dédiée (`eveningCheckin`) sans jamais écraser les drapeaux matinaux SNA/SNC/Tendon
    const updatedLedger = recordEveningCheckin(entry, storage);

    const targetBridge =
      ctx.bridge ?? (typeof window !== "undefined" ? getHubBridge("bilan-soir") : null);
    try {
      targetBridge?.notifyLedgerUpdated?.({
        sourceModule: "bilan-soir",
        eveningCheckin: updatedLedger.eveningCheckin,
        date: entry.date,
      });
    } catch {
      // Diffusion best-effort
    }

    feedbackEl.dataset.tone = "pending";
    feedbackEl.textContent = "Enregistrement local, ledger & synchro Intervals.icu en cours…";

    const enqueueFn = ctx.dataClient?.enqueueUnifiedEvent ?? enqueueUnifiedEvent;
    let outboxRes = { flushed: false };
    try {
      outboxRes = await enqueueFn({
        source_module: "bilan-soir",
        event_type: "evening_checkin",
        event_date: entry.date,
        payload: entry,
      });
    } catch {
      outboxRes = { flushed: false };
    }

    const intervalsRes = await pushWellnessToIntervals(intervalsPatch, {
      dateIso: entry.date,
      localConfigKey: EVENING_LOCAL_CFG_KEY,
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
    });

    isSaving = false;
    if (myMountToken !== activeMountToken) return;

    if (intervalsRes.ok) {
      recordConfirmedIntervalsEntry("evening", entry, storage);
      refreshIntervalsHistory({ announce: false }).catch(() => {});
    }

    const summary = `Bilan ${entry.date} · sRPE ${entry.eveningSrpe}/10 · Cog ${entry.cogLoadUA.toFixed(1)} UA`;
    const fb = formatReadinessFeedback(summary, {
      ledger: updatedLedger,
      outbox: outboxRes,
      intervals: intervalsRes,
    });
    feedbackEl.dataset.tone = fb.tone;
    feedbackEl.textContent = fb.text;

    renderKpis();
    renderHistoryList();
    activeHistoryWidget?.update();
    ctx.onReadinessUpdated?.();
  }

  function renderStep() {
    renderStepBar();
    clearEl(stepStage);

    const step = EVENING_STEPS[activeStepIndex] ?? EVENING_STEPS[0];
    stepStage.dataset.stepId = step.id;

    stepStage.appendChild(
      h(
        "div",
        { __doc: doc, className: "checkin-step-head" },
        h("strong", { __doc: doc }, step.title),
        h("span", { __doc: doc, className: "native-meta-line" }, step.subtitle)
      )
    );

    if (step.id === "physique") {
      stepStage.appendChild(
        createSliderControl({
          id: "eveningSrpeInput",
          label: "Effort perçu global (sRPE)",
          min: 0,
          max: 10,
          step: 1,
          unit: " / 10",
          field: "eveningSrpe",
        })
      );
      stepStage.appendChild(
        createSliderControl({
          id: "eveningMuscularInput",
          label: "Contrainte musculaire",
          min: 0,
          max: 6,
          step: 1,
          unit: " / 6",
          field: "muscularStress",
        })
      );
      stepStage.appendChild(
        createSliderControl({
          id: "eveningPhysicalCapInput",
          label: "Capacité physique résiduelle",
          min: 0,
          max: 6,
          step: 1,
          unit: " / 6",
          field: "physicalCap",
        })
      );
    } else if (step.id === "cognitif") {
      stepStage.appendChild(
        createSliderControl({
          id: "eveningCogHoursInput",
          label: "Volume de travail cognitif (h)",
          min: 0,
          max: 16,
          step: 0.5,
          field: "cogHours",
          formatVal: (v) => `${Number(v).toFixed(1)} h`,
        })
      );
      stepStage.appendChild(
        createSliderControl({
          id: "eveningMentalDemandInput",
          label: "Exigence mentale",
          min: 1,
          max: 10,
          step: 1,
          unit: " / 10",
          field: "mentalDemand",
        })
      );
      stepStage.appendChild(
        createSliderControl({
          id: "eveningFrustrationInput",
          label: "Frustration & Tilt",
          min: 1,
          max: 10,
          step: 1,
          unit: " / 10",
          field: "frustrationTilt",
        })
      );
    } else {
      stepStage.appendChild(
        createSliderControl({
          id: "eveningOverallStressInput",
          label: "Stress général",
          min: 0,
          max: 6,
          step: 1,
          unit: " / 6",
          field: "overallStress",
        })
      );
      stepStage.appendChild(
        createSliderControl({
          id: "eveningEmotionalInput",
          label: "Équilibre émotionnel",
          min: 0,
          max: 6,
          step: 1,
          unit: " / 6",
          field: "emotionalBalance",
        })
      );

      // Nutrition & Récupération (1-3)
      const fuelingRow = h(
        "div",
        { __doc: doc, className: "evening-segmented-group", role: "group", "aria-label": "Nutrition et récupération" },
        ...FUELING_OPTIONS.map((opt) =>
          h(
            "button",
            {
              __doc: doc,
              type: "button",
              className: "evening-seg-btn",
              dataset: { active: String(formState.fuelingRecov === opt.value), val: String(opt.value) },
              onClick: () => {
                formState.fuelingRecov = opt.value;
                renderStep();
                renderKpis();
              },
            },
            opt.label
          )
        )
      );
      stepStage.appendChild(
        h(
          "div",
          { __doc: doc, className: "evening-slider-field" },
          h(
            "div",
            { __doc: doc, className: "evening-slider-head" },
            h("span", { __doc: doc, className: "evening-slider-label" }, "Nutrition & Récupération"),
            h("strong", { __doc: doc, className: "evening-slider-value tabular-nums" }, `${formState.fuelingRecov} / 3`)
          ),
          fuelingRow
        )
      );

      // Hygiène pré-sommeil (tags)
      const tagSet = new Set(formState.sleepHygieneTags);
      const tagsRow = h(
        "div",
        { __doc: doc, className: "evening-segmented-group", role: "group", "aria-label": "Perturbateurs pré-sommeil" },
        ...SLEEP_TAG_OPTIONS.map((opt) =>
          h(
            "button",
            {
              __doc: doc,
              type: "button",
              className: "evening-seg-btn",
              dataset: { active: String(tagSet.has(opt.id)), tag: opt.id },
              onClick: () => {
                const next = new Set(formState.sleepHygieneTags);
                if (opt.id === "none") {
                  next.clear();
                  next.add("none");
                } else {
                  next.delete("none");
                  if (next.has(opt.id)) next.delete(opt.id);
                  else next.add(opt.id);
                  if (next.size === 0) next.add("none");
                }
                formState.sleepHygieneTags = Array.from(next);
                renderStep();
                renderKpis();
              },
            },
            opt.label
          )
        )
      );
      const sleepStatusText = tagSet.has("none") ? "Aucun perturbateur (1)" : "Perturbateur présent (0)";
      stepStage.appendChild(
        h(
          "div",
          { __doc: doc, className: "evening-slider-field" },
          h(
            "div",
            { __doc: doc, className: "evening-slider-head" },
            h("span", { __doc: doc, className: "evening-slider-label" }, "Hygiène pré-sommeil"),
            h("strong", { __doc: doc, className: "evening-slider-value tabular-nums" }, sleepStatusText)
          ),
          tagsRow
        )
      );
    }

    // Navigation exclusive entre étapes
    const navRow = h("div", { __doc: doc, className: "checkin-nav-actions" });
    if (activeStepIndex > 0) {
      navRow.appendChild(
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: "btn btn-ghost",
            dataset: { navAction: "prev" },
            onClick: () => {
              activeStepIndex -= 1;
              renderStep();
            },
          },
          "← Précédent"
        )
      );
    }
    if (activeStepIndex < EVENING_STEPS.length - 1) {
      navRow.appendChild(
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: "btn btn-primary",
            dataset: { navAction: "next" },
            onClick: () => {
              activeStepIndex += 1;
              renderStep();
            },
          },
          "Suivant →"
        )
      );
    } else {
      navRow.appendChild(
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            className: "btn btn-primary",
            dataset: { navAction: "save" },
            onClick: () => {
              saveEveningCheckin().catch(() => {});
            },
          },
          "Enregistrer & Synchroniser"
        )
      );
    }
    stepStage.appendChild(navRow);
  }

  function renderHistoryList() {
    clearEl(historyList);
    if (history.length === 0) {
      historyList.appendChild(
        h("li", { __doc: doc, className: "native-empty" }, "Aucun bilan du soir enregistré.")
      );
      return;
    }
    for (const item of history.slice(0, 7)) {
      const srpe = item.eveningSrpe != null ? `sRPE ${item.eveningSrpe}/10` : "sRPE —";
      const musc = item.muscularStress != null ? `Musc ${item.muscularStress}/6` : null;
      const cog = item.cogLoadUA != null ? `Cog ${Number(item.cogLoadUA).toFixed(1)} UA` : null;
      const stress = item.overallStress != null ? `Stress ${item.overallStress}/6` : null;
      const fuel = item.fuelingRecov != null ? `Nut ${item.fuelingRecov}/3` : null;
      const summary = [srpe, musc, cog, stress, fuel].filter(Boolean).join(" · ");
      historyList.appendChild(
        h(
          "li",
          { __doc: doc, className: "native-history-item" },
          h("span", { __doc: doc, className: "tabular-nums" }, String(item.date ?? "")),
          h("strong", { __doc: doc, className: "tabular-nums" }, summary)
        )
      );
    }
  }

  function mountSelectedChart(metricId) {
    const cfg = CHART_METRICS.find((m) => m.id === metricId) ?? CHART_METRICS[0];
    selectedMetricId = cfg.id;
    clearEl(chartMetricTabs);
    for (const m of CHART_METRICS) {
      chartMetricTabs.appendChild(
        h(
          "button",
          {
            __doc: doc,
            type: "button",
            role: "tab",
            className: "cockpit-trend-tab",
            dataset: { active: String(m.id === selectedMetricId), metricId: m.id },
            onClick: () => mountSelectedChart(m.id),
          },
          m.chip
        )
      );
    }

    destroyHistoryWidget();
    activeHistoryWidget = mountTestHistoryWidget(historyChartHost, {
      ...cfg,
      getData: () => readIntervalsChartHistory("evening", storage),
      sourceLabel: "Source : Intervals.icu",
      emptyMessage: "Aucun bilan du soir sur Intervals.icu. Clique sur « ↻ Sync Intervals » ou configure tes clés.",
      bridge: ctx.bridge ?? null,
      doc,
    });
  }

  function loadDateIntoForm(dateStr) {
    if (!ISO_DATE_RE.test(dateStr)) return;
    selectedDate = dateStr;
    dateInput.value = dateStr;
    const found = history.find((item) => item.date === dateStr) ?? null;
    formState = hydrateFormStateFromEntry(found);
    renderStep();
    renderKpis();
    if (found) {
      feedbackEl.dataset.tone = "ok";
      feedbackEl.textContent = `Bilan du ${dateStr} chargé pour consultation ou mise à jour.`;
    } else {
      feedbackEl.dataset.tone = "";
      feedbackEl.textContent = "";
    }
  }

  btnToday.addEventListener("click", () => loadDateIntoForm(offsetLocalDateIso(0)));
  btnYesterday.addEventListener("click", () => loadDateIntoForm(offsetLocalDateIso(-1)));
  dateInput.addEventListener("change", () => loadDateIntoForm(dateInput.value));

  btnFocus.addEventListener("click", () => {
    focusEnabled = !focusEnabled;
    activeSetFocusMode?.(focusEnabled);
    btnFocus.textContent = focusEnabled ? "Quitter Focus" : "Mode Focus";
  });

  async function refreshIntervalsHistory({ announce = false } = {}) {
    btnSyncHistory.disabled = true;
    const bundle = typeof ctx.getBundle === "function" ? ctx.getBundle() : null;
    const res = await syncTestHistoryFromIntervals("evening", {
      storageImpl: storage,
      fetchImpl: ctx.fetchImpl,
      navigatorImpl: ctx.navigatorImpl,
      bundleDaily: bundle?.cockpit_today?.daily_28d ?? null,
      localConfigKey: EVENING_LOCAL_CFG_KEY,
      bridge: ctx.bridge ?? null,
    });
    if (myMountToken !== activeMountToken) return res;
    btnSyncHistory.disabled = false;
    history = res.entries;
    updateIcuBadge();
    renderHistoryList();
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

  const dateBar = h(
    "div",
    { __doc: doc, className: "evening-date-bar" },
    dateInput,
    btnToday,
    btnYesterday,
    btnFocus
  );

  const mainCard = h(
    "article",
    { __doc: doc, className: "section-card native-module-card" },
    h(
      "div",
      { __doc: doc, className: "section-head" },
      h("h2", { __doc: doc, className: "section-title" }, "🌙 Bilan du soir"),
      h("span", { __doc: doc, className: "section-meta" }, "Vespéral · 11 champs ICU")
    ),
    dateBar,
    h("div", { __doc: doc, className: "readiness-status-strip" }, icuStatusBadge, btnSyncHistory),
    stepBar,
    stepStage,
    kpiStrip,
    feedbackEl
  );

  const chartSection = h(
    "section",
    { __doc: doc, className: "cockpit-trends-section evening-history-section" },
    chartMetricTabs,
    historyChartHost
  );

  const histDetails = h(
    "details",
    { __doc: doc, className: "section-card native-module-card native-history-details" },
    h("summary", { __doc: doc, className: "native-history-summary" }, "Historique Bilan du soir (7 derniers jours)"),
    historyList
  );

  clearEl(container);
  container.appendChild(
    h(
      "div",
      { __doc: doc, className: "native-view-stack native-view-stack-dense" },
      mainCard,
      chartSection,
      histDetails
    )
  );

  updateIcuBadge();
  renderStep();
  renderKpis();
  renderHistoryList();
  mountSelectedChart(selectedMetricId);
  refreshIntervalsHistory({ announce: false }).catch(() => {});

  if (ctx.bridge && typeof ctx.bridge.subscribe === "function") {
    unsubscribeBridge = ctx.bridge.subscribe((msg) => {
      if (myMountToken !== activeMountToken) return;
      if (
        msg?.type === HUB_EVENTS.LEDGER_UPDATED ||
        msg?.type === HUB_EVENTS.SNAPSHOT_UPDATED ||
        msg?.type === HUB_EVENTS.VAULT_UPDATED
      ) {
        history = readTestHistory("evening", storage);
        updateIcuBadge();
        renderHistoryList();
        activeHistoryWidget?.update();
      }
    });
  }
}

export function unmount() {
  activeMountToken += 1;
  if (activeSetFocusMode) {
    try {
      activeSetFocusMode(false);
    } catch {
      // ignore
    }
    activeSetFocusMode = null;
  }
  if (unsubscribeBridge) {
    try {
      unsubscribeBridge();
    } catch {
      // ignore
    }
    unsubscribeBridge = null;
  }
  destroyHistoryWidget();
  if (activeContainer) {
    clearEl(activeContainer);
    activeContainer = null;
  }
}
