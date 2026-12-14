/**
 * Tiroir global unique « Coach & Aide » (`shared/coachDrawer.js`, Lot 2).
 * Remplace la multiplication des barres sticky `GeminiHelpWidget` dans les vues SPA natives.
 * - Zéro `innerHTML` / `outerHTML` (100 % `shared/dom.js`).
 * - Alimenté automatiquement par le contexte du module actif et le snapshot Lakehouse via `shared/aiCoach.js`.
 */

import { requestAiCoach } from "./aiCoach.js";
import { clearEl, h } from "./dom.js";

const MODULE_GUIDES = Object.freeze({
  cockpit: {
    title: "Cockpit Readiness & Parcours Matin",
    tips: [
      "Enchaîne Handgrip, WBLT, Neuro 90s et CMJ en 2 minutes avec un seul enregistrement synchronisé.",
      "Les z-scores 28j (SNA / SNC / Tendon) proviennent de athlete_master.duckdb ou du snapshot chiffré.",
      "Un drapeau ROUGE (z <= -1,5) signale une fatigue avérée : allège l'intensité ou décale kBox.",
    ],
    quickPrompts: [
      "Analyse mes z-scores SNA / SNC / Tendon du jour et recommande l'intensité de ma séance.",
      "Y a-t-il une dissociation entre mon état autonome (SNA) et neuromusculaire (SNC) ?",
    ],
  },
  handgrip: {
    title: "Handgrip — Force de préhension G/D",
    tips: [
      "Réalise 2 essais max par main au réveil (bras tendu le long du corps), retiens le pic en kg.",
      "Une chute > 5 % ou un z-score < -1,5 traduit une fatigue centrale (SNC).",
    ],
    quickPrompts: [
      "Interprète mon ratio Handgrip G/D et son évolution par rapport à ma baseline 28j.",
    ],
  },
  "wblt-ankle": {
    title: "WBLT Cheville & Raideur Achille",
    tips: [
      "Genou au mur sans décoller le talon : mesure la distance gros orteil–mur en cm à gauche et à droite.",
      "Asymétrie > 1,5 cm ou raideur matinale >= 4/5 : évite pliométrie et sprints en danseuse.",
    ],
    quickPrompts: [
      "Mon asymétrie WBLT ou ma raideur matinale impose-t-elle une adaptation tendon aujourd'hui ?",
    ],
  },
  "neuro-readiness": {
    title: "NeuroReadiness — PVT-B Réflexe",
    tips: [
      "Protocole PVT-B rapide (10 essais, horloge monotone performance.now()) mesurant la vigilance SNC.",
      "Un temps médian > 270 ms ou >= 2 lapses (> 355 ms) indique une dette de sommeil ou charge cognitive.",
    ],
    quickPrompts: [
      "Que signifie mon temps de réaction médian PVT-B pour la planification du jour ?",
    ],
  },
  cmj: {
    title: "CMJ Lab — Saut Contre-Mouvement",
    tips: [
      "3 sauts mains sur les hanches ; la hauteur de vol h = g·t²/8 (g = 9,81 m/s²) estime la fraîcheur SNC/Tendon.",
      "CV intra-séance > 4,5 % : recommence un essai propre pour fiabiliser la baseline.",
    ],
    quickPrompts: [
      "Analyse ma hauteur CMJ et mon RSI-mod pour calibrer le travail neuromusculaire.",
    ],
  },
});

const DEFAULT_GUIDE = Object.freeze({
  title: "Assistant Sport Hub",
  tips: [
    "Utilise la pastille en haut à droite pour basculer entre Lakehouse PC, Snapshot Mobile et Hors-ligne.",
    "Toutes les clés API restent stockées localement dans GLOBAL_ATHLETE_VAULT_V1.",
  ],
  quickPrompts: [
    "Fais-moi un point synthétique sur ma forme actuelle et mes priorités de la semaine.",
  ],
});

