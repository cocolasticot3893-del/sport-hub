/* ==========================================================================
   GLYCOLAB 30 — CLOSED-LOOP EVOLUTIONARY ENGINE, GI CORRELATIONS & PASSPORT
   4 Learning Loops: (1) Personal Baselines, (2) Gut Ceiling & Stasis/Thermal,
   (3) Empirical Meal Classification, (4) Evolution Cards & J30 Season Passport.
   ========================================================================== */

window.GlycoEvo = (function () {
  function median(arr) {
    if (!arr.length) return null;
    const s = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function mean(arr) {
    if (!arr.length) return null;
    return arr.reduce((a, b) => a + b, 0) / arr.length;
  }

  /* Detect Gastric Stasis on a specific ride */
  function detectRideStasis(ride, dayCGM) {
    if (!ride || !dayCGM || !dayCGM.points.length) return null;
    const startTs = new Date(`${ride.date}T${ride.startTime || "09:00"}:00`).getTime();
    const endTs = startTs + (ride.durationMin || 120) * 60000;
    const pts = dayCGM.points.filter((p) => p.ts >= startTs && p.ts <= endTs);
    if (pts.length < 4) return null;

    const firstHalf = pts.slice(0, Math.floor(pts.length / 2));
    const secondHalf = pts.slice(Math.floor(pts.length / 2));
    const avg1 = mean(firstHalf.map((p) => p.g));
    const avg2 = mean(secondHalf.map((p) => p.g));
    const minEnd = Math.min(...secondHalf.map((p) => p.g));
    const slopeLastHr = (pts[pts.length - 1].g - pts[Math.floor(pts.length * 0.65)].g);

    const highIntake = (ride.carbsGH || 0) >= 80;
    const highOsm = (ride.osmolalityPct || 0) >= 11.5;
    const hotCore = (ride.maxCoreTemp || 0) >= 38.5;
    const dropLate = minEnd < 85 || (avg1 - avg2 >= 18 && slopeLastHr <= -12);

    const isStasis = highIntake && dropLate && ((ride.giScore || 0) >= 2 || highOsm || hotCore);
    const isUnderfueled = !highIntake && dropLate && (ride.durationMin || 0) >= 150;

    return {
      isStasis,
      isUnderfueled,
      minEnd: Math.round(minEnd),
      avg1: Math.round(avg1),
      avg2: Math.round(avg2),
      slopeLastHr: Math.round(slopeLastHr),
      reason: isStasis
        ? `Stase gastrique probable : ${ride.carbsGH} g/h ingérés (osmolalité ${ride.osmolalityPct || "?"}%${hotCore ? `, T_core ${ride.maxCoreTemp}°C` : ""}) mais glycémie en chute (${Math.round(minEnd)} mg/dL). Ne pas empiler de gels : diluer sous 9,5 % + eau pure.`
        : isUnderfueled
          ? `Sous-alimentation nette : ${ride.carbsGH} g/h insuffisants sur ${Math.round(ride.durationMin / 60 * 10) / 10}h → chute à ${Math.round(minEnd)} mg/dL. Passer à +15–20 g/h (ratio 1:0,8).`
          : null
    };
  }

  /* Detect Flockhart Paradox (Mitochondrial overreaching in Week 3) */
  function detectFlockhart(state) {
    const dailySummaries = getAllDailySummaries(state);
    if (dailySummaries.length < 5) return { alert: false, score: 0, signals: [] };

    const recent = dailySummaries.slice(-4);
    const baseDays = dailySummaries.filter((d) => !d.isWarmup).slice(0, 6);
    const baseGNB = median(baseDays.map((d) => d.gnb).filter((v) => v !== null)) || 82;

    const signals = [];
    const lowNights = recent.filter((d) => d.gnb !== null && d.gnb < Math.min(73, baseGNB - 8)).length;
    if (lowNights >= 2) {
      signals.push(`${lowNights} nuits basses récentes (GNB < ${Math.min(73, Math.round(baseGNB - 8))} mg/dL) — déplétion hépatique.`);
    }

    const highCV = recent.filter((d) => d.cv > 21).length;
    if (highCV >= 2) {
      signals.push(`Variabilité élevée (CV% > 21 %) sur ${highCV} des 4 derniers jours.`);
    }

    // Check recent non-post-ride meals for prolonged spikes (insulin resistance)
    const recentDates = new Set(recent.map((d) => d.date));
    const scoredMeals = state.meals
      .filter((m) => recentDates.has(m.date) && m.category !== "Post-effort")
      .map((m) => window.GlycoCGM.scoreMealWithCGM(m, state.cgmPoints))
      .filter(Boolean);
    const resistantMeals = scoredMeals.filter((s) => s.deltaMax >= 44 && s.tRecoveryNum >= 105).length;
    if (resistantMeals >= 2) {
      signals.push(`${resistantMeals} repas récents avec pic > +44 mg/dL et retour lent (résistance insulinique transitoire).`);
    }

    return {
      alert: signals.length >= 2,
      score: signals.length,
      signals
    };
  }

  function getAllDailySummaries(state) {
    const dates = new Set();
    state.cgmPoints.forEach((p) => dates.add(window.GlycoCGM.toDateKey(p.ts)));
    const sorted = [...dates].sort();
    const startMs = new Date(state.profile.startDate + "T00:00:00").getTime();

    return sorted.map((dk) => {
      const a = window.GlycoCGM.analyzeDay(state.cgmPoints, dk, state.settings.filterCompression);
      const dayNum = Math.floor((new Date(dk + "T12:00:00").getTime() - startMs) / 86400000) + 1;
      const phase = window.GlycoCGM.getPhaseInfo(Math.max(1, Math.min(30, dayNum)));
      return a ? { ...a, dayNum, isWarmup: phase.isWarmup, sensor: phase.sensor } : null;
    }).filter(Boolean);
  }

  /* GI <-> Form Correlation Matrix (Digestion J -> HRV, Handgrip, GNB, Ride GI J+1) */
  function computeGICorrelations(state) {
    const mealsByDate = {};
    state.meals.forEach((m) => {
      if (!mealsByDate[m.date]) mealsByDate[m.date] = [];
      mealsByDate[m.date].push(m);
    });
    const ridesByDate = {};
    state.rides.forEach((r) => {
      if (!ridesByDate[r.date]) ridesByDate[r.date] = [];
      ridesByDate[r.date].push(r);
    });

    const cleanFormDays = [];
    const giAlertFormDays = [];
    const highFodmapNextRideGI = [];
    const lowFodmapNextRideGI = [];
    const triggerFoods = {};

    const allDates = [...new Set([
      ...Object.keys(mealsByDate),
      ...Object.keys(ridesByDate),
      ...Object.keys(state.wellness || {})
    ])].sort();

    allDates.forEach((dk) => {
      const dm = mealsByDate[dk] || [];
      const dr = ridesByDate[dk] || [];
      const maxMealGI = dm.reduce((a, m) => Math.max(a, m.giScore || 0), 0);
      const maxRideGI = dr.reduce((a, r) => Math.max(a, r.giScore || 0), 0);
      const maxGI = Math.max(maxMealGI, maxRideGI);

      // Track trigger foods
      dm.forEach((m) => {
        const key = m.name.split("—")[0].trim();
        if (!triggerFoods[key]) {
          triggerFoods[key] = { name: key, count: 0, giSum: 0, giAlerts: 0, deltas: [], crashes: 0, fodmap: m.fodmap || "Moy" };
        }
        triggerFoods[key].count++;
        triggerFoods[key].giSum += (m.giScore || 0);
        if ((m.giScore || 0) >= 2) triggerFoods[key].giAlerts++;
        const sc = window.GlycoCGM.scoreMealWithCGM(m, state.cgmPoints);
        if (sc) {
          triggerFoods[key].deltas.push(sc.deltaMax);
          if (sc.hasCrash) triggerFoods[key].crashes++;
        }
      });

      // Next-day wellness impact (J digestion -> J+1 HRV & Handgrip)
      const nextKey = window.GlycoCGM.toDateKey(new Date(dk + "T12:00:00").getTime() + 86400000);
      const wNext = (state.wellness || {})[nextKey];
      const wToday = (state.wellness || {})[dk];
      const wTarget = wNext || wToday;

      if (wTarget && (wTarget.hrv || wTarget.handgripG)) {
        const sample = {
          date: dk,
          hrv: wTarget.hrv || null,
          handgrip: wTarget.handgripG && wTarget.handgripD ? (wTarget.handgripG + wTarget.handgripD) / 2 : null,
          rhr: wTarget.rhr || null
        };
        if (maxGI >= 2) giAlertFormDays.push(sample);
        else cleanFormDays.push(sample);
      }

      // J-1 Dinner / Meal Fibres/FODMAPs -> J Ride GI score
      const prevKey = window.GlycoCGM.toDateKey(new Date(dk + "T12:00:00").getTime() - 86400000);
      const prevMeals = mealsByDate[prevKey] || [];
      if (dr.length > 0 && prevMeals.length > 0) {
        const hadHighFodmapPrev = prevMeals.some((m) => m.fodmap === "Haute");
        const rideGI = maxRideGI;
        if (hadHighFodmapPrev) highFodmapNextRideGI.push(rideGI);
        else lowFodmapNextRideGI.push(rideGI);
      }
    });

    const hrvClean = mean(cleanFormDays.map((d) => d.hrv).filter(Boolean));
    const hrvGI = mean(giAlertFormDays.map((d) => d.hrv).filter(Boolean));
    const hgClean = mean(cleanFormDays.map((d) => d.handgrip).filter(Boolean));
    const hgGI = mean(giAlertFormDays.map((d) => d.handgrip).filter(Boolean));
    const rhrClean = mean(cleanFormDays.map((d) => d.rhr).filter(Boolean));
    const rhrGI = mean(giAlertFormDays.map((d) => d.rhr).filter(Boolean));

    // Empirical meal classification (Loop 3)
    const mealClassifications = Object.values(triggerFoods).map((t) => {
      const avgGI = t.giSum / t.count;
      const avgDelta = t.deltas.length ? Math.round(mean(t.deltas)) : null;
      let status = "Validé";
      let badge = "moss";
      if (avgGI >= 1.8 || t.crashes >= 1 || (avgDelta !== null && avgDelta >= 45)) {
        status = "Déclencheur";
        badge = "signal";
      } else if (avgGI >= 0.8 || (avgDelta !== null && avgDelta >= 35)) {
        status = "Conditionnel";
        badge = "amber";
      }
      return {
        ...t,
        avgGI: +avgGI.toFixed(1),
        avgDelta,
        status,
        badge
      };
    }).sort((a, b) => b.avgGI - a.avgGI || (b.avgDelta || 0) - (a.avgDelta || 0));

    return {
      nClean: cleanFormDays.length,
      nGI: giAlertFormDays.length,
      hrvClean: hrvClean ? Math.round(hrvClean) : null,
      hrvGI: hrvGI ? Math.round(hrvGI) : null,
      hrvDeltaPct: (hrvClean && hrvGI) ? Math.round(((hrvGI - hrvClean) / hrvClean) * 100) : null,
      hgClean: hgClean ? +hgClean.toFixed(1) : null,
      hgGI: hgGI ? +hgGI.toFixed(1) : null,
      hgDeltaPct: (hgClean && hgGI) ? +(((hgGI - hgClean) / hgClean) * 100).toFixed(1) : null,
      rhrClean: rhrClean ? Math.round(rhrClean) : null,
      rhrGI: rhrGI ? Math.round(rhrGI) : null,
      fodmapHighAvgRideGI: highFodmapNextRideGI.length ? +(mean(highFodmapNextRideGI)).toFixed(1) : null,
      fodmapLowAvgRideGI: lowFodmapNextRideGI.length ? +(mean(lowFodmapNextRideGI)).toFixed(1) : null,
      mealClassifications
    };
  }

  /* Run the 4 Closed-Loop Evolutionary Rules & generate actionable Evolution Proposals */
  function evaluateEvolution(state) {
    const summaries = getAllDailySummaries(state).filter((d) => !d.isWarmup);
    const corr = computeGICorrelations(state);
    const flockhart = detectFlockhart(state);
    const proposals = [];
    const dismissed = new Set(state.evo.dismissedIds || []);
    const accepted = new Set((state.evo.rules || []).map((r) => r.id));

    // Loop 1: Personal GNB Baseline Calibration
    const gnbs = summaries.map((d) => d.gnb).filter((v) => v !== null);
    const learnedGNB = gnbs.length >= 3 ? Math.round(median(gnbs)) : state.evo.params.personalGNB;
    if (gnbs.length >= 3 && Math.abs(learnedGNB - state.evo.params.personalGNB) >= 3) {
      const id = `evo_gnb_${learnedGNB}`;
      if (!dismissed.has(id) && !accepted.has(id)) {
        proposals.push({
          id,
          loop: "Boucle 1 — Baseline",
          tone: "cobalt",
          title: `Recalibrer votre GNB personnelle à ${learnedGNB} mg/dL`,
          evidence: `Médiane mesurée sur ${gnbs.length} nuits propres (hors J1/J15 et compressions) vs valeur actuelle ${state.evo.params.personalGNB} mg/dL.`,
          patch: { personalGNB: learnedGNB },
          ruleText: `GNB personnelle ancrée à ${learnedGNB} mg/dL (alerte dérive < ${learnedGNB - 10} ou > ${learnedGNB + 10} mg/dL).`
        });
      }
    }

    // Loop 2A: Gut Ceiling Progression (+10 g/h after >=2 clean rides near ceiling)
    const curCeiling = state.evo.params.gutCeilingGH;
    const cleanHighRides = state.rides.filter(
      (r) => (r.durationMin || 0) >= 150 && (r.carbsGH || 0) >= curCeiling - 10 && (r.giScore || 0) <= 1 && !r.bonk
    );
    if (cleanHighRides.length >= 2 && curCeiling < 115) {
      const nextCeiling = Math.min(120, curCeiling + 10);
      const id = `evo_gut_up_${nextCeiling}`;
      if (!dismissed.has(id) && !accepted.has(id)) {
        proposals.push({
          id,
          loop: "Boucle 2 — Gut-Training",
          tone: "moss",
          title: `Monter votre plafond digestif vélo de ${curCeiling} → ${nextCeiling} g/h`,
          evidence: `${cleanHighRides.length} sorties longues validées à ~${curCeiling} g/h avec Score GI ≤ 1 et zéro fringale.`,
          patch: { gutCeilingGH: nextCeiling },
          ruleText: `Plafond digestif validé à ${nextCeiling} g/h (ratio 1:0,8, micro-dosing 15 min, concentration ≤ 10 %).`
        });
      }
    }

    // Loop 2B: Gastric Stasis / Osmolality / Thermal Guardrail
    const stasisRides = state.rides.filter((r) => {
      const d = summaries.find((s) => s.date === r.date);
      const st = detectRideStasis(r, d);
      return st && st.isStasis;
    });
    if (stasisRides.length >= 1) {
      const hotStasis = stasisRides.find((r) => (r.maxCoreTemp || 0) >= 38.4);
      const id = hotStasis ? `evo_stasis_thermal` : `evo_stasis_osm`;
      if (!dismissed.has(id) && !accepted.has(id)) {
        const safeCap = Math.max(75, Math.min(curCeiling, 90));
        proposals.push({
          id,
          loop: "Boucle 2 — Protection GI",
          tone: "signal",
          title: hotStasis
            ? `Verrouiller un seuil thermique GI à ${(hotStasis.maxCoreTemp - 0.2).toFixed(1)} °C`
            : `Plafonner l'osmolalité des bidons à 9,5 % max`,
          evidence: `${stasisRides.length} épisode(s) de stase gastrique détecté(s) (${stasisRides[0].carbsGH} g/h à ${stasisRides[0].osmolalityPct}%${hotStasis ? `, T_core ${hotStasis.maxCoreTemp}°C` : ""}).`,
          patch: {
            gutCeilingGH: safeCap,
            thermalGiLimitC: hotStasis ? +(hotStasis.maxCoreTemp - 0.2).toFixed(1) : state.evo.params.thermalGiLimitC
          },
          ruleText: hotStasis
            ? `Si T_core ≥ ${(hotStasis.maxCoreTemp - 0.2).toFixed(1)} °C : limiter à ${safeCap} g/h et dilution ≤ 9,5 % pour prévenir la stase.`
            : `Garder les bidons ≤ 9,5 % (g/100 mL) pour éviter toute stase gastrique.`
        });
      }
    }

    // Loop 2C: Under-fueling / Bonk cost factor upgrade
    const bonkRides = state.rides.filter((r) => r.bonk && (r.carbsGH || 0) < 75 && (r.durationMin || 0) >= 150);
    if (bonkRides.length >= 1 && state.evo.params.choCostFactor < 1.08) {
      const id = "evo_cho_cost_108";
      if (!dismissed.has(id) && !accepted.has(id)) {
        proposals.push({
          id,
          loop: "Boucle 2 — Anti-Fringale",
          tone: "amber",
          title: `Relever votre coût glucidique personnel (+8 %) sur sorties > 2h30`,
          evidence: `Fringale observée sur "${bonkRides[0].name}" à ${bonkRides[0].carbsGH} g/h. Le calculateur majorera vos prescriptions longues.`,
          patch: { choCostFactor: 1.08 },
          ruleText: `Coût glucidique personnel calibré à ×1,08 sur sorties > 2h30 (plancher minimal 85–90 g/h).`
        });
      }
    }

    // Loop 3: FODMAP J-1 -> Ride GI rule
    if (corr.fodmapHighAvgRideGI !== null && corr.fodmapLowAvgRideGI !== null && corr.fodmapHighAvgRideGI - corr.fodmapLowAvgRideGI >= 1.0) {
      const id = "evo_fodmap_24h";
      if (!dismissed.has(id) && !accepted.has(id)) {
        proposals.push({
          id,
          loop: "Boucle 3 — Freins Gastriques",
          tone: "signal",
          title: `Activer la règle « Fibres/FODMAPs Basse » 24h avant sortie clé`,
          evidence: `Score GI vélo moyen de ${corr.fodmapHighAvgRideGI}/5 après repas riche en FODMAPs la veille vs ${corr.fodmapLowAvgRideGI}/5 après repas pauvre en fibres.`,
          patch: { lowFodmapPreRide: true },
          ruleText: `24h avant sortie > 3h ou bloc intense : privilégier riz blanc, pommes de terre, pain au levain, œufs/tofu (écarter légumineuses).`
        });
      }
    }

    // Loop 3B: Trigger meal detection
    const triggers = corr.mealClassifications.filter((m) => m.status === "Déclencheur");
    if (triggers.length >= 1) {
      const top = triggers[0];
      const id = `evo_trigger_${top.name.slice(0, 16).replace(/\W+/g, '_')}`;
      if (!dismissed.has(id) && !accepted.has(id)) {
        proposals.push({
          id,
          loop: "Boucle 3 — Phénotypage Repas",
          tone: "amber",
          title: `Repas déclencheur identifié : "${top.name}"`,
          evidence: `GI moyen ${top.avgGI}/5${top.avgDelta ? ` • Pic moyen +${top.avgDelta} mg/dL` : ""}${top.crashes ? ` • ${top.crashes} crash(s) réactionnel(s)` : ""}.`,
          patch: {},
          ruleText: `Éviter ou séquencer "${top.name}" (GI moy ${top.avgGI}/5${top.avgDelta ? `, ΔG +${top.avgDelta} mg/dL` : ""}).`
        });
      }
    }

    return { proposals, corr, flockhart, summaries };
  }

  /* Export Season Passport (J30 Metabolic & Digestive Guide in Markdown) */
  function generatePassportMarkdown(state) {
    const evo = evaluateEvolution(state);
    const p = state.evo.params;
    const today = window.GlycoCGM.toDateKey(Date.now());
    const validatedMeals = evo.corr.mealClassifications.filter((m) => m.status === "Validé");
    const triggerMeals = evo.corr.mealClassifications.filter((m) => m.status === "Déclencheur");

    const lines = [
      `# PASSEPORT MÉTABOLIQUE & DIGESTIF — GLYCOLAB 30`,
      `> Généré le ${today} | Athlète : ${state.profile.weightKg} kg | Début protocole : ${state.profile.startDate}`,
      ``,
      `## 1. Constantes Physiologiques Calibrées`,
      `- **Glycémie Nocturne Basale (GNB 02h–05h) :** ${p.personalGNB} mg/dL (corridor normal ${p.personalGNB - 10}–${p.personalGNB + 10} mg/dL)`,
      `- **Plafond Digestif Vélo validé (G_gut) :** ${p.gutCeilingGH} g/h (ratio Glucose:Fructose 1:0,8, micro-dosing 15 min)`,
      `- **Seuil Thermique Digestif (T_core) :** ${p.thermalGiLimitC} °C (diluer ≤ 9,5 % au-delà)`,
      `- **Facteur Coût Glucidique Personnel :** ×${p.choCostFactor.toFixed(2)}`,
      `- **Verrou Fibres/FODMAPs 24h pré-sortie :** ${p.lowFodmapPreRide ? "ACTIF (strict)" : "Standard"}`,
      ``,
      `## 2. Impact Mesuré de la Digestion sur la Forme (J → J+1)`,
      `- **HRV rMSSD :** ${evo.corr.hrvClean ?? "—"} ms (GI sain) vs ${evo.corr.hrvGI ?? "—"} ms (épisode GI ≥ 2) → delta ${evo.corr.hrvDeltaPct !== null ? evo.corr.hrvDeltaPct + "%" : "—"}`,
      `- **Handgrip moyen :** ${evo.corr.hgClean ?? "—"} kg (GI sain) vs ${evo.corr.hgGI ?? "—"} kg (épisode GI ≥ 2) → delta ${evo.corr.hgDeltaPct !== null ? evo.corr.hgDeltaPct + "%" : "—"}`,
      `- **FODMAPs J-1 → GI Vélo :** ${evo.corr.fodmapHighAvgRideGI ?? "—"}/5 (veille riche) vs ${evo.corr.fodmapLowAvgRideGI ?? "—"}/5 (veille pauvre en fibres)`,
      ``,
      `## 3. Bibliothèque Empirique des Repas (Sans Viande)`,
      `### Repas Validés (Stables + Digestes)`,
      ...(validatedMeals.length ? validatedMeals.map((m) => `- **${m.name}** — GI ${m.avgGI}/5${m.avgDelta ? `, ΔG +${m.avgDelta} mg/dL` : ""} (${m.count}×)`) : ["- Aucun repas classé encore."]),
      ``,
      `### Repas Déclencheurs (À éviter ou séquencer)`,
      ...(triggerMeals.length ? triggerMeals.map((m) => `- **${m.name}** — GI ${m.avgGI}/5${m.avgDelta ? `, ΔG +${m.avgDelta} mg/dL` : ""}${m.crashes ? `, crash` : ""}`) : ["- Aucun déclencheur détecté."]),
      ``,
      `## 4. Règles Apprises & Validées pendant les 30 Jours`,
      ...((state.evo.rules || []).length ? state.evo.rules.map((r, i) => `${i + 1}. **[${r.loop}]** ${r.text}`) : ["- Aucune règle validée encore."]),
      ``,
      `---`,
      `*Utilisable toute la saison sans capteur CGM : gardez votre calculateur de bidons/osmolalité, vos repas validés et vos règles J-1 FODMAPs.*`
    ];
    return lines.join("\n");
  }

  return {
    detectRideStasis,
    detectFlockhart,
    getAllDailySummaries,
    computeGICorrelations,
    evaluateEvolution,
    generatePassportMarkdown
  };
})();
