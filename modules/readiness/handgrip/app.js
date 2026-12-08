"use strict";

const STORAGE_KEYS = {
  CONFIG: "handgrip_cfg",
  QUEUE: "handgrip_queue_v1",
  HISTORY: "handgrip_hist_v1"
};

let state = {
  activeSide: "L",
  valL: "",
  valR: "",
  config: {
    athleteId: "",
    apiKey: "",
    fieldL: "",
    fieldR: ""
  },
  queue: [],
  isSyncing: false
};

window.addEventListener("DOMContentLoaded", () => {
  loadConfig();
  loadQueue();
  updateStatusUI();

  window.addEventListener("online", () => {
    updateStatusUI();
    flushQueue();
  });

  window.addEventListener("offline", () => {
    updateStatusUI();
  });

  if (!state.config.athleteId || !state.config.apiKey) {
    openConfig();
  }
});

function triggerHaptic(duration = 35) {
  if ("vibrate" in navigator) {
    navigator.vibrate(duration);
  }
}

function setActiveInput(side) {
  triggerHaptic(15);
  state.activeSide = side;
  document.getElementById("cardL").classList.toggle("focused", side === "L");
  document.getElementById("cardR").classList.toggle("focused", side === "R");
}

function pressKey(key) {
  triggerHaptic(20);
  const currentKey = state.activeSide === "L" ? "valL" : "valR";
  let currentVal = state[currentKey];

  if (key === "DEL") {
    state[currentKey] = currentVal.slice(0, -1);
  } else if (key === ".") {
    if (!currentVal.includes(".") && currentVal.length > 0) {
      state[currentKey] = currentVal + ".";
    }
  } else {
    if (currentVal.length < 5) {
      if (currentVal === "0" && key !== ".") {
        state[currentKey] = key;
      } else {
        state[currentKey] = currentVal + key;
      }
    }
  }

  document.getElementById(state.activeSide === "L" ? "valL" : "valR").value = state[currentKey];
  recomputeMetrics();

  if (state.activeSide === "L" && state.valL.includes(".") && state.valL.split(".")[1].length >= 1) {
    setTimeout(() => setActiveInput("R"), 150);
  }
}

function recomputeMetrics() {
  const g = parseFloat(state.valL);
  const d = parseFloat(state.valR);

  const maxEl = document.getElementById("metricMax");
  const meanEl = document.getElementById("metricMean");
  const asymEl = document.getElementById("metricAsym");

  if (!isNaN(g) && !isNaN(d) && g > 0 && d > 0) {
    const fMax = Math.max(g, d);
    const fMean = (g + d) / 2;
    const asym = (Math.abs(d - g) / fMax) * 100;

    maxEl.textContent = `${fMax.toFixed(1)} kg`;
    meanEl.textContent = `${fMean.toFixed(1)} kg`;
    asymEl.textContent = `${asym.toFixed(1)} %`;
    asymEl.classList.toggle("high", asym > 10.0);
  } else {
    maxEl.textContent = "--";
    meanEl.textContent = "--";
    asymEl.textContent = "--";
    asymEl.classList.remove("high");
  }
}

async function submitEntry() {
  const g = parseFloat(state.valL);
  const d = parseFloat(state.valR);

  if (isNaN(g) || isNaN(d) || g <= 0 || d <= 0) {
    triggerHaptic([50, 50, 50]);
    alert("Veuillez saisir des valeurs valides pour les deux mains.");
    return;
  }

  triggerHaptic(60);

  const now = new Date();
  const dateStr = now.toISOString().split("T")[0];
  const fMax = Math.max(g, d);
  const fMean = (g + d) / 2;
  const asym = (Math.abs(d - g) / fMax) * 100;

  const entry = {
    id: `hg_${Date.now()}`,
    date: dateStr,
    timestamp: now.toISOString(),
    left: g,
    right: d,
    max: parseFloat(fMax.toFixed(1)),
    mean: parseFloat(fMean.toFixed(1)),
    asymmetry: parseFloat(asym.toFixed(1))
  };

  state.queue.push(entry);
  persistQueue();

  const histMeans = state.queue
    .slice(0, -1)
    .map((q) => Number(q?.mean))
    .filter((v) => Number.isFinite(v) && v > 0);
  const baseMean =
    histMeans.length > 0
      ? histMeans.reduce((a, b) => a + b, 0) / histMeans.length
      : null;
  const dropPct =
    baseMean && baseMean > 0 ? ((baseMean - fMean) / baseMean) * 100 : 0;
  const sncFlag =
    dropPct > 5.0 || asym > 10.0
      ? "RED"
      : dropPct >= 3.0
        ? "AMBER"
        : "GREEN";
  import("../../../shared/ecosystemLedger.js")
    .then((m) => m.updateReadinessFlags({ snc: sncFlag }, { source: "direct" }))
    .catch(() => {});

  state.valL = "";
  state.valR = "";
  document.getElementById("valL").value = "";
  document.getElementById("valR").value = "";
  setActiveInput("L");
  recomputeMetrics();

  flushQueue();
}