/**
 * Monte et contrôle le tiroir global Coach & Aide.
 * @param {object} options
 * @param {() => { moduleId: string | null, tabId: string, bundle: Record<string, unknown> | null }} options.getContext
 * @param {Storage | null} [options.storageImpl=null]
 * @param {typeof globalThis.fetch} [options.fetchImpl]
 */
export function createCoachDrawer({
  getContext,
  storageImpl = null,
  fetchImpl = undefined,
}) {
  /** @type {HTMLElement | null} */
  let backdropEl = null;
  /** @type {HTMLElement | null} */
  let guideBoxEl = null;
  /** @type {HTMLElement | null} */
  let messagesEl = null;
  /** @type {HTMLInputElement | null} */
  let inputEl = null;
  /** @type {HTMLButtonElement | null} */
  let sendBtnEl = null;
  let isOpen = false;
  let busy = false;

  function resolveGuide() {
    const ctx = getContext ? getContext() : { moduleId: null, tabId: "readiness", bundle: null };
    const key = ctx.moduleId || (ctx.tabId === "readiness" ? "cockpit" : "");
    return MODULE_GUIDES[key] || DEFAULT_GUIDE;
  }

  function appendMessage(role, text) {
    if (!messagesEl) return;
    const bubble = h(
      "div",
      { className: `coach-msg coach-msg-${role}` },
      h("span", { className: "coach-msg-role" }, role === "user" ? "Toi" : "Coach Gemini"),
      h("p", { className: "coach-msg-text" }, text)
    );
    messagesEl.appendChild(bubble);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  async function submitPrompt(rawPrompt) {
    const prompt = String(rawPrompt ?? "").trim();
    if (!prompt || busy) return;
    busy = true;
    if (sendBtnEl) sendBtnEl.disabled = true;
    appendMessage("user", prompt);

    const ctx = getContext ? getContext() : { moduleId: null, tabId: "readiness", bundle: null };
    const compactContext = ctx.bundle
      ? {
          active_module: ctx.moduleId || ctx.tabId,
          as_of: ctx.bundle?.meta?.as_of ?? null,
          cockpit_axes: ctx.bundle?.cockpit_today?.axes ?? null,
          thresholds: ctx.bundle?.context_metrics?.thresholds ?? null,
          alert_flags: ctx.bundle?.context_metrics?.alert_flags ?? null,
        }
      : { active_module: ctx.moduleId || ctx.tabId, note: "Aucun snapshot Lakehouse chargé." };

    try {
      const res = await requestAiCoach({
        prompt,
        systemInstruction:
          "Tu es un coach scientifique en physiologie d'endurance. Réponds en français concis, " +
          "en citant uniquement les métriques présentes dans le contexte vérifié sans jamais inventer de chiffre.",
        contextMetrics: compactContext,
        responseMimeType: "text/plain",
        storageImpl,
        ...(fetchImpl ? { fetchImpl } : {}),
      });
      appendMessage("ai", res.rawText);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erreur Coach Gemini.";
      appendMessage("error", msg);
    } finally {
      busy = false;
      if (sendBtnEl) sendBtnEl.disabled = false;
    }
  }

  function renderGuideSection() {
    if (!guideBoxEl) return;
    clearEl(guideBoxEl);
    const guide = resolveGuide();
    guideBoxEl.appendChild(h("h3", { className: "coach-guide-title" }, guide.title));
    guideBoxEl.appendChild(
      h(
        "ul",
        { className: "coach-guide-list" },
        ...guide.tips.map((tip) => h("li", null, tip))
      )
    );
    const liveCtx = getContext ? getContext() : { moduleId: null, tabId: "readiness", bundle: null };
    const b = liveCtx.bundle;
    const th = b?.context_metrics?.thresholds || {};
    const ax = b?.cockpit_today?.axes || {};
    const formatAxisStatus = (raw) => {
      if (raw === "GREEN") return "Vert";
      if (raw === "AMBER") return "Ambre";
      if (raw === "RED") return "Rouge";
      return "—";
    };
    const ctxBadges = [];
    ctxBadges.push(b?.meta?.as_of ? `Snapshot ${b.meta.as_of}` : "Mode local (sans snapshot)");
    if (th?.eftp_watts?.value) ctxBadges.push(`eFTP ${Math.round(th.eftp_watts.value)}W`);
    else if (th?.ftp_watts?.value) ctxBadges.push(`FTP ${Math.round(th.ftp_watts.value)}W`);
    if (th?.sv1_watts?.value && th?.sv2_watts?.value) {
      ctxBadges.push(`SV1/SV2 ${Math.round(th.sv1_watts.value)}/${Math.round(th.sv2_watts.value)}W`);
    }
    if (ax?.sna || ax?.snc || ax?.tendon) {
      ctxBadges.push(
        `SNA: ${formatAxisStatus(ax?.sna?.status)} · SNC: ${formatAxisStatus(ax?.snc?.status)} · Tendon: ${formatAxisStatus(ax?.tendon?.status)}`
      );
    }
    guideBoxEl.appendChild(
      h(
        "div",
        { className: "interference-bar", "aria-label": "Contexte injecté au Coach IA" },
        ...ctxBadges.map((txt) => h("span", { className: "seance-badge tabular-nums" }, txt))
      )
    );
    guideBoxEl.appendChild(
      h(
        "div",
        { className: "coach-quick-prompts" },
        ...guide.quickPrompts.map((q) =>
          h(
            "button",
            {
              type: "button",
              className: "pill-btn",
              onClick: () => {
                submitPrompt(q).catch(() => {});
              },
            },
            q
          )
        )
      )
    );
  }

  function ensureMounted(parent = document.body) {
    if (backdropEl) return;
    guideBoxEl = h("div", { className: "coach-guide-box" });
    messagesEl = h("div", { className: "coach-messages", "aria-live": "polite" });
    inputEl = /** @type {HTMLInputElement} */ (
      h("input", {
        type: "text",
        className: "coach-input",
        placeholder: "Pose une question au Coach (contexte Lakehouse injecté)…",
        autocomplete: "off",
      })
    );
    sendBtnEl = /** @type {HTMLButtonElement} */ (
      h("button", { type: "submit", className: "btn btn-primary btn-sm" }, "Envoyer")
    );

    const form = h(
      "form",
      {
        className: "coach-form",
        onSubmit: (ev) => {
          ev.preventDefault();
          const val = inputEl?.value ?? "";
          if (inputEl) inputEl.value = "";
          submitPrompt(val).catch(() => {});
        },
      },
      inputEl,
      sendBtnEl
    );

    const panel = h(
      "aside",
      {
        className: "coach-drawer",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "Coach Gemini et Aide contextuelle",
      },
      h(
        "header",
        { className: "coach-drawer-head" },
        h("h2", { className: "modal-title" }, "✨ Coach & Aide"),
        h(
          "button",
          {
            type: "button",
            className: "btn btn-ghost btn-sm",
            "aria-label": "Fermer le tiroir Coach",
            onClick: close,
          },
          "✕"
        )
      ),
      guideBoxEl,
      messagesEl,
      form
    );

    backdropEl = h(
      "div",
      {
        id: "coachDrawerBackdrop",
        className: "coach-drawer-backdrop",
        hidden: true,
        onClick: (ev) => {
          if (ev.target === backdropEl) close();
        },
      },
      panel
    );

    parent.appendChild(backdropEl);
  }

  function open() {
    if (typeof document !== "undefined") {
      ensureMounted(document.body);
    }
    if (!backdropEl) return;
    renderGuideSection();
    backdropEl.hidden = false;
    isOpen = true;
    inputEl?.focus?.();
  }

  function close() {
    if (backdropEl) {
      backdropEl.hidden = true;
    }
    isOpen = false;
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  function destroy() {
    if (backdropEl && backdropEl.parentNode) {
      backdropEl.parentNode.removeChild(backdropEl);
    }
    backdropEl = null;
    guideBoxEl = null;
    messagesEl = null;
    inputEl = null;
    sendBtnEl = null;
    isOpen = false;
  }

  return { open, close, toggle, destroy, submitPrompt, isOpen: () => isOpen };
}
