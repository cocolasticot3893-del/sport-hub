(function () {
  "use strict";

  function textOf(selector) {
    var el = document.querySelector(selector);
    return el ? String(el.textContent || "").trim() : "";
  }

  function selectedText(selector) {
    var el = document.querySelector(selector);
    if (!el || !el.options || el.selectedIndex < 0) return "";
    return String(el.options[el.selectedIndex].text || el.value || "").trim();
  }

  function initWebMentalHelp() {
    if (!window.GeminiHelpWidget) return;

    window.GeminiHelpWidget.init({
      appName: "WebMental",
      appSubtitle: "Régulation mentale, JITAI, PETTLEP & BET",
      mode: "client",
      manual: {
        summary:
          "WebMental est une PWA offline-first dédiée à la préparation mentale sportive : cockpit JITAI synchronisé avec Intervals.icu, plans Si-Alors, imagerie PETTLEP 7 dimensions, entraînement cognitif BET (Stroop / Go-No-Go) et suivi de transfert terrain.",
        sections: [
          {
            icon: "🧭",
            title: "Cockpit JITAI & Lecteur",
            items: [
              "Synchro Intervals 1-clic : importe VFC (rMSSD), sommeil, TSB et séances du jour.",
              "Curseurs Activation subjective (1–10) et Fatigue mentale perçue (≥ 8 active le garde-fou SNC).",
              "Génération Déterministe (hors-ligne) ou Gemini, lecteur respiratoire et guidage vocal Web Speech."
            ]
          },
          {
            icon: "🛠️",
            title: "Forge Terrain (Si-Alors & PETTLEP)",
            items: [
              "Plans Si-Alors filtrables par catégorie (pain, pacing, doubt, technical, environment, rival).",
              "Cartes Self-Talk Instructionnel vs Motivationnel avec mot-clé d'ancrage.",
              "Constructeur PETTLEP 7 dimensions adapté à la discipline (ride, run, swim, default)."
            ]
          },
          {
            icon: "🧠",
            title: "BET (Brain Endurance Training)",
            items: [
              "Protocoles cognitifs Stroop, Go / No-Go ou Mixte (3 à 15 min) pré, inter ou post-séance.",
              "Télémétrie temps réel : essais, précision, latence médiane et RMSSD via capteur BLE HR.",
              "Alerte garde-fou SNC automatique en cas de fatigue mentale élevée."
            ]
          },
          {
            icon: "📊",
            title: "Débrief, Transfert & Réglages",
            items: [
              "Débrief 30s (RPE Physique/Mental, posture MAC Acceptation/Lutte, exécution Si-Alors).",
              "Envoi vers Intervals.icu ou Google Drive, avec file Outbox hors-ligne.",
              "Coffre-fort unifié GLOBAL_ATHLETE_VAULT_V1 et export/import JSON local WEBMENTAL_STATE_V1."
            ]
          }
        ],
        quickQuestions: [
          "Quand le garde-fou SNC s'active-t-il en JITAI et BET ?",
          "Comment créer un plan Si-Alors efficace ?",
          "Quelle différence entre Self-Talk instructionnel et motivationnel ?",
          "Comment fonctionne la file Outbox hors-ligne ?"
        ]
      },
      quickActions: [
        "Interpréter mon état JITAI actuel",
        "Choisir un protocole BET adapté",
        "Formuler un plan Si-Alors pour ma séance",
        "Analyser mes métriques de transfert"
      ],
      systemPrompt:
        "Tu es l'assistant expert de WebMental (préparation mentale sportive, psychologie de la performance, imagerie PETTLEP, plans Si-Alors, approche MAC et Brain Endurance Training). Appuie-toi sur le manuel et le contexte visible pour donner des réponses concises, pratiques et scientifiquement rigoureuses en français.",
      getContext: function () {
        var activeTab = textOf('.tab-btn[aria-selected="true"]');
        var lines = [
          "Onglet actif: " + (activeTab || "Cockpit JITAI"),
          "Disponibilité mentale: " + (textOf("#readiness-score-value") || "—") + " (" + (textOf("#readiness-state-badge") || "—") + ")",
          "VFC: " + (textOf("#metric-hrv-today") || "—") + " | Sommeil: " + (textOf("#metric-sleep") || "—") + " | TSB: " + (textOf("#metric-tsb") || "—"),
          "JITAI Activation: " + (textOf("#label-arousal") || "—") + "/10 | Fatigue mentale: " + (textOf("#label-mental-fatigue") || "—") + "/10",
          "Contexte sélectionné: " + (selectedText("#select-jitai-context") || "—"),
          "Protocole affiché: " + (textOf("#coaching-protocol-title") || "—") + " (étape: " + (textOf("#player-step-label") || "—") + ")",
          "BET live: mode=" + (selectedText("#bet-mode") || "—") + ", essais=" + (textOf("#bet-live-trials") || "0") + ", précision=" + (textOf("#bet-live-accuracy") || "—") + ", latence=" + (textOf("#bet-live-median-rt") || "—"),
          "Transfert: ratio M/P=" + (textOf("#transfer-ratio") || "—") + ", Si-Alors=" + (textOf("#transfer-ifthen-rate") || "—") + ", MAC=" + (textOf("#transfer-mac-rate") || "—") + ", Stroop=" + (textOf("#transfer-stroop-cost") || "—")
        ];
        return lines.join("\n");
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initWebMentalHelp, { once: true });
  } else {
    initWebMentalHelp();
  }
})();
