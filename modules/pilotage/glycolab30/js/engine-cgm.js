/* ==========================================================================
   GLYCOLAB 30 — BIOPHYSICAL CGM ENGINE (FREESTYLE LIBRE 2)
   Parsers (LibreView 15m / Juggluco 1m / xDrip+ 1m), Warmup Mask (J1/J15),
   Compression Low Filter, Lag Time (+12m) Projection, Night vs Dawn Split,
   Post-Prandial Scoring, and Realistic 14-Day Demo Dataset Generator.
   ========================================================================== */

window.GlycoCGM = (function () {
  function toDateKey(ts) {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function parseTimestampFlexible(str) {
    if (!str) return null;
    const s = String(str).trim().replace(/^"|"$/g, '');
    // Epoch seconds or ms
    if (/^\d{10}$/.test(s)) return Number(s) * 1000;
    if (/^\d{13}$/.test(s)) return Number(s);

    // ISO-like YYYY-MM-DD HH:MM(:SS)
    let m = s.match(/^(\d{4})[-/](\d{2})[-/](\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (m) {
      return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
    }
    // European DD-MM-YYYY HH:MM or DD/MM/YYYY HH:MM (LibreView FR)
    m = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})[T\s](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (m) {
      return new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0)).getTime();
    }
    const parsed = Date.parse(s);
    return Number.isNaN(parsed) ? null : parsed;
  }

  function normalizeUnit(val) {
    const n = Number(String(val).replace(',', '.'));
    if (Number.isNaN(n) || n <= 0) return null;
    // If mmol/L (< 28), convert to mg/dL
    return n < 28 ? Math.round(n * 18.0182) : Math.round(n);
  }

  /* Auto-detecting parser: LibreView CSV, Juggluco TSV/CSV, xDrip+ CSV/JSON */
  function parseCGMFile(text, filename = "") {
    const trimmed = text.trim();
    const points = [];
    let format = "inconnu";

    // 1. JSON (xDrip+ / Nightscout export)
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        const raw = JSON.parse(trimmed);
        const arr = Array.isArray(raw) ? raw : (raw.entries || raw.sgvs || raw.data || []);
        for (const item of arr) {
          const ts = item.date || item.timestamp || parseTimestampFlexible(item.dateString || item.time);
          const g = normalizeUnit(item.sgv ?? item.glucose ?? item.value ?? item.mgdl);
          if (ts && g && g >= 35 && g <= 400) {
            points.push({ ts, g, source: "xdrip-json" });
          }
        }
        format = "xDrip+ / Nightscout JSON (1 min)";
      } catch (e) {
        throw new Error("Fichier JSON CGM invalide : " + e.message);
      }
    } else {
      const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
      if (lines.length < 2) throw new Error("Fichier CGM vide ou trop court.");

      // Detect delimiter
      const sample = lines.slice(0, 5).join("\n");
      const delim = sample.includes("\t") ? "\t" : (sample.split(";").length > sample.split(",").length ? ";" : ",");

      // Find header row (LibreView has 1 or 2 metadata lines before header)
      let headerIdx = 0;
      for (let i = 0; i < Math.min(6, lines.length); i++) {
        const low = lines[i].toLowerCase();
        if (
          low.includes("horodatage") || low.includes("timestamp") ||
          low.includes("historique") || low.includes("historic glucose") ||
          low.includes("unixtime") || low.includes("mg/dl") || low.includes("mmol")
        ) {
          headerIdx = i;
          break;
        }
      }

      const headers = lines[headerIdx].split(delim).map((h) => h.trim().replace(/^"|"$/g, '').toLowerCase());
      const isLibreView = headers.some((h) => h.includes("historique") || h.includes("historic glucose") || h.includes("type d'enregistrement"));
      const isJuggluco = headers.some((h) => h.includes("unixtime") || h.includes("min") || h.includes("sensorid")) || filename.toLowerCase().includes("juggluco");

      let tsIdx = headers.findIndex((h) => h.includes("unixtime") || h.includes("horodatage") || h.includes("timestamp") || h.includes("date") || h.includes("time"));
      let gHistIdx = headers.findIndex((h) => h.includes("historique") || h.includes("historic glucose") || h.includes("mg/dl") || h.includes("mmol") || h.includes("glucose") || h.includes("value") || h.includes("sgv"));
      let gScanIdx = headers.findIndex((h) => h.includes("scan"));

      if (tsIdx === -1) tsIdx = 0;
      if (gHistIdx === -1) gHistIdx = Math.min(headers.length - 1, 2);

      format = isLibreView
        ? "LibreView CSV officiel (15 min)"
        : isJuggluco
          ? "Juggluco Stream TSV/CSV (1 min)"
          : "CSV CGM Générique";

      for (let i = headerIdx + 1; i < lines.length; i++) {
        const cols = lines[i].split(delim).map((c) => c.trim().replace(/^"|"$/g, ''));
        if (cols.length <= Math.max(tsIdx, gHistIdx)) continue;
        const ts = parseTimestampFlexible(cols[tsIdx]);
        if (!ts) continue;
        let g = normalizeUnit(cols[gHistIdx]);
        if (!g && gScanIdx >= 0 && cols[gScanIdx]) g = normalizeUnit(cols[gScanIdx]);
        if (g && g >= 35 && g <= 400) {
          points.push({ ts, g, source: isLibreView ? "libreview" : "ble-1m" });
        }
      }
    }

    // Sort and deduplicate by timestamp
    points.sort((a, b) => a.ts - b.ts);
    const dedup = [];
    for (const p of points) {
      if (!dedup.length || p.ts - dedup[dedup.length - 1].ts >= 30000) {
        dedup.push(p);
      }
    }

    // Detect median sampling interval
    let resolutionMin = 15;
    if (dedup.length > 5) {
      const diffs = [];
      for (let i = 1; i < Math.min(60, dedup.length); i++) {
        const d = (dedup[i].ts - dedup[i - 1].ts) / 60000;
        if (d > 0.2 && d < 30) diffs.push(d);
      }
      diffs.sort((a, b) => a - b);
      if (diffs.length) resolutionMin = Math.round(diffs[Math.floor(diffs.length / 2)]);
    }

    return { points: dedup, format, resolutionMin, count: dedup.length };
  }

  /* Detect nocturnal compression lows (abrupt drop < 68 mg/dL & rapid rebound between 22h and 07h) */
  function flagCompressionLows(points) {
    const flagged = points.map((p) => ({ ...p, compression: false }));
    for (let i = 1; i < flagged.length - 1; i++) {
      const hr = new Date(flagged[i].ts).getHours();
      const isNight = hr >= 22 || hr < 7;
      if (!isNight) continue;
      if (flagged[i].g < 69) {
        // Look up to 25 min before and 25 min after
        let prevMax = flagged[i].g;
        let nextMax = flagged[i].g;
        for (let j = i - 1; j >= 0 && flagged[i].ts - flagged[j].ts <= 25 * 60000; j--) {
          if (flagged[j].g > prevMax) prevMax = flagged[j].g;
        }
        for (let j = i + 1; j < flagged.length && flagged[j].ts - flagged[i].ts <= 25 * 60000; j++) {
          if (flagged[j].g > nextMax) nextMax = flagged[j].g;
        }
        if (prevMax - flagged[i].g >= 14 && nextMax - flagged[i].g >= 14) {
          flagged[i].compression = true;
        }
      }
    }
    return flagged;
  }

  /* Project blood glucose compensating for +12 min interstitial lag time during exercise */
  function computeLagProjected(points, lagMinutes = 12) {
    if (!points || points.length < 2) return [];
    const out = [];
    for (let i = 0; i < points.length; i++) {
      let slope = 0; // mg/dL per minute
      if (i > 0) {
        // Use a smoothed lookback window (5-15 min) to avoid noise spikes
        let j = i - 1;
        while (j > 0 && (points[i].ts - points[j].ts) < 5 * 60000) j--;
        const dtMin = (points[i].ts - points[j].ts) / 60000;
        if (dtMin >= 0.8 && dtMin <= 25) {
          slope = (points[i].g - points[j].g) / dtMin;
        }
      }
      const clampedSlope = Math.max(-3.0, Math.min(3.0, slope));
      const gProj = Math.round(Math.max(40, Math.min(280, points[i].g + clampedSlope * lagMinutes)));
      out.push({ ...points[i], slope: +clampedSlope.toFixed(2), gProj });
    }
    return out;
  }

  /* Compute comprehensive daily CGM metrics for a specific YYYY-MM-DD */
  function analyzeDay(allPoints, dateKey, filterCompression = true) {
    const dayStart = new Date(dateKey + "T00:00:00").getTime();
    const dayEnd = dayStart + 24 * 3600000;
    const rawDay = allPoints.filter((p) => p.ts >= dayStart && p.ts < dayEnd);
    if (!rawDay.length) return null;

    const flagged = flagCompressionLows(rawDay);
    const compressionCount = flagged.filter((p) => p.compression).length;
    const clean = filterCompression ? flagged.filter((p) => !p.compression) : flagged;
    if (!clean.length) return null;

    const vals = clean.map((p) => p.g);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const variance = vals.reduce((a, v) => a + Math.pow(v - mean, 2), 0) / vals.length;
    const sd = Math.sqrt(variance);
    const cv = mean > 0 ? (sd / mean) * 100 : 0;

    // Deep Night (02h00 - 05h00) -> GNB
    const deepNight = clean.filter((p) => {
      const h = new Date(p.ts).getHours();
      return h >= 2 && h < 5;
    });
    const gnb = deepNight.length
      ? deepNight.reduce((a, p) => a + p.g, 0) / deepNight.length
      : null;

    let nightDriftPerHr = null;
    if (deepNight.length >= 2) {
      const dtH = (deepNight[deepNight.length - 1].ts - deepNight[0].ts) / 3600000;
      if (dtH > 0.5) {
        nightDriftPerHr = (deepNight[deepNight.length - 1].g - deepNight[0].g) / dtH;
      }
    }

    // Dawn Phenomenon (05h30 - 08h00)
    const dawnPts = clean.filter((p) => {
      const d = new Date(p.ts);
      const mins = d.getHours() * 60 + d.getMinutes();
      return mins >= 330 && mins <= 480;
    });
    const dawnMean = dawnPts.length
      ? dawnPts.reduce((a, p) => a + p.g, 0) / dawnPts.length
      : null;
    const dawnRise = (dawnPts.length && gnb !== null)
      ? Math.max(...dawnPts.map((p) => p.g)) - gnb
      : null;

    const timeBelow70Pct = (clean.filter((p) => p.g < 70).length / clean.length) * 100;
    const timeInStablePct = (clean.filter((p) => p.g >= 75 && p.g <= 130).length / clean.length) * 100;

    return {
      date: dateKey,
      count: clean.length,
      mean: Math.round(mean),
      sd: +sd.toFixed(1),
      cv: +cv.toFixed(1),
      min: Math.min(...vals),
      max: Math.max(...vals),
      gnb: gnb !== null ? Math.round(gnb) : null,
      nightDriftPerHr: nightDriftPerHr !== null ? +nightDriftPerHr.toFixed(1) : null,
      dawnMean: dawnMean !== null ? Math.round(dawnMean) : null,
      dawnRise: dawnRise !== null ? Math.round(dawnRise) : null,
      compressionCount,
      timeBelow70Pct: +timeBelow70Pct.toFixed(1),
      timeInStablePct: +timeInStablePct.toFixed(1),
      points: computeLagProjected(flagged, 12)
    };
  }

  /* Post-prandial meal scoring (T-15m baseline -> T+120m window) */
  function scoreMealWithCGM(meal, allPoints) {
    const mealTs = new Date(`${meal.date}T${meal.time}:00`).getTime();
    if (Number.isNaN(mealTs)) return null;

    const prePts = allPoints.filter((p) => p.ts >= mealTs - 20 * 60000 && p.ts <= mealTs + 5 * 60000);
    const postPts = allPoints.filter((p) => p.ts >= mealTs && p.ts <= mealTs + 135 * 60000);
    if (postPts.length < 3) return null;

    const gBasal = prePts.length
      ? prePts.reduce((a, p) => a + p.g, 0) / prePts.length
      : postPts[0].g;

    let gPeak = gBasal;
    let tPeakMin = 0;
    for (const p of postPts) {
      if (p.g > gPeak) {
        gPeak = p.g;
        tPeakMin = Math.round((p.ts - mealTs) / 60000);
      }
    }
    const deltaMax = Math.round(gPeak - gBasal);

    // Incremental AUC (mg/dL * min) over 120 min above baseline
    let iauc = 0;
    const pts120 = postPts.filter((p) => p.ts <= mealTs + 120 * 60000);
    for (let i = 1; i < pts120.length; i++) {
      const dtMin = (pts120[i].ts - pts120[i - 1].ts) / 60000;
      const y1 = Math.max(0, pts120[i - 1].g - gBasal);
      const y2 = Math.max(0, pts120[i].g - gBasal);
      iauc += ((y1 + y2) / 2) * dtMin;
    }

    // Recovery time (back within +10 mg/dL of baseline after peak)
    let tRecovery = 120;
    let recovered = false;
    for (const p of postPts) {
      const min = Math.round((p.ts - mealTs) / 60000);
      if (min > tPeakMin && p.g <= gBasal + 10) {
        tRecovery = min;
        recovered = true;
        break;
      }
    }

    // Reactive crash between T+75 and T+135
    const latePts = postPts.filter((p) => {
      const min = (p.ts - mealTs) / 60000;
      return min >= 75 && min <= 135;
    });
    const minLate = latePts.length ? Math.min(...latePts.map((p) => p.g)) : gBasal;
    const crashDelta = Math.round(minLate - gBasal);
    const hasCrash = crashDelta <= -10;

    // Context-aware score (0-100): Post-effort window (T+0-2h) is more permissive on deltaMax
    const isPostRide = (meal.category === "Post-effort") || (meal.tags || []).includes("Post-effort 0-2h");
    const targetDelta = isPostRide ? 55 : 35;

    let score = 100;
    if (deltaMax > targetDelta) score -= Math.min(45, (deltaMax - targetDelta) * 1.4);
    if (!recovered || tRecovery > 90) score -= Math.min(20, (tRecovery - 90) * 0.5);
    if (hasCrash) score -= 22;
    if ((meal.giScore || 0) >= 2) score -= (meal.giScore - 1) * 12;
    score = Math.max(10, Math.min(100, Math.round(score)));

    const series = postPts.map((p) => ({
      min: Math.round((p.ts - mealTs) / 60000),
      g: p.g,
      delta: Math.round(p.g - gBasal)
    }));

    return {
      gBasal: Math.round(gBasal),
      gPeak: Math.round(gPeak),
      deltaMax,
      tPeakMin,
      tRecovery: recovered ? tRecovery : ">120",
      tRecoveryNum: recovered ? tRecovery : 130,
      iauc: Math.round(iauc),
      hasCrash,
      crashDelta,
      score,
      isPostRide,
      series
    };
  }

  /* Determine 30-day protocol phase for a given day index (1..30) */
  function getPhaseInfo(dayNum) {
    if (dayNum <= 4) {
      return {
        code: "P1",
        name: "Phase 1 — Baseline & Phénotypage",
        sensor: 1,
        isWarmup: dayNum === 1,
        focus: dayNum === 1
          ? "Rodage tissulaire 24h (exclu des baselines). Posez vos habitudes sans forcer."
          : "Extraction GNB (02h–05h) + Tests 1 (Repas A/B) & 2 (Pré-effort)."
      };
    }
    if (dayNum <= 11) {
      return {
        code: "P2A",
        name: "Phase 2A — Bloc Sem. 1 (Calibration Flux)",
        sensor: 1,
        isWarmup: false,
        focus: "Micro-dosing 15–20 min, ratio 1:0,8, Ramp Test 60→90→110 g/h, zéro passage < 80 mg/dL."
      };
    }
    if (dayNum <= 18) {
      return {
        code: "P2B",
        name: "Phase 2B — Bloc Sem. 2 (Périodisation)",
        sensor: dayNum >= 15 ? 2 : 1,
        isWarmup: dayNum === 15,
        focus: dayNum === 15
          ? "Pose Capteur #2 (24h rodage tissulaire). Poursuite Train High / Train Low."
          : "Train High (SV2/PMA 130–170 mg/dL), Train Low Z1/Z2 ciblé (85–105), Test 5 Puits musculaire."
      };
    }
    if (dayNum <= 25) {
      return {
        code: "P2C",
        name: "Phase 2C — Bloc Sem. 3 (Surcharge)",
        sensor: 2,
        isWarmup: false,
        focus: "Surveillance paradoxe de Flockhart, Test 4 PMA J24, veille GNB < 72 mg/dL & digestion."
      };
    }
    return {
      code: "P3",
      name: "Phase 3 — Surcompensation & Passeport J30",
      sensor: 2,
      isWarmup: false,
      focus: "Restauration sensibilité insulinique, retour nuit plate + HRV, export Passeport Saison."
    };
  }

  /* Generate a rich, physiologically accurate 14-day demo dataset for instant testing */
  function generateDemoDataset(anchorEndDate) {
    const end = anchorEndDate ? new Date(anchorEndDate + "T12:00:00") : new Date();
    const startDate = new Date(end.getTime() - 13 * 86400000);
    const startKey = toDateKey(startDate.getTime());

    const cgmPoints = [];
    const meals = [];
    const rides = [];
    const wellness = {};
    const plannedEvents = [];

    // Helper deterministic pseudo-noise
    let seed = 4217;
    function rand() {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    }

    const dayConfigs = [
      { day: 1,  type: "rest",   kj: 0,    dur: 0,   gh: 0,   water: 0,   gi: 0, hrv: 88, hgG: 55.2, hgD: 60.1, rhr: 42, spo2: 97, warmup: true },
      { day: 2,  type: "test1a", kj: 0,    dur: 0,   gh: 0,   water: 0,   gi: 1, hrv: 91, hgG: 55.5, hgD: 60.4, rhr: 41, spo2: 97 },
      { day: 3,  type: "test1b", kj: 950,  dur: 75,  gh: 40,  water: 600, gi: 0, hrv: 93, hgG: 55.8, hgD: 60.5, rhr: 41, spo2: 98 },
      { day: 4,  type: "z2",     kj: 1950, dur: 150, gh: 60,  water: 650, gi: 0, hrv: 89, hgG: 55.0, hgD: 59.8, rhr: 42, spo2: 97 },
      { day: 5,  type: "long60", kj: 3450, dur: 225, gh: 60,  water: 650, gi: 1, hrv: 85, hgG: 54.6, hgD: 59.4, rhr: 43, spo2: 97, bonk: true },
      { day: 6,  type: "z2",     kj: 1650, dur: 120, gh: 75,  water: 750, gi: 0, hrv: 82, hgG: 54.1, hgD: 59.0, rhr: 44, spo2: 97 },
      { day: 7,  type: "long90", kj: 3820, dur: 240, gh: 90,  water: 850, gi: 0, hrv: 87, hgG: 55.1, hgD: 60.0, rhr: 42, spo2: 97 },
      { day: 8,  type: "rest",   kj: 0,    dur: 0,   gh: 0,   water: 0,   gi: 3, hrv: 69, hgG: 52.3, hgD: 57.1, rhr: 47, spo2: 96, badDinnerPrev: true },
      { day: 9,  type: "tempo",  kj: 2780, dur: 180, gh: 90,  water: 850, gi: 0, hrv: 84, hgG: 54.8, hgD: 59.6, rhr: 43, spo2: 97 },
      { day: 10, type: "pma",    kj: 2420, dur: 150, gh: 85,  water: 800, gi: 0, hrv: 90, hgG: 55.6, hgD: 60.3, rhr: 41, spo2: 98 },
      { day: 11, type: "stasis", kj: 4120, dur: 255, gh: 110, water: 720, gi: 3, hrv: 72, hgG: 52.8, hgD: 57.5, rhr: 46, spo2: 96, hotStasis: true },
      { day: 12, type: "z1",     kj: 1180, dur: 95,  gh: 30,  water: 600, gi: 1, hrv: 76, hgG: 53.5, hgD: 58.2, rhr: 45, spo2: 97 },
      { day: 13, type: "long95", kj: 3960, dur: 245, gh: 95,  water: 950, gi: 0, hrv: 86, hgG: 55.0, hgD: 59.9, rhr: 42, spo2: 97 },
      { day: 14, type: "pma2",   kj: 2890, dur: 175, gh: 90,  water: 900, gi: 0, hrv: 84, hgG: 54.7, hgD: 59.5, rhr: 43, spo2: 97 }
    ];

    dayConfigs.forEach((cfg, idx) => {
      const dObj = new Date(startDate.getTime() + idx * 86400000);
      const dk = toDateKey(dObj.getTime());
      const baseMidnight = new Date(dk + "T00:00:00").getTime();

      wellness[dk] = {
        date: dk,
        hrv: cfg.hrv,
        rhr: cfg.rhr,
        handgripG: cfg.hgG,
        handgripD: cfg.hgD,
        wbltG: 11.8,
        wbltD: 11.6,
        spo2Min: cfg.spo2,
        sleepScore: cfg.gi >= 2 ? 64 : 84
      };

      // Generate meals for the day
      const bfastTime = cfg.type === "test1a" || cfg.type === "test1b" ? "07:30" : "06:30";
      const isTest1A = cfg.type === "test1a";
      const isTest1B = cfg.type === "test1b";

      meals.push({
        id: `demo_m_${cfg.day}_1`,
        date: dk,
        time: bfastTime,
        category: "Petit-déjeuner",
        name: isTest1A
          ? "Test 1A — Avoine 70g CHO seul (assis 2h)"
          : isTest1B
            ? "Test 1B — 2 œufs + amandes → Avoine 70g + marche 10'"
            : (cfg.day % 2 === 0 ? "Pain au levain + Skyr 250g + banane" : "Porridge avoine + 2 œufs + amandes"),
        carbs: isTest1A || isTest1B ? 70 : 74,
        protein: isTest1A ? 10 : 27,
        fat: isTest1A ? 5 : 14,
        fiber: isTest1A ? 7 : 6,
        fodmap: cfg.day === 11 ? "Haute" : "Basse",
        leucineOk: !isTest1A,
        giScore: isTest1A ? 1 : 0,
        giUpper: isTest1A ? ["Lourdeur"] : [],
        giLower: [],
        caffeineMg: cfg.day === 11 ? 200 : 90,
        tags: isTest1A ? ["Repas Test"] : (isTest1B ? ["Repas Test", "Séquençage", "Marche 10'"] : ["Séquençage"]),
        notes: isTest1A ? "Pic élevé + léger coup de barre à 1h45." : (isTest1B ? "Courbe lissée grâce au séquençage + marche." : "")
      });

      if (cfg.kj > 0) {
        // Post-ride meal
        meals.push({
          id: `demo_m_${cfg.day}_2`,
          date: dk,
          time: "13:30",
          category: "Post-effort",
          name: "Shake Récup : Isolat soja/pois-riz + banane + riz blanc",
          carbs: cfg.kj > 3000 ? 110 : 80,
          protein: 35,
          fat: 8,
          fiber: 4,
          fodmap: "Basse",
          leucineOk: true,
          giScore: cfg.hotStasis ? 2 : 0,
          giUpper: cfg.hotStasis ? ["Nausée légère"] : [],
          giLower: [],
          caffeineMg: 0,
          tags: ["Post-effort 0-2h"],
          notes: ""
        });
      } else {
        meals.push({
          id: `demo_m_${cfg.day}_2`,
          date: dk,
          time: "12:30",
          category: "Déjeuner",
          name: cfg.day === 8 ? "Quinoa + Lentilles corail + légumes verts" : "Riz blanc basmati + Tofu mariné + légumes cuits",
          carbs: 82,
          protein: 30,
          fat: 12,
          fiber: cfg.day === 8 ? 15 : 5,
          fodmap: cfg.day === 8 ? "Haute" : "Basse",
          leucineOk: cfg.day !== 8,
          giScore: cfg.day === 8 ? 3 : 0,
          giUpper: [],
          giLower: cfg.day === 8 ? ["Ballonnements", "Gaz"] : [],
          caffeineMg: 0,
          tags: ["Séquençage"],
          notes: cfg.day === 8 ? "Excès de fibres/FODMAPs → inconfort digestif fort." : ""
        });
      }

      // Dinner
      const lateDinner = cfg.day === 7; // triggers bad HRV/GI on Day 8
      meals.push({
        id: `demo_m_${cfg.day}_3`,
        date: dk,
        time: lateDinner ? "21:45" : "19:30",
        category: "Dîner",
        name: lateDinner ? "Dîner tardif riche : Légumineuses + pain complet + fromage" : "Pommes de terre vapeur + 3 œufs + légumes cuits",
        carbs: lateDinner ? 95 : 74,
        protein: 28,
        fat: lateDinner ? 26 : 16,
        fiber: lateDinner ? 16 : 6,
        fodmap: (lateDinner || cfg.day === 10) ? "Haute" : "Basse",
        leucineOk: true,
        giScore: lateDinner ? 3 : 0,
        giUpper: lateDinner ? ["Reflux", "Lourdeur"] : [],
        giLower: lateDinner ? ["Ballonnements"] : [],
        caffeineMg: 0,
        tags: lateDinner ? ["<3h coucher"] : ["Séquençage", "Pré-bloc 24h"],
        notes: lateDinner ? "Dîner trop tardif et trop riche en fibres." : ""
      });

      // Ride object with rich multi-sensor telemetry streams (5-min resolution for smooth SVG)
      if (cfg.kj > 0) {
        const startHour = 9.5; // 09:30
        const startTs = baseMidnight + startHour * 3600000;
        const stream = [];
        const steps = Math.floor(cfg.dur / 5);
        for (let s = 0; s <= steps; s++) {
          const min = s * 5;
          const pct = s / Math.max(1, steps);
          let watts = 255;
          if (cfg.type === "pma" || cfg.type === "pma2") {
            watts = (min >= 45 && min <= 95 && (min % 10 === 0)) ? 430 : 245;
          } else if (cfg.type === "tempo") {
            watts = (min >= 40 && min <= 130) ? 315 : 235;
          } else if (cfg.type === "z1") {
            watts = 195;
          } else {
            watts = 270 + Math.sin(pct * 8) * 20;
          }
          const ve = Math.round(watts * 0.36 + (cfg.bonk && pct > 0.72 ? 18 : 0) + (cfg.hotStasis && pct > 0.65 ? 14 : 0));
          const rf = Math.round(28 + (watts - 180) * 0.08 + (cfg.bonk && pct > 0.72 ? 8 : 0));
          const coreTemp = +(37.2 + pct * (cfg.hotStasis ? 1.65 : 0.95) + (rand() - 0.5) * 0.08).toFixed(2);
          let dfa = +(0.96 - (watts - 180) * 0.0012 - (pct * 0.08)).toFixed(2);
          if (cfg.bonk && pct > 0.7) dfa = +(dfa - 0.16).toFixed(2);
          if (cfg.hotStasis && pct > 0.68) dfa = +(dfa - 0.14).toFixed(2);
          dfa = Math.max(0.38, Math.min(1.15, dfa));

          stream.push({ min, ts: startTs + min * 60000, watts: Math.round(watts), ve, rf, coreTemp, dfa });
        }

        const totalCho = Math.round((cfg.gh * cfg.dur) / 60);
        const totalWater = Math.round((cfg.water * cfg.dur) / 60);
        const osmPct = cfg.water > 0 ? +((cfg.gh / cfg.water) * 100).toFixed(1) : 0;

        rides.push({
          id: `demo_r_${cfg.day}`,
          date: dk,
          startTime: "09:30",
          name: cfg.type === "long60" ? "Sortie 3h45 — Test 3 Palier 60 g/h"
              : cfg.type === "long90" ? "Sortie 4h00 — Test 3 Palier 90 g/h (1:0,8)"
              : cfg.type === "stasis" ? "Sortie 4h15 Chaleur — Test 110 g/h (bidon concentré)"
              : cfg.type === "pma" ? "Test 4 J10 — 5×5' PMA (Frais)"
              : cfg.type === "pma2" ? "Bloc SV2/PMA — 3×12' Seuil"
              : cfg.type === "long95" ? "Durabilité 4h05 — 95 g/h isotonique 10%"
              : `Sortie Vélo ${Math.round(cfg.dur / 60 * 10) / 10}h (${cfg.type.toUpperCase()})`,
          durationMin: cfg.dur,
          kj: cfg.kj,
          np: cfg.type === "pma" ? 318 : (cfg.type === "tempo" ? 298 : 268),
          zone: cfg.type === "pma" || cfg.type === "pma2" ? "SV2/PMA" : (cfg.type === "tempo" ? "Tempo" : (cfg.type === "z1" ? "Train Low" : "Z2")),
          carbsGH: cfg.gh,
          totalCarbsG: totalCho,
          waterMlH: cfg.water,
          osmolalityPct: osmPct,
          ratio: cfg.gh >= 80 ? "1:0,8" : "1:0",
          sodiumMgL: cfg.hotStasis ? 550 : 950,
          giScore: cfg.gi,
          giSymptoms: cfg.hotStasis ? ["Estomac plein / stase", "Ballonnements"] : (cfg.bonk ? ["Légère crampe"] : []),
          bonk: !!cfg.bonk || !!cfg.hotStasis,
          weightPreKg: 70.2,
          weightPostKg: cfg.hotStasis ? 67.8 : 69.1,
          maxCoreTemp: cfg.hotStasis ? 38.85 : 38.1,
          markers: cfg.hotStasis
            ? [{ min: 165, label: "Estomac bloqué (T_core 38.6°C)" }, { min: 205, label: "Coup de mou malgré 110 g/h" }]
            : (cfg.bonk ? [{ min: 175, label: "Fringale début H3 (60 g/h insuffisant)" }] : []),
          stream
        });
      }

      // Generate 5-minute resolution CGM curve for the whole 24h day
      const baseNight = cfg.warmup ? 74 : (cfg.day === 8 ? 98 : (cfg.day === 6 ? 71 : 82));
      for (let m = 0; m < 1440; m += 5) {
        const ts = baseMidnight + m * 60000;
        let g = baseNight + Math.sin(m / 90) * 2.5 + (rand() - 0.5) * 3.5;

        // Dawn phenomenon (05:30 - 07:30)
        if (m >= 330 && m <= 450) {
          g += 10 * Math.sin(((m - 330) / 120) * Math.PI);
        }

        // Compression low artifact on day 4 at 03:20
        if (cfg.day === 4 && m >= 195 && m <= 210) {
          g = 58;
        }

        // Breakfast post-prandial curve
        const bMin = (cfg.type === "test1a" || cfg.type === "test1b") ? 450 : 390;
        if (m >= bMin && m <= bMin + 135) {
          const dt = m - bMin;
          const amp = isTest1A ? 54 : (isTest1B ? 24 : 29);
          const peakT = isTest1A ? 38 : 48;
          g += amp * Math.exp(-Math.pow((dt - peakT) / 26, 2));
          if (isTest1A && dt > 90 && dt < 130) g -= 14; // reactive crash!
        }

        // Ride CGM dynamics (09:30 -> 09:30 + dur)
        if (cfg.kj > 0 && m >= 570 && m <= 570 + cfg.dur) {
          const dt = m - 570;
          const pct = dt / cfg.dur;
          if (cfg.type === "pma" || cfg.type === "pma2") {
            // Adrenergic rise!
            g = 105 + 48 * Math.sin(pct * Math.PI) + (rand() - 0.5) * 5;
          } else if (cfg.bonk) {
            // 60 g/h insufficient -> drops in H3-H4
            g = 112 - 40 * Math.pow(pct, 1.5) + (rand() - 0.5) * 4;
          } else if (cfg.hotStasis) {
            // High core temp + 15.3% hypertonic -> initial artifact rise then stasis crash!
            g = pct < 0.55
              ? 118 + 16 * pct
              : 126 - 52 * ((pct - 0.55) / 0.45);
          } else if (cfg.type === "z1") {
            g = 94 + Math.sin(pct * 5) * 4;
          } else {
            // Clean 90-95 g/h micro-dosing flat corridor
            g = 112 + Math.sin(pct * 10) * 6 + (rand() - 0.5) * 3;
          }
        }

        // Post-ride / Lunch curve
        const lMin = cfg.kj > 0 ? 810 : 750;
        if (m >= lMin && m <= lMin + 120) {
          const dt = m - lMin;
          const amp = cfg.kj > 0 ? 28 : (cfg.day === 8 ? 44 : 26); // muscle sink absorbs rapidly
          g += amp * Math.exp(-Math.pow((dt - 40) / 28, 2));
        }

        // Dinner curve
        const dMin = lateDinner ? 1305 : 1170;
        if (m >= dMin && m <= dMin + 140) {
          const dt = m - dMin;
          const amp = lateDinner ? 52 : 25;
          g += amp * Math.exp(-Math.pow((dt - 45) / 35, 2));
        }

        cgmPoints.push({ ts, g: Math.round(Math.max(48, Math.min(220, g))), source: "demo-5m" });
      }
    });

    // Planned J+1 and J+2 events (for 48h rolling glycogen tank)
    const tmr1 = toDateKey(end.getTime() + 86400000);
    const tmr2 = toDateKey(end.getTime() + 2 * 86400000);
    plannedEvents.push(
      { date: tmr1, name: "Sortie Longue Durabilité 4h30 (3 900 kJ)", estimatedKj: 3900, intensity: "High" },
      { date: tmr2, name: "Récupération Active 1h30 Z1", estimatedKj: 950, intensity: "Low" }
    );

    return {
      startDate: startKey,
      cgmPoints,
      meals,
      rides,
      wellness,
      plannedEvents
    };
  }

  return {
    toDateKey,
    parseCGMFile,
    flagCompressionLows,
    computeLagProjected,
    analyzeDay,
    scoreMealWithCGM,
    getPhaseInfo,
    generateDemoDataset
  };
})();
