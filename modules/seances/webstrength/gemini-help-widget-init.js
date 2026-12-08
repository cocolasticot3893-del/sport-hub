/**
 * Initialisation du widget d'aide et de chat Gemini pour WebStrength.
 * Chargé en script externe (defer) pour respecter la CSP script-src 'self'.
 */
(function (global) {
  "use strict";

  function readText(selector) {
    var el = document.querySelector(selector);
    return el ? String(el.textContent || "").trim() : "";
  }

  function getWebStrengthContext() {
    var activeStepEl = document.querySelector("section.step-view:not([hidden])");
    var activeStep = activeStepEl ? activeStepEl.id : "step-1";

    var readinessBtn = document.querySelector("[data-readiness][aria-pressed='true']");
    var readiness = readinessBtn ? readinessBtn.getAttribute("data-readiness") : "—";

    var lumbarEl = document.getElementById("lumbar-switch");
    var lumbar = lumbarEl && lumbarEl.checked ? "Activée (décharge L4-L5)" : "Désactivée";

    var equipEls = document.querySelectorAll('[data-equip-toggle][aria-pressed="true"]');
    var equip = [];
    for (var i = 0; i < equipEls.length; i++) {
      equip.push(String(equipEls[i].textContent || "").trim());
    }

    var lines = [
      "Vue active : " + activeStep,
      "Réseau : " + (readText("#network-badge") || "—") + " | Outbox : " + (readText("#outbox-count") || "0"),
      "Intervals : " + (readText("#intervals-status-pill") || "—") + " | Gemini : " + (readText("#gemini-status-pill") || "—"),
      "Contexte J0/J-7 : HRV=" + (readText("#ctx-hrv") || "—") + " | PVT/Handgrip=" + (readText("#ctx-neuro") || "—") + " | Vélo veille=" + (readText("#ctx-bike") || "—") + " | Dernier Ecc=" + (readText("#ctx-ecc") || "—"),
      "Readiness sélectionnée : " + readiness + " | Raideur Lombaire : " + lumbar,
      "Matériel coché : " + (equip.length ? equip.join(", ") : "aucun"),
      "Séance active : " + (readText("#plan-theme") || "—") + " (" + (readText("#plan-source-badge") || "—") + ") | Règles : " + (readText("#plan-rules") || "—"),
      "Télémétrie live (Étape 2) : Load=" + (readText("#live-load") || "0") + ", Strain Ecc=" + (readText("#live-strain") || "0") + ", TUT=" + (readText("#live-tut") || "0s") + ", Compliance=" + (readText("#live-compliance") || "100%"),
      "Bilan final (Étape 3) : Load=" + (readText("#step3-load") || "0") + ", Strain Ecc=" + (readText("#step3-strain") || "0") + ", TUT=" + (readText("#step3-tut") || "0s") + ", Compliance=" + (readText("#step3-compliance") || "0%")
    ];
    return lines.join("\n");
  }

  function initWidget() {
    if (!global.GeminiHelpWidget || typeof global.GeminiHelpWidget.init !== "function") {
      return;
    }

    global.GeminiHelpWidget.init({
      appName: "WebStrength",
      appSubtitle: "PPG & Isoinertiel kBox",
      mode: "client",
      manual: {
        summary:
          "PWA de préparation physique neuro-symbolique (kBox isoinertielle, haltères, barre, kettlebell, élastiques, roue abdo, PDC) conçue pour fonctionner 100 % hors-ligne au garage avec télémétrie Intervals.icu.",
        sections: [
          {
            icon: "🚀",
            title: "Parcours en 3 étapes",
            items: [
              "Étape 1 (Contexte & Gatekeeper) : vérifiez HRV, PVT/Handgrip, vélo veille et dernier excentrique, réglez Readiness & Raideur Lombaire, puis touchez GREEN, ORANGE ou RED.",
              "Étape 2 (Exécution tactile) : utilisez Chrono Séance & Repos (Auto 2m30 / 1m30), cochez les séries, réglez k_ecc (1.0/1.3/1.7), RIR, sRPE (1-10) et durée.",
              "Étape 3 (Confirmation) : contrôlez Load, Strain Ecc, TUT Effectif, Compliance et le payload Markdown [TELEMETRY_JSON]."
            ]
          },
          {
            icon: "🛡️",
            title: "Règles symboliques & kBox",
            items: [
              "Règle 1 (< 36h post-excentrique ou Gate RED) : coupe la kBox jambes, bascule sur gainage, mobilité et haut du corps.",
              "Règle 2 (Raideur Lombaire ou vélo veille > 4h) : interdit Squat Harnais & RDL barre, remplace par Belt Squat & Hip Thrust (0 compression L4-L5).",
              "Inertie kBox : 0.075 kg·m² si Readiness OPTIMAL + GREEN ; plafonnée à 0.050 kg·m² en MODERATE ou ORANGE (k_ecc 1.3, max 3 séries).",
              "Repos 2m30 (150s) automatique sur kBox ≥ 0.050 kg·m² pour recharger ATP-PCr & SNC."
            ]
          },
          {
            icon: "📚",
            title: "Catalogue (60), Libre & Markdown",
            items: [
              "📚 Catalogue (60) : annuaire filtrable avec aperçus SVG animés et constructeur de séance intégré.",
              "Construire une Séance Libre : composez une séance sur-mesure même hors-ligne.",
              "Importer un Markdown : syntaxe rapide offline « ID_OU_NOM | Charge | SériesxReps » (ex. KBOX_SQUAT_BELT | 0.050 | 4x8) ou conversion via Gemini."
            ]
          },
          {
            icon: "⚙️",
            title: "Coffre-Fort, Intervals & Drive",
            items: [
              "Tiroir ⚙️ : configurez Intervals.icu, Gemini (avec bouton ↻ Modèles), et provisionnez les 3 Custom Fields (EccentricStrainIndex, PpgEffectiveTut, StrengthCompliancePct).",
              "Sync Google Drive : envoyez vos exercices personnalisés via DRIVE_WEBHOOK_URL (/exec) + secret partagé.",
              "Outbox hors-ligne : file d'attente automatique en mode garage, synchronisée dès le retour du réseau."
            ]
          }
        ],
        quickQuestions: [
          "Quand la Règle 1 ou la Règle 2 s'activent-elles ?",
          "Quelle différence entre k_ecc 1.0, 1.3 et 1.7 ?",
          "Comment importer une séance avec le parseur Markdown offline ?",
          "Comment configurer les 3 Custom Fields Intervals.icu ?"
        ]
      },
      quickActions: [
        "Quel palier kBox et k_ecc choisir ?",
        "Expliquer règles L4-L5 et <36h",
        "Calcul Load et Strain Excentrique",
        "Syntaxe import Markdown offline"
      ],
      systemPrompt:
        "Tu es l'assistant expert en préparation physique isoinertielle (kBox) et télémétrie de WebStrength. " +
        "Appuie-toi sur les fonctionnalités réelles de l'app : Étape 1 (Contexte HRV/PVT/Handgrip/Vélo veille/Dernier Excentrique, Readiness OPTIMAL/MODERATE/COMPROMISED, Raideur Lombaire Règle 2, Matériel, Gatekeeper GREEN/ORANGE/RED Règle 1), " +
        "Étape 2 (Chrono séance, Repos Auto 2m30/1m30, k_ecc 1.0/1.3/1.7, RIR, sRPE 1-10, barre live Load / Strain Ecc <80 / 80-180 / >180 / TUT / Compliance), " +
        "Étape 3 (Markdown [TELEMETRY_JSON]), Catalogue (60 exos avec SVG animés), Import Markdown (ID | Charge | SériesxReps), Coffre-Fort GLOBAL_ATHLETE_VAULT_V1, Custom Fields Intervals.icu, Sync Google Drive et Outbox.",
      getContext: getWebStrengthContext
    });
  }

  if (global.GeminiHelpWidget) {
    initWidget();
  } else {
    document.addEventListener("DOMContentLoaded", initWidget, { once: true });
  }
})(window);
