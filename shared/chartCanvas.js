/**
 * Moteur graphique natif `<canvas>` 2D haute densité (`shared/chartCanvas.js`, Lot 4).
 * - Zéro dépendance externe, `< 15 Ko`, rendu `devicePixelRatio` 60 fps pour thème sombre unifié.
 * - Décimation **LTTB** (*Largest-Triangle-Three-Buckets*) réduisant une série 1 Hz (ex. 10 800 pts)
 *   à `<= maxPoints` (par défaut 600) tout en préservant les extrêmes et les pics locaux.
 * - Support multi-séries, bandes de zones (SV1/SV2, corridor CGM 70–140 mg/dL), axes `tabular-nums`,
 *   et tooltip interactif tactile + souris.
 */

import { clearEl, h } from "./dom.js";

/**
 * Décime une série `[{ x, y }]` par l'algorithme LTTB (*Largest-Triangle-Three-Buckets*)
 * avec préservation garantie du minimum et du maximum globaux.
 *
 * @param {Array<{ x: number, y: number }>} points
 * @param {number} [maxPoints=600]
 * @returns {Array<{ x: number, y: number }>}
 */
export function decimateLTTB(points, maxPoints = 600) {
  if (!Array.isArray(points)) return [];
  const valid = points.filter(
    (p) => p && typeof p.x === "number" && typeof p.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y)
  );
  const threshold = Math.max(3, Math.floor(Number(maxPoints) || 600));
  const len = valid.length;
  if (len <= threshold) {
    return valid.slice();
  }

  // Repère les indices d'extrêmes globaux pour garantir leur préservation
  let minIdx = 0;
  let maxIdx = 0;
  for (let i = 1; i < len; i += 1) {
    if (valid[i].y < valid[minIdx].y) minIdx = i;
    if (valid[i].y > valid[maxIdx].y) maxIdx = i;
  }

  const sampled = [valid[0]];
  const sampledIndices = new Set([0, len - 1]);
  const every = (len - 2) / (threshold - 2);
  let a = 0;

  for (let i = 0; i < threshold - 2; i += 1) {
    const avgStart = Math.floor((i + 1) * every) + 1;
    const avgEnd = Math.min(len, Math.floor((i + 2) * every) + 1);
    const avgLen = Math.max(1, avgEnd - avgStart);
    let avgX = 0;
    let avgY = 0;
    for (let j = avgStart; j < avgEnd; j += 1) {
      avgX += valid[j].x;
      avgY += valid[j].y;
    }
    avgX /= avgLen;
    avgY /= avgLen;

    const rangeOffs = Math.floor(i * every) + 1;
    const rangeTo = Math.min(len - 1, Math.floor((i + 1) * every) + 1);
    const pointAX = valid[a].x;
    const pointAY = valid[a].y;

    let maxArea = -1;
    let nextA = rangeOffs;
    for (let j = rangeOffs; j < rangeTo; j += 1) {
      const area = Math.abs(
        (pointAX - avgX) * (valid[j].y - pointAY) -
          (pointAX - valid[j].x) * (avgY - pointAY)
      );
      if (area > maxArea) {
        maxArea = area;
        nextA = j;
      }
    }
    // Si un extrême global tombe dans ce bucket, le privilégier
    if (minIdx >= rangeOffs && minIdx < rangeTo) {
      nextA = minIdx;
    } else if (maxIdx >= rangeOffs && maxIdx < rangeTo) {
      nextA = maxIdx;
    }

    sampled.push(valid[nextA]);
    sampledIndices.add(nextA);
    a = nextA;
  }

  sampled.push(valid[len - 1]);

  // Vérification finale : si minIdx ou maxIdx n'est pas dans sampled, remplacer le voisin le plus proche
  for (const extIdx of [minIdx, maxIdx]) {
    if (sampledIndices.has(extIdx)) continue;
    const extPt = valid[extIdx];
    let bestPos = 1;
    let bestDist = Infinity;
    for (let k = 1; k < sampled.length - 1; k += 1) {
      const d = Math.abs(sampled[k].x - extPt.x);
      if (d < bestDist) {
        bestDist = d;
        bestPos = k;
      }
    }
    sampled[bestPos] = extPt;
    sampledIndices.add(extIdx);
  }

  return sampled.slice(0, threshold);
}

