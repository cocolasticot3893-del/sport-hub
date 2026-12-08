(function () {
  "use strict";

  function textOf(selector) {
    var el = document.querySelector(selector);
    return el ? String(el.textContent || "").trim() : "";
  }

  function valueOf(selector) {
    var el = document.querySelector(selector);
    return el && el.value != null ? String(el.value).trim() : "";
  }

  function initWebRecoveryHelp() {
    if (!window.GeminiHelpWidget) return;

    window.GeminiHelpWidget.init({
      appName: "WebRecovery",
      appSubtitle: "Protocoles de récupération, BFR/KAATSU, IHHT & Garde-fous",
      mode: "client",
      manual: {
        summary:
          "WebRecovery est une PWA offline-first dédiée à la récupération physique (KAATSU/BFR, IHHT hypoxie/hyperoxie, thermique sauna/bain froid, bolster, auto-massage, mobilité, pressothérapie), sécurisée par des garde-fous médicaux fail-closed et connectée à Intervals.icu.",
        sections: [
          {
            icon: "📅",
            title: "Aujourd'hui & Minuteur Multi-Phases",
            items: [
              "Actualiser Intervals & Séance : calcule le score de récupération (/100) et filtre les exercices bloqués.",
              "Minuteur SVG multi-phases avec signaux audio/vibration et clôture vers l'Outbox hors-ligne.",
              "Surveillance SpO₂ en direct chaque seconde (onSafetyCheck, fraîcheur max 60 s en hypoxie) + oxymètre BLE."
            ]
          },
          {
            icon: "📚",
            title: "Catalogue, Protocoles & Matériel",
            items: [
              "Catalogue filtrable par recherche, famille et matériel disponible.",
              "Protocoles prédéfinis selon le contexte (post-vélo, post-muscu, HRV basse, soir).",
              "Onglet Matériel : activation unitaire ou tout activer / sans matériel (Mode Van)."
            ]
          },
          {
            icon: "🛡️",
            title: "Garde-Fous Médicaux & KAATSU/IHHT",
            items: [
              "15 vérifications de sécurité fail-closed (TVP, HTA, grossesse, fièvre, Raynaud, lésion <72h, etc.).",
              "Blocage automatique bain froid < 4 h après séance WebStrength.",
              "Plafonds KAATSU (bras 40–160 mmHg, jambes 60–240 mmHg, ≤15 min) et arrêt auto SpO₂ (80–95 %, défaut 85 %)."
            ]
          },
          {
            icon: "☁️",
            title: "Historique, Coffre-fort & Drive",
            items: [
              "Historique des séances terminées ou interrompues avec export JSON.",
              "Coffre-fort local unifié (Intervals, Gemini, Drive webhook Apps Script).",
              "File Outbox hors-ligne synchronisable en 1 clic dans l'en-tête."
            ]
          }
        ],
        quickQuestions: [
          "Comment fonctionne la sécurité SpO₂ (fraîcheur 60s) en IHHT ?",
          "Pourquoi le bain froid est-il bloqué après la musculation ?",
          "Quelles sont les plages de pression KAATSU bras et jambes ?",
          "Comment filtrer les protocoles selon mon matériel en Mode Van ?"
        ]
      },
      quickActions: [
        "Expliquer mon protocole recommandé",
        "Vérifier mes garde-fous et réglages actuels",
        "Adapter la récupération sans matériel",
        "Conseils post-séance selon mon score"
      ],
      systemPrompt:
        "Tu es l'assistant expert de WebRecovery (récupération sportive, physiologie, BFR/KAATSU, IHHT, thermothérapie, mobilité). Priorise toujours la sécurité médicale et les garde-fous configurés (ne recommande jamais de contourner un blocage de contre-indication). Réponds de façon concise et structurée en français.",
      getContext: function () {
        var activeTab = textOf('.nav-tab[aria-selected="true"]');
        var spo2 = valueOf("#live-spo2-input");
        var lines = [
          "Onglet actif: " + (activeTab || "Aujourd'hui"),
          "Statut sécurité: " + (textOf("#safety-status-pill") || "—") + " / " + (textOf("#today-safety-badge") || "—"),
          "Score récupération: " + (textOf("#today-recovery-score") || "—") + " (" + (textOf("#today-recovery-level") || "—") + ")",
          "Protocole recommandé: " + (textOf("#today-protocol-name") || "—"),
          "Séance chargée: " + (textOf("#kpi-session-name") || "Aucune") + " | Matériel prêt: " + (textOf("#kpi-equip-ready") || "0"),
          "Seuils actifs: SpO2=" + (textOf("#kpi-spo2-threshold") || "85 %") + " | KAATSU=" + (textOf("#kpi-kaatsu-caps") || "—"),
          "Minuteur: " + (textOf("#timer-title") || "—") + " [" + (textOf("#timer-status-badge") || "Prêt") + "] " + (textOf("#timer-clock") || "00:00") + " (" + (textOf("#timer-phase-label") || "—") + ")",
          "SpO2 live saisie: " + (spo2 ? spo2 + "%" : "non renseignée")
        ];
        return lines.join("\n");
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initWebRecoveryHelp, { once: true });
  } else {
    initWebRecoveryHelp();
  }
})();
