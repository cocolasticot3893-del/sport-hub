/* ==========================================================================
   GLYCOLAB 30 — FUELING, 48H ROLLING GLYCOGEN TANK, OSMOLALITY & EA ENGINE
   Includes WorldTour Modules 1 (48h Tank + J+1/J+2), 2 (Osmolality % & Sweat),
   and 6 (7-day Energy Availability EA kcal/kg & Leucine post-ride tracker).
   ========================================================================== */

window.GlycoFuel = (function () {
  const ZONE_CHO_FRACTION = {
    "Train Low": 0.42,
    "Z1": 0.42,
    "Z2": 0.56,
    "Tempo": 0.68,
    "SV2/PMA": 0.84
  };

  /* Compute exact on-bike fueling prescription based on duration, intensity/kJ, learned gut ceiling, and temp */
  function computeRidePlan({
    durationMin = 180,
    kjPerHr = 850,
    zone = "Z2",
    weightKg = 70,
    gutCeilingGH = 95,
    tempC = 18,
    choCostFactor = 1.0,
    thermalGiLimitC = 38.5
  }) {
    const hours = Math.max(0.25, durationMin / 60);
    const totalKj = Math.round(kjPerHr * hours);
    const choFraction = ZONE_CHO_FRACTION[zone] ?? 0.60;

    // 1 kJ mechanical ≈ 1 kcal total expenditure (GE ~23.9%)
    const choOxidationGH = Math.round(((kjPerHr * choFraction) / 4) * choCostFactor);
    const totalChoOxidized = Math.round(choOxidationGH * hours);

    // Target exogenous g/h depending on zone, duration & learned gut ceiling
    let targetGH = 0;
    if (zone === "Train Low") {
      targetGH = durationMin > 105 ? 25 : 0;
    } else if (durationMin <= 75) {
      targetGH = zone === "SV2/PMA" ? 45 : 30;
    } else if (durationMin <= 150) {
      targetGH = Math.min(gutCeilingGH, Math.max(60, Math.round(choOxidationGH * 0.62)));
    } else {
      // Long ride (> 2h30): protect hepatic glycogen (80-100g stock)
      targetGH = Math.min(gutCeilingGH, Math.max(75, Math.round(choOxidationGH * 0.72)));
    }

    // Heat adjustment: if ambient > 26°C, cap slightly & increase water to keep osmolality <= 9.5%
    let heatNote = null;
    if (tempC >= 26 && targetGH > 85) {
      targetGH = Math.min(targetGH, Math.max(80, gutCeilingGH - 10));
      heatNote = `Chaleur (${tempC}°C) : débit plafonné à ${targetGH} g/h + dilution renforcée (seuil thermique GI ~${thermalGiLimitC}°C).`;
    }

    // Water & Osmolality (% g/100mL)
    const baseWaterMlH = tempC >= 26 ? 950 : (tempC >= 20 ? 820 : 680);
    // Ensure osmolality stays <= 10.5% whenever possible
    const recommendedWaterMlH = Math.max(baseWaterMlH, Math.ceil((targetGH / 0.10) / 50) * 50);
    const osmolalityPct = recommendedWaterMlH > 0 ? +((targetGH / recommendedWaterMlH) * 100).toFixed(1) : 0;

    const totalExogenousG = Math.round(targetGH * hours);
    const netEndogenousDrawG = Math.max(0, totalChoOxidized - totalExogenousG);
    // Liver stores ~90 g; muscle covers ~75% of endogenous draw, liver ~25-35%
    const hepaticDrawG = Math.round(netEndogenousDrawG * 0.32);
    const hepaticRemainingPct = Math.max(0, Math.min(100, Math.round(((90 - hepaticDrawG) / 90) * 100)));

    const ratio = targetGH >= 70 ? "1:0,8 (Malto:Fructose)" : "1:0 (Glucose/Malto)";
    const microDoseMin = targetGH >= 85 ? 15 : 20;
    const dosePerTakeG = Math.round(targetGH / (60 / microDoseMin));
    const sodiumMgL = tempC >= 25 ? 1100 : 900;

    // Practical bottles & gels breakdown (750mL bottle at ~60-75g + 30g gels)
    const bottlesCount = Math.max(1, Math.round((recommendedWaterMlH * hours) / 750));
    const gPerBottle = Math.min(75, Math.round((totalExogenousG * 0.72) / bottlesCount));
    const remainingForGels = Math.max(0, totalExogenousG - gPerBottle * bottlesCount);
    const gels30g = Math.round(remainingForGels / 30);

    return {
      durationMin,
      hours: +hours.toFixed(2),
      totalKj,
      zone,
      choOxidationGH,
      totalChoOxidized,
      targetGH,
      totalExogenousG,
      netEndogenousDrawG,
      hepaticRemainingPct,
      recommendedWaterMlH,
      osmolalityPct,
      osmolalityStatus: osmolalityPct > 12 ? "danger" : (osmolalityPct > 10 ? "warn" : "ok"),
      ratio,
      microDoseMin,
      dosePerTakeG,
      sodiumMgL,
      bottlesCount,
      gPerBottle,
      gels30g,
      heatNote,
      last30MinRule: durationMin >= 150
        ? `Continuez à prendre ~${dosePerTakeG} g jusqu'à T-15 min de l'arrivée pour éviter le crash post-douche.`
        : "Sortie < 2h30 : dernier apport à T-20 min suffisant."
    };
  }

  /* Osmolality & Real Sweat Rate calculator */
  function computeOsmolalityAndSweat({ carbsGH, waterMlH, weightPreKg, weightPostKg, durationMin, totalFluidL }) {
    const osmolalityPct = waterMlH > 0 ? +((carbsGH / waterMlH) * 100).toFixed(1) : 0;
    let status = "ok";
    let verdict = "Solution isotonique (6–10 %) : vidange gastrique fluide.";
    if (osmolalityPct > 12) {
      status = "danger";
      verdict = "HYPER-CONCENTRÉ (> 12 %) : risque élevé de stase gastrique, crampes et appel d'eau intestinal. Augmentez l'eau pure !";
    } else if (osmolalityPct > 10) {
      status = "warn";
      verdict = "Concentration soutenue (10–12 %) : exige ratio 1:0,8 + gut-training validé.";
    } else if (osmolalityPct > 0 && osmolalityPct < 5) {
      verdict = "Solution hypotonique (< 5 %) : excellente réhydratation (idéal chaleur / Train Low).";
    }

    let sweatRateLH = null;
    let dehydPct = null;
    if (weightPreKg > 40 && weightPostKg > 40 && durationMin >= 30) {
      const fluidIn = totalFluidL != null ? totalFluidL : (waterMlH * (durationMin / 60)) / 1000;
      const lossKg = Math.max(0, weightPreKg - weightPostKg);
      sweatRateLH = +((lossKg + fluidIn) / (durationMin / 60)).toFixed(2);
      dehydPct = +((lossKg / weightPreKg) * 100).toFixed(2);
    }

    return { osmolalityPct, status, verdict, sweatRateLH, dehydPct };
  }

  /* 48h Rolling Glycogen Tank + Daily 3-Window Nutrition Budget (WorldTour FFTWR) */
  function computeDailyBudgetAndTank({
    dateKey,
    weightKg = 70,
    meals = [],
    rides = [],
    plannedEvents = [],
    choCostFactor = 1.0
  }) {
    const dayMs = new Date(dateKey + "T12:00:00").getTime();
    const prevKey = window.GlycoCGM.toDateKey(dayMs - 86400000);
    const next1Key = window.GlycoCGM.toDateKey(dayMs + 86400000);
    const next2Key = window.GlycoCGM.toDateKey(dayMs + 2 * 86400000);

    const todayRides = rides.filter((r) => r.date === dateKey);
    const prevRides = rides.filter((r) => r.date === prevKey);
    const todayMeals = meals.filter((m) => m.date === dateKey);
    const prevMeals = meals.filter((m) => m.date === prevKey);

    const next1Event = plannedEvents.find((e) => e.date === next1Key) || null;
    const next2Event = plannedEvents.find((e) => e.date === next2Key) || null;

    function rideChoBurn(rideList) {
      return rideList.reduce((acc, r) => {
        const frac = ZONE_CHO_FRACTION[r.zone] ?? 0.62;
        return acc + Math.round(((r.kj || 0) * frac / 4) * choCostFactor);
      }, 0);
    }

    const prevBurn = rideChoBurn(prevRides);
    const prevInRide = prevRides.reduce((a, r) => a + (r.totalCarbsG || 0), 0);
    const prevOffBike = prevMeals.reduce((a, m) => a + (m.carbs || 0), 0);
    const prevBaseNeed = Math.round(weightKg * 3.8);
    const prevNetBalance = (prevInRide + prevOffBike) - (prevBaseNeed + prevBurn);

    const todayKj = todayRides.reduce((a, r) => a + (r.kj || 0), 0);
    const todayBurn = rideChoBurn(todayRides);
    const todayInRide = todayRides.reduce((a, r) => a + (r.totalCarbsG || 0), 0);
    const todayOffBike = todayMeals.reduce((a, m) => a + (m.carbs || 0), 0);
    const todayTotalCarbs = todayInRide + todayOffBike;

    // Anticipation bonus from J+1 / J+2 planned events (FFTWR)
    let preloadBonusG = 0;
    let preloadReason = "Aucune grosse charge prévue demain (maintien standard).";
    if (next1Event && (next1Event.estimatedKj || 0) >= 2400) {
      preloadBonusG = Math.round(weightKg * 1.6);
      preloadReason = `Demain : ${next1Event.name} (~${next1Event.estimatedKj} kJ) → pré-chargement +${preloadBonusG} g dès aujourd'hui.`;
    } else if (next2Event && (next2Event.estimatedKj || 0) >= 3200) {
      preloadBonusG = Math.round(weightKg * 0.7);
      preloadReason = `J+2 : ${next2Event.name} → amorce de recharge (+${preloadBonusG} g).`;
    }

    const baseRestCarbsG = Math.round(weightKg * 4.0);
    const deficitCarryG = prevNetBalance < -40 ? Math.min(140, Math.round(Math.abs(prevNetBalance) * 0.5)) : 0;
    const netRideDebtG = Math.max(0, todayBurn - todayInRide);
    const targetOffBikeG = Math.round(baseRestCarbsG + netRideDebtG + deficitCarryG + preloadBonusG);
    const remainingOffBikeG = Math.max(0, targetOffBikeG - todayOffBike);

    // 3 Metabolic Windows off-bike
    const postRideWindowG = todayKj >= 1200 ? Math.round(weightKg * (todayKj >= 2800 ? 1.2 : 1.0)) : 0;
    const eveningTargetG = Math.round(Math.min(110, Math.max(55, (targetOffBikeG - postRideWindowG) * 0.34)));
    const dayMealsG = Math.max(60, targetOffBikeG - postRideWindowG - eveningTargetG);

    // 48h Rolling Glycogen Tank (%) — max capacity ~ 520 g (430g muscle + 90g liver for 70kg athlete)
    const maxTankG = Math.round(weightKg * 7.5);
    const startTankG = Math.max(maxTankG * 0.35, Math.min(maxTankG, maxTankG * 0.82 + prevNetBalance * 0.65));
    const currentTankG = Math.max(
      maxTankG * 0.15,
      Math.min(maxTankG, startTankG - todayBurn + todayInRide + todayOffBike - (weightKg * 1.9))
    );
    const tankPct = Math.round((currentTankG / maxTankG) * 100);

    // Protein & Leucine tracking (low-meat endurance athlete: target 1.8 g/kg/day)
    const todayProteinG = todayMeals.reduce((a, m) => a + (m.protein || 0), 0);
    const targetProteinG = Math.round(weightKg * 1.8);
    const postRideMeals = todayMeals.filter((m) => m.category === "Post-effort" || (m.tags || []).includes("Post-effort 0-2h"));
    const postRideLeucineOk = todayKj < 1000 ? true : postRideMeals.some((m) => m.leucineOk || (m.protein || 0) >= 30);

    // Caffeine total
    const todayCaffeineMg = todayMeals.reduce((a, m) => a + (m.caffeineMg || 0), 0);

    return {
      date: dateKey,
      todayKj,
      todayBurn,
      todayInRide,
      todayOffBike,
      todayTotalCarbs,
      targetOffBikeG,
      remainingOffBikeG,
      deficitCarryG,
      preloadBonusG,
      preloadReason,
      next1Event,
      next2Event,
      windows: {
        postRideG: postRideWindowG,
        dayMealsG,
        eveningG: eveningTargetG
      },
      tankPct,
      tankStatus: tankPct >= 75 ? "moss" : (tankPct >= 50 ? "amber" : "signal"),
      todayProteinG,
      targetProteinG,
      postRideLeucineOk,
      todayCaffeineMg
    };
  }

  /* 7-Day Energy Availability (EA kcal/kg FFM) — WorldTour Module 6 */
  function compute7DayEA({ endDateKey, weightKg = 70, bodyFatPct = 10, meals = [], rides = [] }) {
    const ffmKg = weightKg * (1 - bodyFatPct / 100);
    const endMs = new Date(endDateKey + "T12:00:00").getTime();
    let daysWithData = 0;
    let totalIntakeKcal = 0;
    let totalRideKcal = 0;

    for (let i = 0; i < 7; i++) {
      const dk = window.GlycoCGM.toDateKey(endMs - i * 86400000);
      const dm = meals.filter((m) => m.date === dk);
      const dr = rides.filter((r) => r.date === dk);
      if (dm.length === 0 && dr.length === 0) continue;
      daysWithData++;

      const offKcal = dm.reduce((a, m) => a + (m.carbs || 0) * 4 + (m.protein || 0) * 4 + (m.fat || 0) * 9, 0);
      const onBikeKcal = dr.reduce((a, r) => a + (r.totalCarbsG || 0) * 4, 0);
      const rideExpKcal = dr.reduce((a, r) => a + (r.kj || 0), 0); // 1 kJ ≈ 1 kcal

      totalIntakeKcal += offKcal + onBikeKcal;
      totalRideKcal += rideExpKcal;
    }

    if (daysWithData === 0) {
      return { ea: null, status: "neutral", daysWithData: 0, avgIntake: 0, avgRideKcal: 0 };
    }
    const avgIntake = Math.round(totalIntakeKcal / daysWithData);
    const avgRideKcal = Math.round(totalRideKcal / daysWithData);
    const ea = +((avgIntake - avgRideKcal) / ffmKg).toFixed(1);
    const status = ea >= 40 ? "moss" : (ea >= 30 ? "amber" : "signal");

    return { ea, status, daysWithData, avgIntake, avgRideKcal, ffmKg: +ffmKg.toFixed(1) };
  }

  return {
    computeRidePlan,
    computeOsmolalityAndSweat,
    computeDailyBudgetAndTank,
    compute7DayEA
  };
})();