/**
 * Normalise un tableau de nombres `[y0, y1, ...]` ou d'objets `[{ x, y }]` en points `{ x, y }`.
 * @param {Array<number | { x: number, y: number }>} raw
 */
export function normalizeSeriesPoints(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item === "number" && Number.isFinite(item)) {
      out.push({ x: i, y: item });
    } else if (item && typeof item === "object" && Number.isFinite(Number(item.y))) {
      const x = Number.isFinite(Number(item.x)) ? Number(item.x) : i;
      out.push({ x, y: Number(item.y) });
    }
  }
  return out;
}

/**
 * Monte un graphique Canvas 2D interactif dans `hostEl` (zéro `innerHTML`).
 *
 * @param {HTMLElement} hostEl
 * @param {object} config
 * @param {Array<{ id?: string, label: string, color?: string, unit?: string, data: Array<number | {x: number, y: number}> }>} config.series
 * @param {Array<{ yMin: number, yMax: number, color: string, label?: string }>} [config.bands=[]]
 * @param {number} [config.height=240]
 * @param {number} [config.maxPoints=600]
 * @param {(x: number) => string} [config.formatX]
 * @param {(y: number) => string} [config.formatY]
 * @param {Document} [config.doc]
 */
export function mountLineChart(
  hostEl,
  {
    series = [],
    bands = [],
    referenceLines = [],
    showPoints = false,
    height = 240,
    maxPoints = 600,
    formatX = (x) => String(Math.round(x)),
    formatY = (y) => String(Math.round(y)),
    doc = undefined,
  } = {}
) {
  if (!hostEl) return { destroy() {} };

  const palette = ["#E56B4E", "#5FA8EE", "#34D399", "#F59E0B", "#A78BFA"];
  const prepared = series.map((s, idx) => ({
    label: s.label || `Série ${idx + 1}`,
    color: s.color || palette[idx % palette.length],
    unit: s.unit || "",
    points: decimateLTTB(normalizeSeriesPoints(s.data), maxPoints),
  }));

  const canvas = /** @type {HTMLCanvasElement} */ (
    h("canvas", {
      __doc: doc,
      className: "hub-chart-canvas",
      height: String(height),
      style: { width: "100%", height: `${height}px`, display: "block" },
    })
  );
  const tooltipEl = h("div", { __doc: doc, className: "hub-chart-tooltip tabular-nums", hidden: true });
  const legendEl = h(
    "div",
    { __doc: doc, className: "hub-chart-legend" },
    ...prepared.map((s) =>
      h(
        "span",
        { __doc: doc, className: "hub-chart-legend-item" },
        h("span", { __doc: doc, className: "hub-chart-dot", style: { backgroundColor: s.color } }),
        `${s.label}${s.unit ? ` (${s.unit})` : ""}`
      )
    )
  );

  const wrapper = h("div", { __doc: doc, className: "hub-chart-wrap" }, legendEl, canvas, tooltipEl);
  clearEl(hostEl);
  hostEl.appendChild(wrapper);

  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;

  for (const s of prepared) {
    for (const p of s.points) {
      if (p.x < xMin) xMin = p.x;
      if (p.x > xMax) xMax = p.x;
      if (p.y < yMin) yMin = p.y;
      if (p.y > yMax) yMax = p.y;
    }
  }
  for (const b of bands) {
    if (Number.isFinite(b.yMin) && b.yMin < yMin) yMin = b.yMin;
    if (Number.isFinite(b.yMax) && b.yMax > yMax) yMax = b.yMax;
  }
  for (const r of referenceLines) {
    if (r && typeof r.y === "number" && Number.isFinite(r.y)) {
      if (r.y < yMin) yMin = r.y;
      if (r.y > yMax) yMax = r.y;
    }
  }

  if (!Number.isFinite(xMin) || !Number.isFinite(yMin)) {
    clearEl(wrapper);
    wrapper.appendChild(
      h("p", { __doc: doc, className: "hub-chart-empty" }, "Aucune donnée numérique disponible pour ce graphique.")
    );
    return { redraw() {}, destroy() { clearEl(hostEl); } };
  }
  if (xMin === xMax) xMax = xMin + 1;
  if (yMin === yMax) {
    yMin -= 1;
    yMax += 1;
  } else {
    const pad = (yMax - yMin) * 0.08;
    yMin -= pad;
    yMax += pad;
  }

  const padL = 46;
  const padR = 14;
  const padT = 14;
  const padB = 26;

  function draw(hoverXRatio = null) {
    if (typeof canvas.getContext !== "function") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, Number(globalThis.devicePixelRatio) || 1);
    const cssW = Math.max(260, Math.round(canvas.clientWidth || hostEl.clientWidth || 640));
    const cssH = height;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const plotW = cssW - padL - padR;
    const plotH = cssH - padT - padB;
    const toPxX = (x) => padL + ((x - xMin) / (xMax - xMin)) * plotW;
    const toPxY = (y) => padT + plotH - ((y - yMin) / (yMax - yMin)) * plotH;

    // Fond sombre unifié
    ctx.fillStyle = "#151E2C";
    ctx.fillRect(0, 0, cssW, cssH);

    // Zones colorées (SV1/SV2 ou corridor CGM 70-140)
    for (const band of bands) {
      const yTop = toPxY(Math.min(yMax, band.yMax));
      const yBot = toPxY(Math.max(yMin, band.yMin));
      ctx.fillStyle = band.color || "rgba(52, 211, 153, 0.12)";
      ctx.fillRect(padL, yTop, plotW, Math.max(0, yBot - yTop));
      if (band.label) {
        ctx.fillStyle = "#95A6BF";
        ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(band.label, padL + 6, Math.max(padT + 12, yTop + 13));
      }
    }

    // Grille horizontale + graduations Y
    ctx.strokeStyle = "rgba(43, 59, 84, 0.7)";
    ctx.lineWidth = 1;
    ctx.fillStyle = "#95A6BF";
    ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
    for (let i = 0; i <= 4; i += 1) {
      const yVal = yMin + ((yMax - yMin) * i) / 4;
      const py = toPxY(yVal);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(cssW - padR, py);
      ctx.stroke();
      ctx.fillText(formatY(yVal), 4, py + 4);
    }

    // Graduations X
    for (let i = 0; i <= 3; i += 1) {
      const xVal = xMin + ((xMax - xMin) * i) / 3;
      const px = toPxX(xVal);
      ctx.fillText(formatX(xVal), Math.max(padL, px - 18), cssH - 6);
    }

    // Lignes de référence horizontales (baseline / moyenne / cible)
    for (const ref of referenceLines) {
      if (!ref || typeof ref.y !== "number" || !Number.isFinite(ref.y)) continue;
      const py = toPxY(ref.y);
      ctx.save();
      ctx.strokeStyle = ref.color || "rgba(149, 166, 191, 0.7)";
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, py);
      ctx.lineTo(cssW - padR, py);
      ctx.stroke();
      ctx.setLineDash([]);
      if (ref.label) {
        ctx.fillStyle = ref.color || "#95A6BF";
        ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(ref.label, padL + 6, Math.max(padT + 10, py - 4));
      }
      ctx.restore();
    }

    // Courbes + marqueurs de points optionnels
    for (const s of prepared) {
      if (s.points.length === 0) continue;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2;
      if (s.points.length > 1) {
        ctx.beginPath();
        for (let i = 0; i < s.points.length; i += 1) {
          const px = toPxX(s.points[i].x);
          const py = toPxY(s.points[i].y);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      const drawDots =
        showPoints === true ||
        s.points.length === 1 ||
        (showPoints === "auto" && s.points.length <= 45);
      if (drawDots) {
        ctx.fillStyle = s.color;
        for (let i = 0; i < s.points.length; i += 1) {
          const px = toPxX(s.points[i].x);
          const py = toPxY(s.points[i].y);
          ctx.beginPath();
          ctx.arc(px, py, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Curseur interactif
    if (hoverXRatio !== null && hoverXRatio >= 0 && hoverXRatio <= 1) {
      const targetX = xMin + hoverXRatio * (xMax - xMin);
      const px = toPxX(targetX);
      ctx.strokeStyle = "rgba(241, 245, 250, 0.55)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();

      let snappedX = targetX;
      const nearestBySeries = [];
      for (const s of prepared) {
        if (s.points.length === 0) continue;
        let nearest = s.points[0];
        let bestD = Math.abs(nearest.x - targetX);
        for (let i = 1; i < s.points.length; i += 1) {
          const d = Math.abs(s.points[i].x - targetX);
          if (d < bestD) {
            bestD = d;
            nearest = s.points[i];
          }
        }
        nearestBySeries.push({ s, nearest });
      }
      if (nearestBySeries.length > 0) {
        snappedX = nearestBySeries[0].nearest.x;
      }

      const parts = [formatX(snappedX)];
      for (const { s, nearest } of nearestBySeries) {
        const npx = toPxX(nearest.x);
        const npy = toPxY(nearest.y);
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(npx, npy, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#F1F5FA";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        parts.push(`${s.label}: ${formatY(nearest.y)}${s.unit ? ` ${s.unit}` : ""}`);
      }
      tooltipEl.hidden = false;
      tooltipEl.textContent = parts.join(" · ");
    }
  }

  function handlePointer(clientX) {
    if (typeof canvas.getBoundingClientRect !== "function") return;
    const rect = canvas.getBoundingClientRect();
    const relX = clientX - rect.left - padL;
    const plotW = Math.max(1, rect.width - padL - padR);
    const ratio = Math.min(1, Math.max(0, relX / plotW));
    draw(ratio);
  }

  const onMouseMove = (ev) => handlePointer(ev.clientX);
  const onClick = (ev) => handlePointer(ev.clientX);
  const onTouchStart = (ev) => {
    if (ev.touches && ev.touches[0]) handlePointer(ev.touches[0].clientX);
  };
  const onTouchMove = (ev) => {
    if (ev.touches && ev.touches[0]) handlePointer(ev.touches[0].clientX);
  };
  const onLeave = () => {
    tooltipEl.hidden = true;
    draw(null);
  };

  canvas.addEventListener("mousemove", onMouseMove);
  canvas.addEventListener("click", onClick);
  canvas.addEventListener("touchstart", onTouchStart, { passive: true });
  canvas.addEventListener("touchmove", onTouchMove, { passive: true });
  canvas.addEventListener("mouseleave", onLeave);

  /** @type {ResizeObserver | null} */
  let resizeObserver = null;
  if (typeof globalThis.ResizeObserver === "function") {
    try {
      resizeObserver = new globalThis.ResizeObserver(() => draw(null));
      resizeObserver.observe(hostEl);
    } catch {
      resizeObserver = null;
    }
  }

  draw(null);

  return {
    redraw: () => draw(null),
    destroy() {
      if (resizeObserver) {
        try {
          resizeObserver.disconnect();
        } catch {
          // ignore
        }
        resizeObserver = null;
      }
      canvas.removeEventListener?.("mousemove", onMouseMove);
      canvas.removeEventListener?.("click", onClick);
      canvas.removeEventListener?.("touchstart", onTouchStart);
      canvas.removeEventListener?.("touchmove", onTouchMove);
      canvas.removeEventListener?.("mouseleave", onLeave);
      clearEl(hostEl);
    },
  };
}