async function flushQueue() {
  if (state.isSyncing || state.queue.length === 0) return;

  if (!navigator.onLine) {
    updateStatusUI();
    return;
  }

  if (!state.config.athleteId || !state.config.apiKey) {
    updateStatusUI();
    return;
  }

  state.isSyncing = true;
  updateStatusUI();

  while (state.queue.length > 0) {
    const item = state.queue[0];
    const success = await sendToIntervals(item);

    if (success) {
      state.queue.shift();
      persistQueue();
    } else {
      break;
    }
  }

  state.isSyncing = false;
  updateStatusUI();
}

async function sendToIntervals(item) {
  const url = `https://intervals.icu/api/v1/athlete/${state.config.athleteId}/wellness/${item.date}`;
  const authHeader = "Basic " + btoa(`API_KEY:${state.config.apiKey}`);
  const commentString = `Handgrip: L ${item.left}kg | R ${item.right}kg | Max ${item.max}kg | Moy ${item.mean}kg | Asym ${item.asymmetry}%`;

  const payload = {
    comments: commentString
  };

  if (state.config.fieldL) {
    payload[state.config.fieldL] = item.left;
  }
  if (state.config.fieldR) {
    payload[state.config.fieldR] = item.right;
  }

  try {
    const response = await fetch(url, {
      method: "PUT",
      headers: {
        "Authorization": authHeader,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    if (response.ok) {
      return true;
    } else {
      console.error(`Erreur HTTP Intervals: ${response.status}`);
      return false;
    }
  } catch (error) {
    console.error("Erreur réseau transfert Intervals:", error);
    return false;
  }
}

function updateStatusUI() {
  const dot = document.getElementById("statusDot");
  const txt = document.getElementById("statusTxt");

  dot.className = "status-dot";

  if (state.isSyncing) {
    dot.classList.add("syncing");
    txt.textContent = "Sync...";
  } else if (!navigator.onLine) {
    dot.classList.add("offline");
    txt.textContent = state.queue.length > 0 ? `Hors-ligne (${state.queue.length})` : "Hors-ligne";
  } else if (state.queue.length > 0) {
    dot.classList.add("syncing");
    txt.textContent = `En attente (${state.queue.length})`;
  } else {
    dot.classList.add("online");
    txt.textContent = "Prêt";
  }
}

function persistQueue() {
  localStorage.setItem(STORAGE_KEYS.QUEUE, JSON.stringify(state.queue));
}

function loadQueue() {
  const raw = localStorage.getItem(STORAGE_KEYS.QUEUE);
  if (raw) {
    try {
      state.queue = JSON.parse(raw);
    } catch {
      state.queue = [];
    }
  }
}

function readGlobalVaultIntervalsFallback() {
  let vault = {};
  try {
    const raw = localStorage.getItem("GLOBAL_ATHLETE_VAULT_V1");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        vault = parsed;
      }
    }
  } catch {
    // Coffre-fort indisponible ou JSON invalide
  }
  const cleanId = (v) => {
    const s = typeof v === "string" ? v.trim() : "";
    return s && s !== "0" ? s : "";
  };
  const cleanKey = (v) => (typeof v === "string" ? v.trim() : "");
  return {
    athleteId:
      cleanId(vault.INTERVALS_ATHLETE_ID) ||
      cleanId(localStorage.getItem("INTERVALS_ATHLETE_ID")),
    apiKey:
      cleanKey(vault.INTERVALS_API_KEY) ||
      cleanKey(localStorage.getItem("INTERVALS_API_KEY")),
  };
}

function loadConfig() {
  const raw = localStorage.getItem(STORAGE_KEYS.CONFIG);
  if (raw) {
    try {
      state.config = { ...state.config, ...JSON.parse(raw) };
    } catch (e) {
      console.warn("Échec lecture config locale", e);
    }
  }
  const fb = readGlobalVaultIntervalsFallback();
  const localId = typeof state.config.athleteId === "string" ? state.config.athleteId.trim() : "";
  const localKey = typeof state.config.apiKey === "string" ? state.config.apiKey.trim() : "";
  if (!localId || localId === "0") {
    state.config.athleteId = fb.athleteId || localId;
  }
  if (!localKey) {
    state.config.apiKey = fb.apiKey;
  }
  document.getElementById("cfgAthleteId").value = state.config.athleteId || "";
  document.getElementById("cfgApiKey").value = state.config.apiKey || "";
  document.getElementById("cfgFieldL").value = state.config.fieldL || "";
  document.getElementById("cfgFieldR").value = state.config.fieldR || "";
}

function openConfig() {
  document.getElementById("cfgModal").classList.add("active");
}

function closeConfig() {
  document.getElementById("cfgModal").classList.remove("active");
}

function saveConfig() {
  state.config.athleteId = document.getElementById("cfgAthleteId").value.trim();
  state.config.apiKey = document.getElementById("cfgApiKey").value.trim();
  state.config.fieldL = document.getElementById("cfgFieldL").value.trim();
  state.config.fieldR = document.getElementById("cfgFieldR").value.trim();

  localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(state.config));
  closeConfig();
  updateStatusUI();

  if (state.queue.length > 0) {
    flushQueue();
  }
}

document.getElementById("cfgBtn").addEventListener("click", openConfig);