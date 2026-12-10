/* ==========================================================================
   GLYCOLAB 30 — API CLIENTS: INTERVALS.ICU, GITHUB GIST SYNC & GEMINI COACH
   ========================================================================== */

window.GlycoAPIs = (function () {
  /* ---------------- 1. INTERVALS.ICU CLIENT ---------------- */
  const ICU_BASE = "https://intervals.icu/api/v1";

  const CUSTOM_FIELDS_SPEC = [
    {
      code: "CGMNuit",
      name: "CGM Nuit (GNB 02-05h)",
      description: "Glycemie Nocturne Basale filtree 02h-05h (mg/dL)",
      units: "mg/dL",
      decimals: 0,
      min: 40,
      max: 220
    },
    {
      code: "CGMCV",
      name: "CGM Variabilite CV%",
      description: "Coefficient de variation glycemique 24h (%)",
      units: "%",
      decimals: 1,
      min: 0,
      max: 60
    },
    {
      code: "ScoreGI",
      name: "Score Digestion GI",
      description: "Inconfort digestif maximal du jour (0=Parfait a 5=Severe)",
      units: "/5",
      decimals: 0,
      min: 0,
      max: 5
    },
    {
      code: "GlucidesVeloGH",
      name: "Glucides Velo (g/h)",
      description: "Debit glucidique moyen consomme sur le velo (g/h)",
      units: "g/h",
      decimals: 0,
      min: 0,
      max: 160
    },
    {
      code: "GlucidesJour",
      name: "Glucides Total Jour",
      description: "Total glucides consommes sur + hors velo (g)",
      units: "g",
      decimals: 0,
      min: 0,
      max: 1500
    }
  ];

  function icuHeaders(apiKey) {
    const token = btoa("API_KEY:" + apiKey.trim());
    return {
      "Authorization": "Basic " + token,
      "Content-Type": "application/json",
      "Accept": "application/json"
    };
  }

  async function icuTestConnection(athleteId, apiKey) {
    const id = (athleteId || "0").trim();
    const res = await fetch(`${ICU_BASE}/athlete/${encodeURIComponent(id)}`, {
      headers: icuHeaders(apiKey)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} — vérifiez votre Athlete ID et Clé API.`);
    return await res.json();
  }

  /* Verify & create the 5 custom wellness fields via /custom-item (exact Intervals.icu v1 spec) */
  async function icuEnsureCustomFields(athleteId, apiKey) {
    const id = (athleteId || "0").trim();
    const headers = icuHeaders(apiKey);
    const listRes = await fetch(`${ICU_BASE}/athlete/${encodeURIComponent(id)}/custom-item`, { headers });
    if (!listRes.ok) throw new Error(`GET /custom-item HTTP ${listRes.status}`);
    const existing = await listRes.json();

    const existingCodes = new Set();
    for (const item of existing || []) {
      if (item.type === "INPUT_FIELD" && item.content?.code) {
        existingCodes.add(item.content.code);
      }
    }

    const metaByCode = {
      CGMNuit:        { aggregate: "AVERAGE", icon: "mdi-weather-night",    color: "#141413" },
      CGMCV:          { aggregate: "AVERAGE", icon: "mdi-chart-bell-curve", color: "#1D54B8" },
      ScoreGI:        { aggregate: "MAX",     icon: "mdi-stomach",          color: "#E04624" },
      GlucidesVeloGH: { aggregate: "AVERAGE", icon: "mdi-bike",             color: "#1B7A4E" },
      GlucidesJour:   { aggregate: "SUM",     icon: "mdi-food-apple",       color: "#C9820B" }
    };

    const report = [];
    for (const spec of CUSTOM_FIELDS_SPEC) {
      if (existingCodes.has(spec.code)) {
        report.push({ code: spec.code, status: "exists" });
        continue;
      }
      const m = metaByCode[spec.code] || { aggregate: "AVERAGE", icon: "mdi-chart-line", color: "#141413" };
      const payload = {
        type: "INPUT_FIELD",
        visibility: "PRIVATE",
        name: spec.name,
        description: spec.description,
        image: null,
        content: {
          code: spec.code,
          type: "numeric",
          aggregate: m.aggregate,
          units: spec.units,
          min: spec.min ?? null,
          max: spec.max ?? null,
          icon: m.icon,
          color: m.color,
          gauge: false,
          prefix: "",
          suffix: "",
          convert: "",
          link: "",
          script: null,
          example: ""
        }
      };

      const postRes = await fetch(`${ICU_BASE}/athlete/${encodeURIComponent(id)}/custom-item`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload)
      });
      if (postRes.ok) {
        report.push({ code: spec.code, status: "created" });
      } else {
        const txt = await postRes.text();
        report.push({ code: spec.code, status: "error", detail: `HTTP ${postRes.status}: ${txt.slice(0, 120)}` });
      }
    }
    return report;
  }

  /* Push daily CGM & GI wellness summary to Intervals.icu with safe 422 fallback to comments */
  async function icuPushDailyWellness(athleteId, apiKey, dateKey, metrics) {
    const id = (athleteId || "0").trim();
    const headers = icuHeaders(apiKey);
    const url = `${ICU_BASE}/athlete/${encodeURIComponent(id)}/wellness/${dateKey}`;

    // Read existing day comments so we append non-destructively
    let existingComments = "";
    try {
      const getRes = await fetch(url, { headers });
      if (getRes.ok) {
        const cur = await getRes.json();
        existingComments = cur?.comments || "";
      }
    } catch (_) {}

    const tagLine = `[GlycoLab] GNB:${metrics.CGMNuit ?? "-"} | CV:${metrics.CGMCV ?? "-"}% | GI:${metrics.ScoreGI ?? 0}/5 | Vélo:${metrics.GlucidesVeloGH ?? 0}g/h | Jour:${metrics.GlucidesJour ?? 0}g`;
    const cleanedPrev = existingComments
      .split("\n")
      .filter((l) => !l.trim().startsWith("[GlycoLab]"))
      .join("\n")
      .trim();
    const mergedComments = cleanedPrev ? `${cleanedPrev}\n${tagLine}` : tagLine;

    const fullPayload = { comments: mergedComments };
    for (const k of ["CGMNuit", "CGMCV", "ScoreGI", "GlucidesVeloGH", "GlucidesJour"]) {
      if (metrics[k] !== null && metrics[k] !== undefined && !Number.isNaN(metrics[k])) {
        fullPayload[k] = metrics[k];
      }
    }

    const putRes = await fetch(url, {
      method: "PUT",
      headers,
      body: JSON.stringify(fullPayload)
    });

    if (putRes.ok) {
      return { ok: true, mode: "full", message: "Champs Wellness + résumé synchronisés sur Intervals.icu." };
    }

    const errTxt = await putRes.text();
    if (putRes.status === 422) {
      // Fallback: push at least the comment so data is saved while clearly warning about missing custom fields
      await fetch(url, {
        method: "PUT",
        headers,
        body: JSON.stringify({ comments: mergedComments })
      });
      return {
        ok: false,
        mode: "fallback-comment",
        message: `Champs personnalisés non reconnus (HTTP 422 : ${errTxt.slice(0, 140)}). Résumé enregistré dans comments — cliquez sur « Créer / Vérifier les 5 champs ».`
      };
    }
    throw new Error(`PUT Wellness HTTP ${putRes.status}: ${errTxt.slice(0, 140)}`);
  }

  /* Sync Wellness, Rides (+ multi-sensor streams for latest rides), and Planned J+1/J+2 Events */
  async function icuSyncAll(athleteId, apiKey, oldestDate, newestDate) {
    const id = (athleteId || "0").trim();
    const headers = icuHeaders(apiKey);

    const plus2 = window.GlycoCGM.toDateKey(new Date(newestDate + "T12:00:00").getTime() + 3 * 86400000);

    const [wellRes, actRes, evtRes] = await Promise.all([
      fetch(`${ICU_BASE}/athlete/${encodeURIComponent(id)}/wellness?oldest=${oldestDate}&newest=${newestDate}`, { headers }),
      fetch(`${ICU_BASE}/athlete/${encodeURIComponent(id)}/activities?oldest=${oldestDate}&newest=${newestDate}`, { headers }),
      fetch(`${ICU_BASE}/athlete/${encodeURIComponent(id)}/events?oldest=${newestDate}&newest=${plus2}`, { headers })
    ]);

    if (!wellRes.ok) throw new Error(`Wellness GET HTTP ${wellRes.status}`);
    const wellArr = await wellRes.json();
    const actArr = actRes.ok ? await actRes.json() : [];
    const evtArr = evtRes.ok ? await evtRes.json() : [];

    // Map Wellness
    const wellnessMap = {};
    for (const w of wellArr || []) {
      const dk = w.id || w.date;
      if (!dk) continue;
      wellnessMap[dk] = {
        date: dk,
        hrv: w.hrv ?? w.rmssd ?? null,
        rhr: w.restingHR ?? null,
        handgripG: w.HandgripGauche ?? w.handgrip_left ?? null,
        handgripD: w.HandgripDroit ?? w.handgrip_right ?? null,
        wbltG: w.WBLTG ?? null,
        wbltD: w.WBLTD ?? null,
        spo2Min: w.spO2 ?? null,
        sleepScore: w.sleepScore ?? null
      };
    }

    // Map Rides (Cycling / VirtualRide / Gravel / MTB)
    const rideActs = (actArr || []).filter((a) =>
      /ride|cycling|virtual|velo|gravel|mtb/i.test(a.type || "") && (a.moving_time || 0) >= 900
    );

    const syncedRides = [];
    for (let i = 0; i < rideActs.length; i++) {
      const a = rideActs[i];
      const startLocal = a.start_date_local || "";
      const dk = startLocal.slice(0, 10);
      const stTime = startLocal.slice(11, 16) || "09:00";
      const durMin = Math.round((a.moving_time || 0) / 60);
      const kj = Math.round((a.icu_joules || a.joules || 0) / 1000) || Math.round(((a.icu_average_watts || a.average_watts || 200) * (a.moving_time || 0)) / 1000);
      const np = Math.round(a.icu_weighted_avg_watts || a.weighted_average_watts || a.average_watts || 0);
      const intensity = a.icu_intensity || 0;
      const zone = intensity >= 88 ? "SV2/PMA" : (intensity >= 74 ? "Tempo" : (intensity >= 58 ? "Z2" : "Train Low"));

      // Fetch multi-sensor streams for the 4 most recent rides (to keep sync snappy)
      let stream = [];
      let maxCoreTemp = null;
      if (i >= rideActs.length - 4 && a.id) {
        try {
          const stRes = await fetch(
            `${ICU_BASE}/activity/${encodeURIComponent(a.id)}/streams.json?types=time,watts,heartrate,core_temperature,dfa_a1,tyme_minute_volume,tyme_breathing_rate`,
            { headers }
          );
          if (stRes.ok) {
            const stData = await stRes.json();
            const byType = {};
            if (Array.isArray(stData)) {
              stData.forEach((s) => { byType[s.type] = s.data || []; });
            } else {
              Object.assign(byType, stData);
            }
            const tArr = byType.time || [];
            const wArr = byType.watts || [];
            const veArr = byType.tyme_minute_volume || [];
            const rfArr = byType.tyme_breathing_rate || [];
            const cArr = byType.core_temperature || [];
            const dArr = byType.dfa_a1 || [];
            const startTs = new Date(`${dk}T${stTime}:00`).getTime();

            // Downsample to ~120 points for crisp SVG rendering
            const step = Math.max(1, Math.floor(tArr.length / 120));
            for (let k = 0; k < tArr.length; k += step) {
              const ct = cArr[k] != null ? +Number(cArr[k]).toFixed(2) : null;
              if (ct && (!maxCoreTemp || ct > maxCoreTemp)) maxCoreTemp = ct;
              stream.push({
                min: Math.round((tArr[k] || 0) / 60),
                ts: startTs + (tArr[k] || 0) * 1000,
                watts: wArr[k] != null ? Math.round(wArr[k]) : null,
                ve: veArr[k] != null ? Math.round(veArr[k]) : null,
                rf: rfArr[k] != null ? Math.round(rfArr[k]) : null,
                coreTemp: ct,
                dfa: dArr[k] != null ? +Number(dArr[k]).toFixed(2) : null
              });
            }
          }
        } catch (_) {}
      }

      syncedRides.push({
        id: `icu_${a.id}`,
        icuId: a.id,
        date: dk,
        startTime: stTime,
        name: a.name || "Sortie Intervals.icu",
        durationMin: durMin,
        kj,
        np,
        zone,
        maxCoreTemp,
        stream
      });
    }

    // Map Planned Workouts (J+1 / J+2)
    const plannedEvents = (evtArr || [])
      .filter((e) => e.category === "WORKOUT" && e.start_date_local)
      .map((e) => {
        const durMin = Math.round((e.moving_time || 5400) / 60);
        const estKj = e.joules ? Math.round(e.joules / 1000) : Math.round(durMin * 14);
        return {
          date: e.start_date_local.slice(0, 10),
          name: e.name || "Séance planifiée",
          estimatedKj: estKj,
          intensity: estKj >= 2600 ? "High" : "Moderate"
        };
      });

    return { wellnessMap, syncedRides, plannedEvents };
  }

  /* ---------------- 2. GITHUB GIST PRIVATE SYNC (PIXEL 7 <-> PC) ---------------- */
  async function gistPush(token, gistId, stateSnapshot) {
    const headers = {
      "Authorization": `Bearer ${token.trim()}`,
      "Accept": "application/vnd.github+json",
      "Content-Type": "application/json"
    };
    const body = {
      description: "GlycoLab 30 — Sync Privée Pixel 7 <-> PC",
      public: false,
      files: {
        "glycolab30-state.json": {
          content: JSON.stringify(stateSnapshot)
        }
      }
    };
    const url = gistId
      ? `https://api.github.com/gists/${encodeURIComponent(gistId.trim())}`
      : "https://api.github.com/gists";
    const res = await fetch(url, {
      method: gistId ? "PATCH" : "POST",
      headers,
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`GitHub Gist HTTP ${res.status}`);
    const data = await res.json();
    return { gistId: data.id, updatedAt: data.updated_at };
  }

  async function gistPull(token, gistId) {
    if (!gistId) throw new Error("Gist ID manquant.");
    const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId.trim())}`, {
      headers: {
        "Authorization": `Bearer ${token.trim()}`,
        "Accept": "application/vnd.github+json"
      }
    });
    if (!res.ok) throw new Error(`GitHub Gist HTTP ${res.status}`);
    const data = await res.json();
    const file = data.files?.["glycolab30-state.json"];
    if (!file || !file.content) throw new Error("Fichier glycolab30-state.json absent du Gist.");
    return JSON.parse(file.content);
  }

  /* ---------------- 3. GEMINI API COACH & MEAL ESTIMATOR ---------------- */
  async function geminiCall(apiKey, model, parts, responseMimeType = null) {
    if (!apiKey || !apiKey.trim()) {
      throw new Error("Ajoutez votre clé API Gemini dans l'onglet 05 // Labo & Sync (stockée uniquement en local sur votre appareil).");
    }
    const mdl = model || "gemini-3.5-flash-lite";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mdl)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
    const body = {
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: 0.35,
        ...(responseMimeType ? { responseMimeType } : {})
      }
    };
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Gemini API HTTP ${res.status}: ${txt.slice(0, 180)}`);
    }
    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
    if (!text) throw new Error("Réponse Gemini vide.");
    return text;
  }

  async function askGeminiCoach(apiKey, model, userQuestion, telemetryContext) {
    const systemBrief = `Tu es le physiologiste nutrition & endurance de GlycoLab 30 pour un cycliste élite amateur (70 kg, régime peu carné / sans viande, test FreeStyle Libre 2 sur 30 jours).
Règles strictes :
- Réponds en français, direct, concret, actionnable (zéro blabla générique, zéro avertissement médical bateau).
- Distingue toujours le mode Repos/Stabilité du mode Effort/Flux (hyperglycémie fonctionnelle normale en SV2/PMA).
- Prends en compte le lag time (+12 min), l'osmolalité bidons, les FODMAPs J-1 et le lien digestion GI -> HRV/Handgrip.
Voici les données réelles actuelles de l'athlète (JSON) :
${JSON.stringify(telemetryContext, null, 2)}

Demande de l'athlète : ${userQuestion}`;

    return await geminiCall(apiKey, model, [{ text: systemBrief }]);
  }

  async function estimateMealWithGemini(apiKey, model, textDescription, imageBase64 = null, imageMime = "image/jpeg") {
    const prompt = `Analyse ce repas d'un athlète d'endurance (régime peu carné / sans viande).
Retourne UNIQUEMENT un objet JSON valide avec ces clés exactes :
{
  "name": "Nom court clair en français",
  "carbs": nombre entier en grammes de glucides,
  "protein": nombre entier en grammes de protéines,
  "fat": nombre entier en grammes de lipides,
  "fiber": nombre entier en grammes de fibres,
  "fodmap": "Basse" ou "Moy" ou "Haute",
  "leucineOk": true si protéines >= 28g avec bon profil leucine (œufs, skyr, fromage blanc, soja, pois/riz) sinon false,
  "notes": "1 phrase courte sur la digestibilité pré-vélo ou post-effort"
}
Description utilisateur : ${textDescription || "(voir photo jointe)"}`;

    const parts = [{ text: prompt }];
    if (imageBase64) {
      parts.push({ inline_data: { mime_type: imageMime, data: imageBase64 } });
    }
    const raw = await geminiCall(apiKey, model, parts, "application/json");
    const cleaned = raw.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
    return JSON.parse(cleaned);
  }

  return {
    CUSTOM_FIELDS_SPEC,
    icuTestConnection,
    icuEnsureCustomFields,
    icuPushDailyWellness,
    icuSyncAll,
    gistPush,
    gistPull,
    askGeminiCoach,
    estimateMealWithGemini
  };
})();
