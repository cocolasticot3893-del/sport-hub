/* ==========================================================================
   GLYCOLAB 30 — SWISS PRECISION INTERACTIVE SVG TELEMETRY CHARTS
   Zero external chart dependencies (100% offline-proof on Pixel 7 & PC).
   ========================================================================== */

window.GlycoCharts = (function () {
  function esc(s) {
    return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }

  /* 1. 24-HOUR DAILY CGM WAVEFORM (Deep Night / Dawn / Rides / Meals / Lag) */
  function renderDailyCGM(container, dayAnalysis, meals = [], rides = [], opts = {}) {
    if (!container) return;
    if (!dayAnalysis || !dayAnalysis.points || !dayAnalysis.points.length) {
      container.innerHTML = `<div class="card-recessed" style="padding:28px;text-align:center;font-family:var(--font-mono);font-size:12px;color:var(--ink-muted)">
        Aucune donnée CGM pour cette date.<br>Importez un export Juggluco / LibreView ou activez la Démo 14 jours.
      </div>`;
      return;
    }

    const W = 860, H = 260;
    const pad = { l: 42, r: 16, t: 22, b: 30 };
    const cw = W - pad.l - pad.r;
    const ch = H - pad.t - pad.b;

    const minY = 50, maxY = 200;
    const dayStart = new Date(dayAnalysis.date + "T00:00:00").getTime();
    const xOfTs = (ts) => pad.l + Math.max(0, Math.min(1, (ts - dayStart) / 86400000)) * cw;
    const xOfHour = (h) => pad.l + (h / 24) * cw;
    const yOfG = (g) => pad.t + ch - ((Math.max(minY, Math.min(maxY, g)) - minY) / (maxY - minY)) * ch;

    const pts = dayAnalysis.points;
    const cleanPts = opts.filterCompression ? pts.filter((p) => !p.compression) : pts;

    // Build smooth polyline path
    const rawPath = cleanPts.map((p, i) => `${i === 0 ? "M" : "L"}${xOfTs(p.ts).toFixed(1)},${yOfG(p.g).toFixed(1)}`).join(" ");
    const projPath = opts.showLag
      ? cleanPts.map((p, i) => `${i === 0 ? "M" : "L"}${xOfTs(p.ts).toFixed(1)},${yOfG(p.gProj ?? p.g).toFixed(1)}`).join(" ")
      : "";

    // Ride bands
    const rideBands = rides.map((r) => {
      const s = new Date(`${r.date}T${r.startTime || "09:00"}:00`).getTime();
      const e = s + (r.durationMin || 60) * 60000;
      const x1 = xOfTs(s), x2 = xOfTs(e);
      return `<rect x="${x1.toFixed(1)}" y="${pad.t}" width="${Math.max(4, x2 - x1).toFixed(1)}" height="${ch}" fill="var(--cobalt-soft)"/>
              <text x="${(x1 + 4).toFixed(1)}" y="${pad.t + 12}" fill="var(--cobalt)" font-family="var(--font-mono)" font-size="9.5" font-weight="700">VÉLO ${r.carbsGH || 0}g/h</text>`;
    }).join("");

    // Meal vertical pins
    const mealPins = meals.map((m) => {
      const ts = new Date(`${m.date}T${m.time}:00`).getTime();
      if (Number.isNaN(ts)) return "";
      const x = xOfTs(ts);
      const col = (m.giScore || 0) >= 2 ? "var(--signal)" : "var(--ink)";
      return `<line x1="${x.toFixed(1)}" y1="${pad.t + 16}" x2="${x.toFixed(1)}" y2="${H - pad.b}" stroke="${col}" stroke-width="1" stroke-dasharray="3 3" opacity="0.7"/>
              <circle cx="${x.toFixed(1)}" cy="${pad.t + 16}" r="4" fill="${col}"/>`;
    }).join("");

    // Compression low dots
    const compDots = pts.filter((p) => p.compression).map((p) =>
      `<circle cx="${xOfTs(p.ts).toFixed(1)}" cy="${yOfG(p.g).toFixed(1)}" r="4.5" fill="none" stroke="var(--amber)" stroke-width="2"/>`
    ).join("");

    // Y gridlines
    const yTicks = [60, 80, 100, 130, 160, 190];
    const yGrid = yTicks.map((v) => {
      const y = yOfG(v);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="0.8"/>
              <text x="${pad.l - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="var(--ink-faint)" font-family="var(--font-mono)" font-size="10">${v}</text>`;
    }).join("");

    // X ticks
    const xHours = [0, 2, 5, 8, 12, 16, 20, 24];
    const xGrid = xHours.map((h) => {
      const x = xOfHour(h);
      return `<line x1="${x.toFixed(1)}" y1="${pad.t}" x2="${x.toFixed(1)}" y2="${H - pad.b}" stroke="var(--border)" stroke-width="0.6" opacity="0.6"/>
              <text x="${x.toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="var(--ink-faint)" font-family="var(--font-mono)" font-size="10">${String(h).padStart(2, "0")}h</text>`;
    }).join("");

    container.innerHTML = `
      <div class="chart-wrap">
        <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
          <!-- Stable Corridor 75-130 -->
          <rect x="${pad.l}" y="${yOfG(130).toFixed(1)}" width="${cw}" height="${(yOfG(75) - yOfG(130)).toFixed(1)}" fill="var(--moss-soft)" opacity="0.65"/>
          <!-- Deep Night Band 02h-05h -->
          <rect x="${xOfHour(2).toFixed(1)}" y="${pad.t}" width="${(xOfHour(5) - xOfHour(2)).toFixed(1)}" height="${ch}" fill="var(--ink)" opacity="0.045"/>
          <text x="${xOfHour(3.5).toFixed(1)}" y="${pad.t + 12}" text-anchor="middle" fill="var(--ink-muted)" font-family="var(--font-mono)" font-size="9">NUIT 02–05h</text>
          <!-- Dawn Band 05h30-08h00 -->
          <rect x="${xOfHour(5.5).toFixed(1)}" y="${pad.t}" width="${(xOfHour(8) - xOfHour(5.5)).toFixed(1)}" height="${ch}" fill="var(--amber-soft)" opacity="0.5"/>
          <text x="${xOfHour(6.75).toFixed(1)}" y="${pad.t + 12}" text-anchor="middle" fill="var(--amber)" font-family="var(--font-mono)" font-size="9">AUBE</text>
          ${rideBands}
          ${yGrid}
          ${xGrid}
          <!-- 80 mg/dL safety line -->
          <line x1="${pad.l}" y1="${yOfG(80).toFixed(1)}" x2="${W - pad.r}" y2="${yOfG(80).toFixed(1)}" stroke="var(--signal)" stroke-width="1" stroke-dasharray="4 4" opacity="0.7"/>
          ${mealPins}
          ${projPath ? `<path d="${projPath}" fill="none" stroke="var(--signal)" stroke-width="1.5" stroke-dasharray="4 3" opacity="0.8"/>` : ""}
          <path d="${rawPath}" fill="none" stroke="var(--ink)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
          ${compDots}
          <line class="hover-line" x1="0" y1="${pad.t}" x2="0" y2="${H - pad.b}" stroke="var(--signal)" stroke-width="1" opacity="0"/>
          <circle class="hover-dot" cx="0" cy="0" r="4.5" fill="var(--signal)" opacity="0"/>
          <rect class="hover-zone" x="${pad.l}" y="${pad.t}" width="${cw}" height="${ch}" fill="transparent" style="cursor:crosshair"/>
        </svg>
        <div class="chart-tooltip"></div>
      </div>
    `;

    // Interactive crosshair
    const svg = container.querySelector("svg");
    const zone = svg.querySelector(".hover-zone");
    const hLine = svg.querySelector(".hover-line");
    const hDot = svg.querySelector(".hover-dot");
    const tip = container.querySelector(".chart-tooltip");

    zone.addEventListener("mousemove", (e) => {
      const rect = svg.getBoundingClientRect();
      const svgX = ((e.clientX - rect.left) / rect.width) * W;
      const frac = Math.max(0, Math.min(1, (svgX - pad.l) / cw));
      const targetTs = dayStart + frac * 86400000;
      let closest = cleanPts[0], bestD = Infinity;
      for (const p of cleanPts) {
        const d = Math.abs(p.ts - targetTs);
        if (d < bestD) { bestD = d; closest = p; }
      }
      const cx = xOfTs(closest.ts);
      const cy = yOfG(closest.g);
      hLine.setAttribute("x1", cx); hLine.setAttribute("x2", cx); hLine.setAttribute("opacity", "0.8");
      hDot.setAttribute("cx", cx); hDot.setAttribute("cy", cy); hDot.setAttribute("opacity", "1");

      const dt = new Date(closest.ts);
      const hhmm = `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
      tip.style.display = "block";
      tip.innerHTML = `<strong>${hhmm}</strong> • CGM: <strong>${closest.g} mg/dL</strong>${opts.showLag ? ` • Sang est.(+12m): ${closest.gProj} mg/dL` : ""}`;
      const leftPx = Math.min(rect.width - 210, Math.max(8, e.clientX - rect.left + 12));
      tip.style.left = leftPx + "px";
      tip.style.top = "10px";
    });

    zone.addEventListener("mouseleave", () => {
      hLine.setAttribute("opacity", "0");
      hDot.setAttribute("opacity", "0");
      tip.style.display = "none";
    });
  }

  /* 2. PC MULTI-SENSOR RIDE OVERLAY (CGM + Lag + Watts + TymeWear VE/Rf + CORE + DFA a1) */
  function renderRideMultiSensor(container, ride, dayCGM, toggles = {}, onAddMarker = null) {
    if (!container) return;
    if (!ride) {
      container.innerHTML = `<div class="card-recessed" style="padding:28px;text-align:center;font-family:var(--font-mono);font-size:12px;color:var(--ink-muted)">
        Sélectionnez une sortie vélo pour lancer le diagnostic multi-capteurs.
      </div>`;
      return;
    }

    const W = 900, H = 310;
    const pad = { l: 46, r: 46, t: 26, b: 34 };
    const cw = W - pad.l - pad.r;
    const ch = H - pad.t - pad.b;

    const dur = Math.max(30, ride.durationMin || 120);
    const startTs = new Date(`${ride.date}T${ride.startTime || "09:00"}:00`).getTime();
    const endTs = startTs + dur * 60000;

    const xOfMin = (m) => pad.l + Math.max(0, Math.min(1, m / dur)) * cw;
    const yCGM = (g) => pad.t + ch - ((Math.max(55, Math.min(195, g)) - 55) / 140) * ch;
    const yWatts = (w) => pad.t + ch - (Math.max(0, Math.min(480, w)) / 480) * ch;
    const yVE = (ve) => pad.t + ch - (Math.max(20, Math.min(200, ve)) / 200) * ch;
    const yCore = (c) => pad.t + ch - ((Math.max(36.8, Math.min(39.4, c)) - 36.8) / 2.6) * ch;
    const yDFA = (a) => pad.t + ch - ((Math.max(0.25, Math.min(1.35, a)) - 0.25) / 1.1) * ch;

    const rideCGM = (dayCGM?.points || []).filter((p) => p.ts >= startTs - 10 * 60000 && p.ts <= endTs + 10 * 60000);
    const st = ride.stream || [];

    // GPZ Band depending on ride zone
    const gpz = ride.zone === "SV2/PMA" ? [130, 170]
              : ride.zone === "Tempo" ? [110, 135]
              : ride.zone === "Train Low" ? [85, 105]
              : [90, 120];

    const cgmPath = rideCGM.map((p, i) => `${i === 0 ? "M" : "L"}${xOfMin((p.ts - startTs) / 60000).toFixed(1)},${yCGM(p.g).toFixed(1)}`).join(" ");
    const lagPath = rideCGM.map((p, i) => `${i === 0 ? "M" : "L"}${xOfMin((p.ts - startTs) / 60000).toFixed(1)},${yCGM(p.gProj ?? p.g).toFixed(1)}`).join(" ");

    const wPts = st.filter((s) => s.watts != null);
    const wattsArea = (toggles.watts !== false && wPts.length > 1)
      ? `M${xOfMin(wPts[0].min).toFixed(1)},${(H - pad.b).toFixed(1)} ` +
        wPts.map((s) => `L${xOfMin(s.min).toFixed(1)},${yWatts(s.watts).toFixed(1)}`).join(" ") +
        ` L${xOfMin(wPts[wPts.length - 1].min).toFixed(1)},${(H - pad.b).toFixed(1)} Z`
      : "";

    const vePts = st.filter((s) => s.ve != null);
    const vePath = (toggles.ve !== false && vePts.length > 1)
      ? vePts.map((s, i) => `${i === 0 ? "M" : "L"}${xOfMin(s.min).toFixed(1)},${yVE(s.ve).toFixed(1)}`).join(" ")
      : "";

    const corePts = st.filter((s) => s.coreTemp != null);
    const corePath = (toggles.core !== false && corePts.length > 1)
      ? corePts.map((s, i) => `${i === 0 ? "M" : "L"}${xOfMin(s.min).toFixed(1)},${yCore(s.coreTemp).toFixed(1)}`).join(" ")
      : "";

    const dfaPts = st.filter((s) => s.dfa != null);
    const dfaPath = (toggles.dfa !== false && dfaPts.length > 1)
      ? dfaPts.map((s, i) => `${i === 0 ? "M" : "L"}${xOfMin(s.min).toFixed(1)},${yDFA(s.dfa).toFixed(1)}`).join(" ")
      : "";

    // Custom markers (clicks on curve)
    const markersSvg = (ride.markers || []).map((mk) => {
      const x = xOfMin(mk.min);
      return `<line x1="${x.toFixed(1)}" y1="${pad.t}" x2="${x.toFixed(1)}" y2="${H - pad.b}" stroke="var(--signal)" stroke-width="1.5" stroke-dasharray="3 2"/>
              <rect x="${Math.min(W - 180, x + 3).toFixed(1)}" y="${pad.t + 4}" width="168" height="18" rx="2" fill="var(--signal)"/>
              <text x="${Math.min(W - 175, x + 7).toFixed(1)}" y="${pad.t + 16}" fill="#fff" font-family="var(--font-mono)" font-size="9.5" font-weight="700">${esc(mk.min + "' " + mk.label.slice(0, 22))}</text>`;
    }).join("");

    // Y grid (CGM left)
    const yTicks = [60, 80, 100, 120, 150, 180];
    const yGrid = yTicks.map((v) => {
      const y = yCGM(v);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-width="0.7"/>
              <text x="${pad.l - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="var(--ink-faint)" font-family="var(--font-mono)" font-size="10">${v}</text>`;
    }).join("");

    // X ticks every 30 min
    const stepM = dur > 210 ? 45 : 30;
    let xGrid = "";
    for (let m = 0; m <= dur; m += stepM) {
      const x = xOfMin(m);
      const lbl = `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
      xGrid += `<line x1="${x.toFixed(1)}" y1="${pad.t}" x2="${x.toFixed(1)}" y2="${H - pad.b}" stroke="var(--border)" stroke-width="0.6" opacity="0.6"/>
                <text x="${x.toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="var(--ink-faint)" font-family="var(--font-mono)" font-size="10">${lbl}</text>`;
    }

    container.innerHTML = `
      <div class="chart-wrap">
        <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
          <!-- GPZ Zone -->
          <rect x="${pad.l}" y="${yCGM(gpz[1]).toFixed(1)}" width="${cw}" height="${(yCGM(gpz[0]) - yCGM(gpz[1])).toFixed(1)}" fill="var(--moss-soft)" opacity="0.7"/>
          <text x="${W - pad.r - 4}" y="${(yCGM(gpz[1]) + 11).toFixed(1)}" text-anchor="end" fill="var(--moss)" font-family="var(--font-mono)" font-size="9.5" font-weight="700">GPZ ${ride.zone} (${gpz[0]}–${gpz[1]})</text>
          ${yGrid}
          ${xGrid}
          <!-- 80 mg/dL danger threshold -->
          <line x1="${pad.l}" y1="${yCGM(80).toFixed(1)}" x2="${W - pad.r}" y2="${yCGM(80).toFixed(1)}" stroke="var(--signal)" stroke-width="1" stroke-dasharray="4 3"/>
          <!-- Right axis label (CORE / DFA) -->
          <text x="${W - 6}" y="${yCore(38.5).toFixed(1)}" text-anchor="end" fill="var(--amber)" font-family="var(--font-mono)" font-size="9">38.5°C</text>
          <text x="${W - 6}" y="${yDFA(0.75).toFixed(1)}" text-anchor="end" fill="var(--plum)" font-family="var(--font-mono)" font-size="9">α1 0.75</text>

          ${wattsArea ? `<path d="${wattsArea}" fill="var(--cobalt-soft)" stroke="var(--cobalt)" stroke-width="1" opacity="0.75"/>` : ""}
          ${vePath ? `<path d="${vePath}" fill="none" stroke="var(--moss)" stroke-width="1.4" opacity="0.85"/>` : ""}
          ${corePath ? `<path d="${corePath}" fill="none" stroke="var(--amber)" stroke-width="1.8"/>` : ""}
          ${dfaPath ? `<path d="${dfaPath}" fill="none" stroke="var(--plum)" stroke-width="1.6" stroke-dasharray="5 3"/>` : ""}
          ${lagPath ? `<path d="${lagPath}" fill="none" stroke="var(--signal)" stroke-width="1.6" stroke-dasharray="4 3"/>` : ""}
          ${cgmPath ? `<path d="${cgmPath}" fill="none" stroke="var(--ink)" stroke-width="2.6" stroke-linecap="round"/>` : ""}
          ${markersSvg}

          <line class="hover-line" x1="0" y1="${pad.t}" x2="0" y2="${H - pad.b}" stroke="var(--ink)" stroke-width="1" opacity="0"/>
          <rect class="hover-zone" x="${pad.l}" y="${pad.t}" width="${cw}" height="${ch}" fill="transparent" style="cursor:crosshair"/>
        </svg>
        <div class="chart-tooltip"></div>
      </div>
    `;

    const svg = container.querySelector("svg");
    const zoneEl = svg.querySelector(".hover-zone");
    const hLine = svg.querySelector(".hover-line");
    const tip = container.querySelector(".chart-tooltip");

    zoneEl.addEventListener("mousemove", (e) => {
      const rect = svg.getBoundingClientRect();
      const svgX = ((e.clientX - rect.left) / rect.width) * W;
      const min = Math.round(Math.max(0, Math.min(1, (svgX - pad.l) / cw)) * dur);
      const cx = xOfMin(min);
      hLine.setAttribute("x1", cx); hLine.setAttribute("x2", cx); hLine.setAttribute("opacity", "0.7");

      const nearestCGM = rideCGM.reduce((best, p) => {
        const pm = (p.ts - startTs) / 60000;
        return !best || Math.abs(pm - min) < Math.abs((best.ts - startTs) / 60000 - min) ? p : best;
      }, null);
      const nearestSt = st.reduce((best, s) => !best || Math.abs(s.min - min) < Math.abs(best.min - min) ? s : best, null);

      const parts = [`<strong>${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}</strong>`];
      if (nearestCGM) parts.push(`CGM ${nearestCGM.g} (Sang~${nearestCGM.gProj})`);
      if (nearestSt?.watts != null) parts.push(`${nearestSt.watts}W`);
      if (nearestSt?.ve != null) parts.push(`VE ${nearestSt.ve}L/m`);
      if (nearestSt?.coreTemp != null) parts.push(`CORE ${nearestSt.coreTemp}°C`);
      if (nearestSt?.dfa != null) parts.push(`α1 ${nearestSt.dfa}`);

      tip.style.display = "block";
      tip.innerHTML = parts.join(" • ") + `<br><span style="opacity:0.7">Clic = poser un repère (ex: ballonnement)</span>`;
      tip.style.left = Math.min(rect.width - 280, Math.max(8, e.clientX - rect.left + 12)) + "px";
      tip.style.top = "10px";
    });

    zoneEl.addEventListener("mouseleave", () => {
      hLine.setAttribute("opacity", "0");
      tip.style.display = "none";
    });

    if (onAddMarker) {
      zoneEl.addEventListener("click", (e) => {
        const rect = svg.getBoundingClientRect();
        const svgX = ((e.clientX - rect.left) / rect.width) * W;
        const min = Math.round(Math.max(0, Math.min(1, (svgX - pad.l) / cw)) * dur);
        onAddMarker(ride.id, min);
      });
    }
  }

  /* 3. MEAL A/B COMPARATOR CHART (0 -> 120 min ΔG overlay) */
  function renderMealAB(container, mealA, scoreA, mealB, scoreB) {
    if (!container) return;
    if (!scoreA && !scoreB) {
      container.innerHTML = `<div class="card-recessed" style="padding:20px;text-align:center;font-family:var(--font-mono);font-size:11.5px;color:var(--ink-muted)">
        Sélectionnez 2 repas contenant des données CGM pour superposer leurs courbes ΔG (0 → 120 min).
      </div>`;
      return;
    }

    const W = 640, H = 220;
    const pad = { l: 42, r: 16, t: 20, b: 28 };
    const cw = W - pad.l - pad.r;
    const ch = H - pad.t - pad.b;

    const minY = -20, maxY = 75;
    const xOfM = (m) => pad.l + (Math.min(130, Math.max(0, m)) / 130) * cw;
    const yOfD = (d) => pad.t + ch - ((Math.max(minY, Math.min(maxY, d)) - minY) / (maxY - minY)) * ch;

    const pathA = scoreA ? scoreA.series.map((p, i) => `${i === 0 ? "M" : "L"}${xOfM(p.min).toFixed(1)},${yOfD(p.delta).toFixed(1)}`).join(" ") : "";
    const pathB = scoreB ? scoreB.series.map((p, i) => `${i === 0 ? "M" : "L"}${xOfM(p.min).toFixed(1)},${yOfD(p.delta).toFixed(1)}`).join(" ") : "";

    const yTicks = [-10, 0, 20, 35, 50, 70];
    const yGrid = yTicks.map((v) => {
      const y = yOfD(v);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="${v === 0 ? 'var(--ink)' : 'var(--border)'}" stroke-width="${v === 0 ? 1.2 : 0.7}"/>
              <text x="${pad.l - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="var(--ink-faint)" font-family="var(--font-mono)" font-size="10">${v > 0 ? "+" + v : v}</text>`;
    }).join("");

    const xTicks = [0, 30, 60, 90, 120];
    const xGrid = xTicks.map((m) => {
      const x = xOfM(m);
      return `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="var(--ink-faint)" font-family="var(--font-mono)" font-size="10">+${m}m</text>`;
    }).join("");

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        <rect x="${pad.l}" y="${yOfD(35).toFixed(1)}" width="${cw}" height="${(yOfD(0) - yOfD(35)).toFixed(1)}" fill="var(--moss-soft)" opacity="0.6"/>
        <line x1="${pad.l}" y1="${yOfD(35).toFixed(1)}" x2="${W - pad.r}" y2="${yOfD(35).toFixed(1)}" stroke="var(--moss)" stroke-width="1" stroke-dasharray="4 3"/>
        <line x1="${pad.l}" y1="${yOfD(-10).toFixed(1)}" x2="${W - pad.r}" y2="${yOfD(-10).toFixed(1)}" stroke="var(--signal)" stroke-width="1" stroke-dasharray="3 3"/>
        ${yGrid}
        ${xGrid}
        ${pathA ? `<path d="${pathA}" fill="none" stroke="var(--signal)" stroke-width="2.6" stroke-linecap="round"/>` : ""}
        ${pathB ? `<path d="${pathB}" fill="none" stroke="var(--moss)" stroke-width="2.6" stroke-linecap="round"/>` : ""}
      </svg>
    `;
  }

  /* 4. 30-DAY MULTI-METRIC TREND (GNB + HRV + GI ALERTS) */
  function render30DayTrend(container, summaries, wellnessMap, meals, rides) {
    if (!container) return;
    if (!summaries || !summaries.length) {
      container.innerHTML = `<div class="card-recessed" style="padding:20px;text-align:center;font-family:var(--font-mono);font-size:11.5px;color:var(--ink-muted)">
        Les tendances 30 jours apparaîtront dès le premier import CGM.
      </div>`;
      return;
    }

    const W = 820, H = 210;
    const pad = { l: 40, r: 40, t: 22, b: 28 };
    const cw = W - pad.l - pad.r;
    const ch = H - pad.t - pad.b;

    const n = summaries.length;
    const xOfI = (i) => pad.l + (n === 1 ? cw / 2 : (i / (n - 1)) * cw);
    const yGNB = (v) => pad.t + ch - ((Math.max(60, Math.min(115, v)) - 60) / 55) * ch;
    const yHRV = (v) => pad.t + ch - ((Math.max(45, Math.min(115, v)) - 45) / 70) * ch;

    const gnbPts = summaries.map((s, i) => ({ i, v: s.gnb, s })).filter((p) => p.v != null && !p.s.isWarmup);
    const hrvPts = summaries.map((s, i) => ({ i, v: wellnessMap?.[s.date]?.hrv ?? null, s })).filter((p) => p.v != null);

    const gnbPath = gnbPts.map((p, k) => `${k === 0 ? "M" : "L"}${xOfI(p.i).toFixed(1)},${yGNB(p.v).toFixed(1)}`).join(" ");
    const hrvPath = hrvPts.map((p, k) => `${k === 0 ? "M" : "L"}${xOfI(p.i).toFixed(1)},${yHRV(p.v).toFixed(1)}`).join(" ");

    // GI alert columns
    const giCols = summaries.map((s, i) => {
      const mGI = meals.filter((m) => m.date === s.date).reduce((a, m) => Math.max(a, m.giScore || 0), 0);
      const rGI = rides.filter((r) => r.date === s.date).reduce((a, r) => Math.max(a, r.giScore || 0), 0);
      const gi = Math.max(mGI, rGI);
      if (gi < 2) return "";
      const x = xOfI(i);
      return `<rect x="${(x - 8).toFixed(1)}" y="${pad.t}" width="16" height="${ch}" fill="var(--signal-soft)"/>
              <text x="${x.toFixed(1)}" y="${pad.t + 11}" text-anchor="middle" fill="var(--signal)" font-family="var(--font-mono)" font-size="9" font-weight="700">GI${gi}</text>`;
    }).join("");

    const xLabels = summaries.map((s, i) => {
      if (n > 15 && i % 2 !== 0) return "";
      return `<text x="${xOfI(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="var(--ink-faint)" font-family="var(--font-mono)" font-size="9.5">J${s.dayNum}</text>`;
    }).join("");

    container.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
        <rect x="${pad.l}" y="${yGNB(90).toFixed(1)}" width="${cw}" height="${(yGNB(75) - yGNB(90)).toFixed(1)}" fill="var(--moss-soft)" opacity="0.55"/>
        ${giCols}
        <line x1="${pad.l}" y1="${yGNB(75).toFixed(1)}" x2="${W - pad.r}" y2="${yGNB(75).toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3"/>
        <line x1="${pad.l}" y1="${yGNB(90).toFixed(1)}" x2="${W - pad.r}" y2="${yGNB(90).toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3"/>
        <text x="${pad.l - 5}" y="${yGNB(90).toFixed(1)}" text-anchor="end" fill="var(--ink-faint)" font-family="var(--font-mono)" font-size="9.5">90</text>
        <text x="${pad.l - 5}" y="${yGNB(75).toFixed(1)}" text-anchor="end" fill="var(--ink-faint)" font-family="var(--font-mono)" font-size="9.5">75</text>
        <text x="${W - 4}" y="${yHRV(95).toFixed(1)}" text-anchor="end" fill="var(--cobalt)" font-family="var(--font-mono)" font-size="9">95ms</text>
        <text x="${W - 4}" y="${yHRV(70).toFixed(1)}" text-anchor="end" fill="var(--cobalt)" font-family="var(--font-mono)" font-size="9">70ms</text>
        ${hrvPath ? `<path d="${hrvPath}" fill="none" stroke="var(--cobalt)" stroke-width="2" stroke-dasharray="4 2"/>` : ""}
        ${gnbPath ? `<path d="${gnbPath}" fill="none" stroke="var(--ink)" stroke-width="2.4"/>` : ""}
        ${gnbPts.map((p) => `<circle cx="${xOfI(p.i).toFixed(1)}" cy="${yGNB(p.v).toFixed(1)}" r="3.5" fill="var(--ink)"/>`).join("")}
        ${hrvPts.map((p) => `<circle cx="${xOfI(p.i).toFixed(1)}" cy="${yHRV(p.v).toFixed(1)}" r="3" fill="var(--cobalt)"/>`).join("")}
        ${xLabels}
      </svg>
    `;
  }

  return {
    renderDailyCGM,
    renderRideMultiSensor,
    renderMealAB,
    render30DayTrend
  };
})();
