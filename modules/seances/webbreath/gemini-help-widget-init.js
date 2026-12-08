/**
 * Initialisation du widget d'aide et de chat Gemini pour WebBreath.
 * Chargé en script externe (defer) pour respecter la CSP strict-src 'self'.
 */
(function (global) {
  "use strict";

  function readText(selector) {
    var el = document.querySelector(selector);
    return el ? String(el.textContent || "").trim() : "";
  }

  function readValue(selector) {
    var el = document.querySelector(selector);
    return el && el.value != null ? String(el.value).trim() : "";
  }

  function getWebBreathContext() {
    var activeTab = readText(".step-tab.is-active");
    var equipEls = document.querySelectorAll('[data-equip-toggle][aria-pressed="true"]');
    var equip = [];
    for (var i = 0; i < equipEls.length; i++) {
      equip.push(String(equipEls[i].textContent || "").trim());
    }

    var lines = [
      "Onglet actif : " + (activeTab || "1. Readiness & Gatekeeper"),
      "Réseau : " + (readText("#network-badge") || "—") + " | Outbox : " + (readText("#outbox-count") || "0"),
      "Intervals : " + (readText("#intervals-status-pill") || "—") + " | Gemini : " + (readText("#gemini-status-pill") || "—"),
      "Readiness/HRV : " + (readText("#kpi-readiness-val") || "—") + " | TSB/Vélo 7j : " + (readText("#kpi-tsb-val") || "—"),
      "S-Index/MEP Réf : " + (readText("#kpi-sindex-val") || "—") + " | BOLT Réf : " + (readText("#kpi-bolt-val") || "—"),
      "Matériel actif : " + (equip.length ? equip.join(", ") : "aucun"),
      "Séance active : " + (readText("#session-theme-title") || "—") + " (" + (readText("#generation-source-badge") || "—") + ", règles : " + (readText("#session-rules-badge") || "—") + ")",
      "K5 CSV : " + (readText("#k5-summary-status") || "Aucun"),
      "Fusion TymeWear/K5 : VE=" + (readText("#fusion-ve-val") || "—") + ", Pression pic=" + (readText("#fusion-pressure-val") || "—") + ", Coût=" + (readText("#fusion-cost-val") || "—"),
      "Ressenti : Borg=" + (readValue("#input-borg-rpe") || "—") + "/10, SpO2 min=" + (readValue("#input-spo2-min") || "—") + "%, BOLT=" + (readValue("#input-bolt-sec") || "—") + "s",
      "Bilan : Travail=" + (readText("#final-work-val") || "—") + ", Strain=" + (readText("#final-strain-val") || "—") + " (" + (readText("#final-strain-zone") || "—") + "), Compliance=" + (readText("#final-compliance-val") || "—")
    ];
    return lines.join("\n");
  }

  function initWidget() {
    if (!global.GeminiHelpWidget || typeof global.GeminiHelpWidget.init !== "function") {
      return;
    }

    global.GeminiHelpWidget.init({
      appName: "WebBreath",
      appSubtitle: "RMT & Télémétrie Respiratoire",
      mode: "client",
      manual: {
        summary:
          "PWA d'entraînement respiratoire neuro-symbolique (POWERbreathe K5, Plus, Smart Adapter, EX1, Isocapnic BWB, Airofit, TymeWear, Oxymètre SpO₂) avec garde-fou anti-métaboréflexe et télémétrie Intervals.icu offline-first.",
        sections: [
          {
            icon: "🚀",
            title: "Démarrage rapide (3 étapes)",
            items: [
              "1. Ouvrez Coffre-Fort pour renseigner Intervals.icu, Gemini (optionnel), S-Index, MEP, BOLT et vos 9 équipements.",
              "2. Étape 1 : choisissez un mode Gatekeeper 1-Tap selon la séance vélo de demain, ou lancez Constructeur Libre / Importer Markdown / CSV K5.",
              "3. Étape 2 : suivez le Pacer circulaire (avec audio), mesurez le BOLT, importez K5 / Smart Adapter / TymeWear et saisissez Borg, SpO₂ et BOLT.",
              "4. Étape 3 : vérifiez Travail (J), Strain et alertes, puis publiez sur Intervals.icu ou mettez en Outbox."
            ]
          },
          {
            icon: "🛡️",
            title: "Gatekeeper & Sécurité",
            items: [
              "Repos ou Z1/Z2 demain : Force IMT 30RM, Expiratoire EX1 ou Hyperpnée Isocapnique.",
              "Tempo / SV1 demain : Puissance balistique IMT (45-55 % S-Index), mobilité costale & tolérance CO₂.",
              "Seuil / VO₂max demain : bloque la force lourde (anti-métaboréflexe), résonance vagale 0,1 Hz & nasal doux.",
              "Pré-Course / IMW 2×30 : protocole Volianitis 2001 à 40 % S-Index. Plancher strict SpO₂ ≥ 88 % en apnée."
            ]
          },
          {
            icon: "📊",
            title: "Pacer, K5 & Fusion TymeWear",
            items: [
              "Pacer SVG animé + audio pour rythmer inspiration, apnée et expiration.",
              "Dropzone CSV POWERbreathe K5 (50 Hz) avec tableau cycle par cycle (Volume, Pression pic, Débit, Travail J, Puissance W).",
              "Import CSV/JSON Smart Adapter et CSV/Intervals.icu TymeWear pour calculer VE, Rf, Vt, ratio Rf/Vt et coût (J/L).",
              "Catalogue (28) filtrable avec guides techniques SVG animés."
            ]
          },
          {
            icon: "☁️",
            title: "Coffre-Fort, Outbox & Drive",
            items: [
              "Stockage unifié GLOBAL_ATHLETE_VAULT_V1 partagé entre WebBreath, WebStrength et PhysioPulse.",
              "Outbox hors-ligne : file d'attente synchronisable d'un clic dès le retour du réseau.",
              "Bouton Champs Intervals.icu pour provisionner les champs personnalisés, Sync Drive via Webhook Apps Script et Export/Import JSON."
            ]
          }
        ],
        quickQuestions: [
          "Quel mode Gatekeeper choisir avant une sortie Seuil ?",
          "Comment fusionner un CSV K5 avec TymeWear ?",
          "Que signifie le plancher SpO₂ ≥ 88 % et le score BOLT ?",
          "Comment fonctionne la file Outbox hors-ligne ?"
        ]
      },
      quickActions: [
        "Quel mode Gatekeeper choisir ?",
        "Interpréter mes cycles K5 / TymeWear",
        "Régler S-Index, MEP et BOLT",
        "Vérifier sécurité SpO₂ / métaboréflexe"
      ],
      systemPrompt:
        "Tu es l'assistant expert en entraînement des muscles respiratoires (RMT) et télémétrie de WebBreath. " +
        "Appuie-toi sur les 3 étapes réelles de l'application (Readiness & Gatekeeper 1-Tap, Pacer & Télémétrie K5/Smart Adapter/TymeWear, Bilan & Intervals.icu), " +
        "le Catalogue (28 exercices avec guides SVG), le Coffre-Fort GLOBAL_ATHLETE_VAULT_V1, l'Outbox hors-ligne et les règles de sécurité (plancher SpO2 >= 88%, blocage force lourde avant Seuil/VO2max pour éviter le métaboréflexe).",
      getContext: getWebBreathContext
    });
  }

  if (global.GeminiHelpWidget) {
    initWidget();
  } else {
    document.addEventListener("DOMContentLoaded", initWidget, { once: true });
  }
})(window);
