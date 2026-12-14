/**
 * Contrôleur principal de l'App Shell Sport Hub (Vanilla JS ES Modules).
 * Sécurité : aucune utilisation de `innerHTML` (exclusivement `textContent` et DOM API).
 */

import {
  loadVault,
  saveVault,
  fetchLiveGeminiModels,
  selectPreferredGeminiModel,
} from "./shared/vault.js";
import { exportMigrationBackupJson, importMigrationBackup } from "./shared/migration.js";
import { validateDriveWebhookUrl } from "./shared/driveSync.js";
import { readEcosystemLedger } from "./shared/ecosystemLedger.js";
import { createHubBridge, HUB_EVENTS } from "./shared/hubBridge.js";
import { migrateLegacyStorage } from "./shared/db.js";
import { stripBom } from "./shared/dom.js";
import { createDataClient, DATA_MODES } from "./shared/dataClient.js";
import { createCoachDrawer } from "./shared/coachDrawer.js";
import { getSessionPlayer } from "./shared/sessionPlayer.js";
import {
  computeHrvSnaFlag,
  readIntervalsChartHistory,
} from "./shared/testHistorySync.js";

const FLAG_META = Object.freeze({
  sna: {
    label: "SNA (Autonome)",
    hint: "HRV / FC repos / récupération vagale",
  },
  snc: {
    label: "SNC (Neuromusculaire)",
    hint: "Handgrip, NeuroReadiness 90s, CMJ",
  },
  tendon: {
    label: "Tendon (Cheville / Achille)",
    hint: "WBLT dorsiflexion & raideur matinale",
  },
});

const FLAG_LABELS = Object.freeze({
  GREEN: "VERT — Feu vert",
  AMBER: "AMBRE — Vigilance",
  RED: "ROUGE — Freiner",
});

const ROUTE_SEGMENT_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const QUERY_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const QUERY_VALUE_RE = /^[a-zA-Z0-9._,-]{0,128}$/;
const MAX_RAW_HASH_LENGTH = 1024;
const MAX_QUERY_PARAMS = 16;
const FORBIDDEN_QUERY_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "tostring",
  "valueof",
  "hasownproperty",
  "src",
  "href",
  "url",
  "uri",
  "redirect",
  "redirect_uri",
  "next",
  "return",
  "return_url",
  "callback",
  "onload",
  "onerror",
  "eval",
  "script",
  "html",
  "innerhtml",
]);
const SUSPECT_VALUE_RE =
  /(?:^|[a-z0-9+.-]):|\/\/|\.\.|\\|%[0-9a-f]{2}|[<>"'`;(){}\s\u0000-\u001f\u007f]/i;

const state = {
  registry: { tabs: [], modules: [] },
  activeTab: "readiness",
  activeModuleId: null,
  activeQuery: "",
  bridge: null,
  dataClient: null,
  coachDrawer: null,
  sessionPlayer: null,
  activeNativeModule: null,
  nativeMountSeq: 0,
  dataMode: DATA_MODES.OFFLINE_CACHE,
  bootstrapBundle: null,
  bootstrapFetchedAt: null,
};

const els = {};

function initDomRefs() {
  if (typeof document === "undefined") return;
  Object.assign(els, {
    title: document.getElementById("hubActiveTitle"),
    subtitle: document.getElementById("hubActiveSubtitle"),
    statusPill: document.getElementById("hubStatusPill"),
    statusText: document.getElementById("hubStatusText"),
    btnDataSourcePill: document.getElementById("btnDataSourcePill"),
    btnSyncLakehouse: document.getElementById("btnSyncLakehouse"),
    btnPushMobileSnapshot: document.getElementById("btnPushMobileSnapshot"),
    hubToast: document.getElementById("hubToast"),
    btnOpenCoachDrawer: document.getElementById("btnOpenCoachDrawer"),
    lakehouseThresholdsBar: document.getElementById("lakehouseThresholdsBar"),
    nativeViewHost: document.getElementById("nativeViewHost"),
    subnavPills: document.getElementById("subnavPills"),
    dashboardView: document.getElementById("dashboardView"),
    readinessSummaryCard: document.getElementById("readinessSummaryCard"),
    readinessFlagsGrid: document.getElementById("readinessFlagsGrid"),
    ledgerUpdatedAt: document.getElementById("ledgerUpdatedAt"),
    tabModulesHeading: document.getElementById("tabModulesHeading"),
    tabModulesMeta: document.getElementById("tabModulesMeta"),
    tabModulesGrid: document.getElementById("tabModulesGrid"),
    sessionMiniBar: document.getElementById("sessionMiniBar"),
    bottomNavInner: document.getElementById("bottomNavInner"),
    settingsBackdrop: document.getElementById("settingsBackdrop"),
    vaultForm: document.getElementById("vaultForm"),
    vaultFeedback: document.getElementById("vaultFeedback"),
    vLlmModelList: document.getElementById("vLlmModelList"),
    btnRefreshModels: document.getElementById("btnRefreshModels"),
    btnOpenSettings: document.getElementById("btnOpenSettings"),
    settingsVaultDot: document.getElementById("settingsVaultDot"),
    btnCloseSettings: document.getElementById("btnCloseSettings"),
    btnCancelSettings: document.getElementById("btnCancelSettings"),
    chkIncludeApiKeys: document.getElementById("chkIncludeApiKeys"),
    btnExportBackup: document.getElementById("btnExportBackup"),
    btnImportBackup: document.getElementById("btnImportBackup"),
    importBackupInput: document.getElementById("importBackupInput"),
  });
}

export function sanitizeHashQuery(rawQuery) {
  if (typeof rawQuery !== "string" || !rawQuery) {
    return "";
  }
  const cleaned = rawQuery.startsWith("?") ? rawQuery.slice(1) : rawQuery;
  if (!cleaned || cleaned.length > MAX_RAW_HASH_LENGTH) {
    return "";
  }
  let parsed;
  try {
    parsed = new URLSearchParams(cleaned);
  } catch {
    return "";
  }
  const safe = new URLSearchParams();
  let count = 0;
  for (const [rawKey, rawVal] of parsed.entries()) {
    if (count >= MAX_QUERY_PARAMS) break;
    const key = String(rawKey).trim();
    const val = String(rawVal);
    if (!QUERY_KEY_RE.test(key)) continue;
    if (FORBIDDEN_QUERY_KEYS.has(key.toLowerCase())) continue;
    if (!QUERY_VALUE_RE.test(val)) continue;
    if (SUSPECT_VALUE_RE.test(val)) continue;
    safe.append(key, val);
    count += 1;
  }
  return safe.toString();
}

export function parseHashRoute(rawHash) {
  if (typeof rawHash !== "string") return null;
  const trimmed = rawHash.trim();
  if (!trimmed || trimmed === "#") {
    return { tabId: "readiness", moduleId: null, queryString: "" };
  }
  const withoutHash = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  if (!withoutHash || withoutHash.length > MAX_RAW_HASH_LENGTH) {
    return null;
  }
  if (/[\u0000-\u001f\u007f\\]/.test(withoutHash)) {
    return null;
  }

  const qIdx = withoutHash.indexOf("?");
  const pathPart = qIdx === -1 ? withoutHash : withoutHash.slice(0, qIdx);
  const rawQuery = qIdx === -1 ? "" : withoutHash.slice(qIdx + 1);

  if (
    !pathPart ||
    pathPart.startsWith("/") ||
    pathPart.endsWith("/") ||
    pathPart.includes("//") ||
    pathPart.includes("..") ||
    pathPart.includes(":") ||
    pathPart.includes("<") ||
    pathPart.includes(">")
  ) {
    return null;
  }

  const segments = pathPart.split("/");
  if (segments.length > 2) {
    return null;
  }

  const [tabId, moduleId = null] = segments;
  if (!ROUTE_SEGMENT_RE.test(tabId)) {
    return null;
  }
  if (moduleId !== null && !ROUTE_SEGMENT_RE.test(moduleId)) {
    return null;
  }

  return {
    tabId,
    moduleId,
    queryString: sanitizeHashQuery(rawQuery),
  };
}

export function isSafeNativeModuleSpecifier(
  specifier,
  baseHref = typeof window !== "undefined" ? window.location.href : "https://sport-hub.local/"
) {
  if (typeof specifier !== "string") return false;
  const trimmed = specifier.trim();
  if (
    !trimmed ||
    !trimmed.startsWith("./") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return false;
  }
  try {
    const base = new URL(baseHref);
    const resolved = new URL(trimmed, base);
    if (resolved.origin !== base.origin) return false;
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return false;
    const baseDir = base.pathname.endsWith("/")
      ? base.pathname
      : base.pathname.slice(0, base.pathname.lastIndexOf("/") + 1);
    return resolved.pathname.startsWith(baseDir);
  } catch {
    return false;
  }
}

export function resolveHashRoute(
  rawHash,
  registry,
  baseHref = typeof window !== "undefined" ? window.location.href : "https://sport-hub.local/"
) {
  const tabs = Array.isArray(registry?.tabs) ? registry.tabs : [];
  const modules = Array.isArray(registry?.modules) ? registry.modules : [];
  const defaultTabId = tabs.some((t) => t.id === "readiness")
    ? "readiness"
    : tabs[0]?.id ?? "readiness";

  const parsed = parseHashRoute(rawHash);
  if (!parsed || !tabs.some((t) => t.id === parsed.tabId)) {
    return {
      valid: false,
      tabId: defaultTabId,
      module: null,
      nativeModule: null,
      queryString: "",
      canonicalHash: `#${defaultTabId}`,
    };
  }

  if (parsed.moduleId) {
    const mod = modules.find(
      (m) =>
        m.id === parsed.moduleId &&
        m.tab === parsed.tabId &&
        m.enabled === true &&
        m.kind === "native" &&
        typeof m.nativeModule === "string" &&
        m.nativeModule.length > 0
    );
    if (mod && isSafeNativeModuleSpecifier(mod.nativeModule, baseHref)) {
      const q = parsed.queryString ? `?${parsed.queryString}` : "";
      return {
        valid: true,
        tabId: mod.tab,
        module: mod,
        nativeModule: mod.nativeModule,
        queryString: parsed.queryString,
        canonicalHash: `#${mod.tab}/${mod.id}${q}`,
      };
    }
    return {
      valid: false,
      tabId: parsed.tabId,
      module: null,
      nativeModule: null,
      queryString: "",
      canonicalHash: `#${parsed.tabId}`,
    };
  }

  return {
    valid: true,
    tabId: parsed.tabId,
    module: null,
    nativeModule: null,
    queryString: "",
    canonicalHash: `#${parsed.tabId}`,
  };
}

export function createHashChangeHandler({
  getRegistry,
  getWindow = () => (typeof window !== "undefined" ? window : null),
  onModule,
  onTab,
}) {
  return function handleHashChange() {
    const win = getWindow();
    const route = resolveHashRoute(
      win?.location?.hash ?? "",
      getRegistry(),
      win?.location?.href
    );
    if (route.module && route.nativeModule) {
      onModule(route.module, {
        queryString: route.queryString,
      });
      return route;
    }
    onTab(route.tabId);
    return route;
  };
}

function registerRootServiceWorker() {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
    });
  }
}

function updateStatusPill() {
  const applyDot = (st) => {
    if (els.settingsVaultDot) els.settingsVaultDot.dataset.state = st;
  };
  if (!navigator.onLine) {
    els.statusPill.dataset.state = "offline";
    els.statusText.textContent = "Hors-ligne";
    applyDot("offline");
    return;
  }
  const vault = loadVault();
  const hasIntervals = Boolean(vault.INTERVALS_API_KEY && vault.INTERVALS_ATHLETE_ID && vault.INTERVALS_ATHLETE_ID !== "0");
  const hasGemini = Boolean(vault.GEMINI_API_KEY);
  if (hasIntervals && hasGemini) {
    els.statusPill.dataset.state = "ok";
    els.statusText.textContent = "Coffre-fort prêt";
    applyDot("ok");
  } else if (hasIntervals || hasGemini) {
    els.statusPill.dataset.state = "warn";
    els.statusText.textContent = "Coffre-fort partiel";
    applyDot("warn");
  } else {
    els.statusPill.dataset.state = "warn";
    els.statusText.textContent = "Coffre-fort à configurer";
    applyDot("warn");
  }
}

function formatIsoShort(iso) {
  if (!iso) return "Aucune mesure enregistrée";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Horodatage inconnu";
  return `Mis à jour : ${date.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

function formatZScore(z) {
  if (typeof z !== "number" || !Number.isFinite(z)) return null;
  const sign = z >= 0 ? "+" : "";
  return `z=${sign}${z.toFixed(2)}`;
}

function updateDataSourcePill() {
  if (!els.btnDataSourcePill) return;
  const mode = state.dataMode || DATA_MODES.OFFLINE_CACHE;
  els.btnDataSourcePill.dataset.mode = mode;

  let desktopTxt = "⚪ Hors-ligne";
  let mobileTxt = "⚪ Hors-ligne";
  if (mode === DATA_MODES.LIVE_PC) {
    desktopTxt = "🟢 Lakehouse PC";
    mobileTxt = "🟢 PC";
  } else if (mode === DATA_MODES.TOKEN_REQUIRED) {
    desktopTxt = "🔒 Token PC requis";
    mobileTxt = "🔒 Token";
  } else if (mode === DATA_MODES.DRIVE_SNAPSHOT) {
    desktopTxt = "🟡 Snapshot Mobile";
    mobileTxt = "🟡 Mobile";
  }
  const dSpan = document.createElement("span");
  dSpan.className = "ds-label-desktop";
  dSpan.textContent = desktopTxt;
  const mSpan = document.createElement("span");
  mSpan.className = "ds-label-mobile";
  mSpan.textContent = mobileTxt;
  els.btnDataSourcePill.replaceChildren(dSpan, mSpan);

  if (els.btnSyncLakehouse) {
    els.btnSyncLakehouse.hidden = mode !== DATA_MODES.LIVE_PC;
  }
  if (els.btnPushMobileSnapshot) {
    const v = loadVault();
    const canPush =
      mode === DATA_MODES.LIVE_PC &&
      Boolean(state.bootstrapBundle) &&
      Boolean(v.DRIVE_WEBHOOK_URL) &&
      Boolean(v.syncPassphrase);
    els.btnPushMobileSnapshot.hidden = !canPush;
  }
}

let toastTimerId = null;
function showHubToast(message, tone = "ok") {
  if (!els.hubToast) return;
  els.hubToast.textContent = String(message || "");
  els.hubToast.dataset.tone = tone;
  els.hubToast.hidden = false;
  if (toastTimerId) clearTimeout(toastTimerId);
  toastTimerId = setTimeout(() => {
    if (els.hubToast) els.hubToast.hidden = true;
  }, 5200);
}

async function handleTriggerLakehouseSync() {
  if (!state.dataClient || !els.btnSyncLakehouse) return;
  els.btnSyncLakehouse.disabled = true;
  els.btnSyncLakehouse.textContent = "⏳ Sync…";
  try {
    const res = await state.dataClient.triggerLakehouseSync();
    if (res.bundle) {
      state.bootstrapBundle = res.bundle;
      state.bootstrapFetchedAt = res.syncedAt;
    }
    updateDataSourcePill();
    renderReadinessSummary();
    renderLakehouseThresholdsBar();
    if (state.activeTab === "readiness" && state.activeModuleId === null && els.nativeViewHost) {
      await mountNativeView("./modules/readiness/cockpitView.js", "readiness-cockpit");
    } else if (state.activeModuleId) {
      const mod = state.registry.modules.find((m) => m.id === state.activeModuleId);
      if (mod?.nativeModule) await mountNativeView(mod.nativeModule, mod.id);
    }
    if (res.partial || (Array.isArray(res.warnings) && res.warnings.length > 0)) {
      const warnMsg = res.warnings?.[0] ? ` (${res.warnings[0]})` : "";
      showHubToast(`Lakehouse synchronisé partiellement${warnMsg}`, "warn");
    } else {
      showHubToast("Lakehouse synchronisé et vue rafraîchie.", "ok");
    }
  } catch (err) {
    showHubToast(String(err?.message || err), "error");
  } finally {
    els.btnSyncLakehouse.disabled = false;
    els.btnSyncLakehouse.textContent = "↻ Sync Lakehouse";
  }
}

function renderLakehouseThresholdsBar() {
  if (!els.lakehouseThresholdsBar) return;
  const th = state.bootstrapBundle?.context_metrics?.thresholds;
  if (!th || typeof th !== "object") {
    els.lakehouseThresholdsBar.hidden = true;
    els.lakehouseThresholdsBar.replaceChildren();
    return;
  }
  const chips = [
    ["eFTP", th.eftp_watts],
    ["FTP", th.ftp_watts],
    ["SV1", th.sv1_watts],
    ["SV2", th.sv2_watts],
    ["CP", th.cp_watts],
  ]
    .filter(([, obj]) => obj && typeof obj.value === "number" && Number.isFinite(obj.value))
    .map(([label, obj]) => {
      const chip = document.createElement("span");
      chip.className = "threshold-chip";
      const unit = obj.unit ? ` ${obj.unit}` : "";
      chip.textContent = `${label} ${Math.round(obj.value)}${unit}`;
      return chip;
    });

  if (chips.length === 0) {
    els.lakehouseThresholdsBar.hidden = true;
    els.lakehouseThresholdsBar.replaceChildren();
    return;
  }
  els.lakehouseThresholdsBar.replaceChildren(...chips);
  els.lakehouseThresholdsBar.hidden = false;
}

function renderReadinessSummary() {
  const ledger = readEcosystemLedger();
  const flags = ledger.readinessFlags;
  const cockpitAxes = state.bootstrapBundle?.cockpit_today?.axes ?? null;
  const updatedIso = state.bootstrapFetchedAt || flags.updatedAt;
  els.ledgerUpdatedAt.textContent = formatIsoShort(updatedIso);
  els.readinessFlagsGrid.replaceChildren();

  const hrvEntries = readIntervalsChartHistory("hrv");
  const hrvSna = computeHrvSnaFlag(hrvEntries);

  for (const axis of ["sna", "snc", "tendon"]) {
    const meta = FLAG_META[axis];
    const lakeAxis = cockpitAxes?.[axis] ?? null;
    const lakeFlag =
      lakeAxis && ["GREEN", "AMBER", "RED"].includes(lakeAxis.status)
        ? lakeAxis.status
        : null;
    const hrvFlag = axis === "sna" && hrvSna ? hrvSna.flag : null;
    const flagVal = flags[axis] || hrvFlag || lakeFlag;

    const card = document.createElement("div");
    card.className = "flag-card";

    const lbl = document.createElement("span");
    lbl.className = "flag-label";
    lbl.textContent = meta.label;

    const badge = document.createElement("span");
    badge.className = "flag-badge";
    if (flagVal) {
      badge.dataset.flag = flagVal;
      badge.textContent = FLAG_LABELS[flagVal] ?? flagVal;
    } else {
      badge.textContent = "NON MESURÉ";
    }

    const hint = document.createElement("span");
    hint.className = "flag-hint";
    const zParts = [];
    if (axis === "sna" && lakeAxis) {
      const hz = formatZScore(lakeAxis.hrv_z_28d);
      if (hz) zParts.push(`HRV ${hz}`);
    } else if (axis === "sna" && hrvSna) {
      if (hrvSna.latestHrv != null) zParts.push(`HRV ${Math.round(hrvSna.latestHrv)} ms`);
      if (hrvSna.latestRhr != null) zParts.push(`FC repos ${Math.round(hrvSna.latestRhr)} bpm`);
    } else if (axis === "snc" && lakeAxis) {
      const hgz = formatZScore(lakeAxis.handgrip_z_28d);
      const pvtz = formatZScore(lakeAxis.pvt_z_28d);
      if (hgz) zParts.push(`Handgrip ${hgz}`);
      if (pvtz) zParts.push(`PVT ${pvtz}`);
    } else if (axis === "tendon" && lakeAxis) {
      const wz = formatZScore(lakeAxis.wblt_asym_z_28d);
      if (wz) zParts.push(`WBLT asym ${wz}`);
    }
    hint.textContent = zParts.length > 0 ? zParts.join(" · ") : meta.hint;

    card.append(lbl, badge, hint);
    els.readinessFlagsGrid.appendChild(card);
  }
  renderLakehouseThresholdsBar();
}

async function runDualModeSync() {
  if (!state.dataClient) return;
  if (els.btnDataSourcePill) els.btnDataSourcePill.disabled = true;
  try {
    const res = await state.dataClient.syncDataSource();
    state.dataMode = res.mode;
    state.bootstrapBundle = res.bundle;
    state.bootstrapFetchedAt = res.fetchedAt;
    updateDataSourcePill();
    renderReadinessSummary();
    if (state.activeTab === "readiness" && state.activeModuleId === null && els.nativeViewHost) {
      await mountNativeView("./modules/readiness/cockpitView.js", "readiness-cockpit");
    }
  } catch {
    state.dataMode = DATA_MODES.OFFLINE_CACHE;
    updateDataSourcePill();
  } finally {
    if (els.btnDataSourcePill) els.btnDataSourcePill.disabled = false;
  }
}

async function handlePushMobileSnapshot() {
  if (!state.dataClient || !els.btnPushMobileSnapshot) return;
  els.btnPushMobileSnapshot.disabled = true;
  const prevText = els.btnPushMobileSnapshot.textContent;
  els.btnPushMobileSnapshot.textContent = "⏳ Chiffrement…";
  try {
    const res = await state.dataClient.pushEncryptedMobileSnapshot(state.bootstrapBundle);
    els.btnPushMobileSnapshot.textContent = "✓ Snapshot chiffré";
    showHubToast(`Snapshot mobile chiffré poussé (${res.fileName}).`, "ok");
    setTimeout(() => {
      if (els.btnPushMobileSnapshot) els.btnPushMobileSnapshot.textContent = prevText;
    }, 2500);
  } catch (err) {
    const reason = err instanceof Error && err.message ? err.message : String(err);
    els.btnPushMobileSnapshot.textContent = "⚠ Échec Push";
    showHubToast(`Échec Push Snapshot Drive : ${reason}`, "error");
    setTimeout(() => {
      if (els.btnPushMobileSnapshot) els.btnPushMobileSnapshot.textContent = prevText;
    }, 3000);
  } finally {
    els.btnPushMobileSnapshot.disabled = false;
  }
}

function getModulesForTab(tabId) {
  return state.registry.modules.filter((m) => m.tab === tabId);
}

function renderBottomNav() {
  els.bottomNavInner.replaceChildren();
  for (const tab of state.registry.tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `tab-btn${state.activeTab === tab.id ? " is-active" : ""}`;
    btn.setAttribute("aria-current", state.activeTab === tab.id ? "page" : "false");

    const icon = document.createElement("span");
    icon.className = "tab-btn-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = tab.icon;

    const label = document.createElement("span");
    label.textContent = tab.label;

    btn.append(icon, label);
    btn.addEventListener("click", () => selectTab(tab.id));
    els.bottomNavInner.appendChild(btn);
  }
}

function renderSubnavPills() {
  els.subnavPills.replaceChildren();
  const modules = getModulesForTab(state.activeTab);

  const homePill = document.createElement("button");
  homePill.type = "button";
  homePill.className = `pill-btn${state.activeModuleId === null ? " is-active" : ""}`;
  homePill.textContent = state.activeTab === "readiness" ? "🏠 Accueil Readiness" : "📋 Vue d'ensemble";
  homePill.addEventListener("click", () => openDashboard());
  els.subnavPills.appendChild(homePill);

  for (const mod of modules) {
    const pill = document.createElement("button");
    pill.type = "button";
    const isActive = state.activeModuleId === mod.id;
    pill.className = `pill-btn${isActive ? " is-active" : ""}${!mod.enabled ? " is-planned" : ""}`;
    pill.textContent = `${mod.icon} ${mod.shortLabel}`;

    if (!mod.enabled) {
      const tag = document.createElement("span");
      tag.className = "pill-tag";
      tag.textContent = "Bientôt";
      pill.appendChild(tag);
    }

    pill.addEventListener("click", () => {
      if (mod.enabled && mod.nativeModule) {
        openModule(mod);
      } else {
        openDashboard();
      }
    });
    els.subnavPills.appendChild(pill);
  }
}

function renderTabModulesGrid() {
  const tab = state.registry.tabs.find((t) => t.id === state.activeTab);
  const modules = getModulesForTab(state.activeTab);
  const enabledCount = modules.filter((m) => m.enabled).length;

  els.readinessSummaryCard.hidden = state.activeTab !== "readiness";
  els.tabModulesHeading.textContent = tab ? `Modules — ${tab.label}` : "Modules";
  els.tabModulesMeta.textContent = `${enabledCount}/${modules.length} actif(s)`;
  els.tabModulesGrid.replaceChildren();

  for (const mod of modules) {
    const card = document.createElement("article");
    card.className = `module-card${mod.enabled ? "" : " is-planned"}`;

    const head = document.createElement("div");
    head.className = "module-card-head";

    const h3 = document.createElement("h3");
    h3.className = "module-card-title";
    h3.textContent = `${mod.icon} ${mod.name}`;

    const badge = document.createElement("span");
    badge.className = `wave-badge${mod.enabled ? "" : " is-planned"}`;
    badge.textContent = mod.enabled ? (mod.domain || "Actif") : "Planifié";

    head.append(h3, badge);

    const desc = document.createElement("p");
    desc.className = "module-card-desc";
    desc.textContent = mod.description;

    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    if (mod.enabled && mod.nativeModule) {
      actionBtn.className = "btn btn-primary btn-sm";
      actionBtn.textContent = "Ouvrir le module";
      actionBtn.addEventListener("click", () => openModule(mod));
    } else {
      actionBtn.className = "btn btn-sm";
      actionBtn.disabled = true;
      actionBtn.textContent = "Bientôt disponible";
    }

    card.append(head, desc, actionBtn);
    els.tabModulesGrid.appendChild(card);
  }
}

function updateHeaderForCurrentView() {
  const tab = state.registry.tabs.find((t) => t.id === state.activeTab);
  if (state.activeModuleId) {
    const mod = state.registry.modules.find((m) => m.id === state.activeModuleId);
    if (mod) {
      els.title.textContent = `${mod.icon} ${mod.name}`;
      els.subtitle.textContent = mod.description;
      return;
    }
  }
  els.title.textContent =
    state.activeTab === "readiness"
      ? "Sport Hub — Accueil Readiness"
      : `Sport Hub — ${tab ? tab.label : ""}`;
  els.subtitle.textContent = tab ? tab.description : "";
}

function syncHash() {
  const querySuffix = state.activeModuleId && state.activeQuery ? `?${state.activeQuery}` : "";
  const nextHash = state.activeModuleId
    ? `#${state.activeTab}/${state.activeModuleId}${querySuffix}`
    : `#${state.activeTab}`;
  if (window.location.hash !== nextHash) {
    window.history.replaceState(null, "", nextHash);
  }
}

function unmountActiveNativeView() {
  state.nativeMountSeq += 1;
  if (typeof document !== "undefined" && document.body?.classList) {
    document.body.classList.remove("hub-focus-mode");
  }
  if (state.activeNativeModule && typeof state.activeNativeModule.unmount === "function") {
    try {
      state.activeNativeModule.unmount();
    } catch {
      // Nettoyage best-effort
    }
  }
  state.activeNativeModule = null;
  if (els.nativeViewHost) {
    els.nativeViewHost.hidden = true;
    delete els.nativeViewHost.dataset.view;
  }
}

function buildNativeViewContext() {
  return {
    bridge: state.bridge,
    dataClient: state.dataClient,
    sessionPlayer: state.sessionPlayer,
    queryString: state.activeQuery,
    getBundle: () => state.bootstrapBundle,
    getDataMode: () => state.dataMode,
    getFetchedAt: () => state.bootstrapFetchedAt,
    openSettings: () => openSettingsModal(),
    setFocusMode: (active) => {
      if (typeof document !== "undefined" && document.body?.classList) {
        document.body.classList.toggle("hub-focus-mode", Boolean(active));
      }
    },
    openModuleById: (modId, query = "") => {
      const target = state.registry.modules.find((m) => m.id === modId && m.enabled);
      if (target) openModule(target, { queryString: query });
    },
    onReadinessUpdated: () => {
      state.bridge?.notifyLedgerUpdated({ updatedBy: "native" });
      renderReadinessSummary();
    },
  };
}

function renderNativeLoadError(viewId, err) {
  if (!els.nativeViewHost) return;
  const card = document.createElement("article");
  card.className = "section-card";
  const title = document.createElement("h2");
  title.className = "section-title";
  title.textContent = `Erreur de chargement du module (${viewId})`;
  const msg = document.createElement("p");
  msg.className = "section-meta";
  msg.textContent = err instanceof Error && err.message ? err.message : String(err);
  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "btn btn-primary btn-sm";
  backBtn.textContent = "Retour à l'accueil";
  backBtn.addEventListener("click", () => openDashboard());
  card.append(title, msg, backBtn);
  els.nativeViewHost.replaceChildren(card);
  els.nativeViewHost.hidden = false;
  els.dashboardView.hidden = true;
}

async function mountNativeView(moduleSpecifier, viewId) {
  if (!els.nativeViewHost) return;
  state.nativeMountSeq += 1;
  const seq = state.nativeMountSeq;

  try {
    const mod = await import(moduleSpecifier);
    if (seq !== state.nativeMountSeq) return;

    if (state.activeNativeModule && typeof state.activeNativeModule.unmount === "function") {
      try {
        state.activeNativeModule.unmount();
      } catch {
        // Nettoyage best-effort
      }
    }
    state.activeNativeModule = mod;
    els.dashboardView.hidden = true;
    els.nativeViewHost.hidden = false;
    els.nativeViewHost.dataset.view = viewId;

    if (typeof mod.mount === "function") {
      await mod.mount(els.nativeViewHost, buildNativeViewContext());
    }
  } catch (err) {
    console.error(`[SportHub] Erreur chargement/montage vue "${viewId}" (${moduleSpecifier}):`, err);
    if (seq === state.nativeMountSeq) {
      renderNativeLoadError(viewId, err);
    }
    throw err;
  }
}

function openDashboard() {
  state.activeModuleId = null;
  state.activeQuery = "";
  renderSubnavPills();
  updateHeaderForCurrentView();
  syncHash();

  if (state.activeTab === "readiness" && els.nativeViewHost) {
    mountNativeView("./modules/readiness/cockpitView.js", "readiness-cockpit").catch((err) => {
      showHubToast(`Erreur Cockpit : ${err instanceof Error ? err.message : String(err)}`, "error");
      unmountActiveNativeView();
      els.dashboardView.hidden = false;
      renderReadinessSummary();
      renderTabModulesGrid();
    });
    return;
  }

  unmountActiveNativeView();
  els.dashboardView.hidden = false;
  renderReadinessSummary();
  renderTabModulesGrid();
}

function openModule(mod, { queryString = "" } = {}) {
  const safeQuery = sanitizeHashQuery(queryString);
  if (
    mod.kind === "native" &&
    typeof mod.nativeModule === "string" &&
    isSafeNativeModuleSpecifier(mod.nativeModule)
  ) {
    state.activeTab = mod.tab;
    state.activeModuleId = mod.id;
    state.activeQuery = safeQuery;
    renderBottomNav();
    renderSubnavPills();
    updateHeaderForCurrentView();
    syncHash();
    mountNativeView(mod.nativeModule, mod.id).catch((err) => {
      const reason = err instanceof Error && err.message ? err.message : String(err);
      showHubToast(`Impossible d'ouvrir ${mod.name} : ${reason}`, "error");
      renderNativeLoadError(mod.id, err);
    });
    return;
  }
  selectTab(mod.tab);
}

function selectTab(tabId) {
  if (!state.registry.tabs.some((t) => t.id === tabId)) return;
  state.activeTab = tabId;
  renderBottomNav();
  openDashboard();
}

function populateVaultForm(vault) {
  els.vaultForm.elements.INTERVALS_ATHLETE_ID.value = String(vault.INTERVALS_ATHLETE_ID ?? "");
  els.vaultForm.elements.INTERVALS_API_KEY.value = String(vault.INTERVALS_API_KEY ?? "");
  els.vaultForm.elements.GEMINI_API_KEY.value = String(vault.GEMINI_API_KEY ?? "");
  els.vaultForm.elements.LLM_MODEL.value = String(vault.LLM_MODEL ?? "");
  els.vaultForm.elements.DRIVE_WEBHOOK_URL.value = String(vault.DRIVE_WEBHOOK_URL ?? "");
  els.vaultForm.elements.DRIVE_WEBHOOK_SECRET.value = String(vault.DRIVE_WEBHOOK_SECRET ?? "");
  if (els.vaultForm.elements.sportCoreUrl) {
    els.vaultForm.elements.sportCoreUrl.value = String(vault.sportCoreUrl ?? "");
  }
  if (els.vaultForm.elements.sportCoreToken) {
    els.vaultForm.elements.sportCoreToken.value = String(vault.sportCoreToken ?? "");
  }
  if (els.vaultForm.elements.syncPassphrase) {
    els.vaultForm.elements.syncPassphrase.value = String(vault.syncPassphrase ?? "");
  }
}

const secretRevealTimers = new Map();

function resetAllSecretReveals() {
  for (const timer of secretRevealTimers.values()) {
    clearTimeout(timer);
  }
  secretRevealTimers.clear();
  if (!els.vaultForm) return;
  for (const input of els.vaultForm.querySelectorAll(".secret-mask.is-revealed")) {
    input.classList.remove("is-revealed");
  }
  for (const btn of els.vaultForm.querySelectorAll("[data-toggle-secret]")) {
    btn.setAttribute("aria-pressed", "false");
  }
}

function toggleTemporarySecretReveal(btn) {
  const targetId = btn.getAttribute("data-toggle-secret");
  if (!targetId) return;
  const input = document.getElementById(targetId);
  if (!input) return;

  const isCurrentlyRevealed = input.classList.contains("is-revealed");
  const existingTimer = secretRevealTimers.get(targetId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    secretRevealTimers.delete(targetId);
  }

  if (isCurrentlyRevealed) {
    input.classList.remove("is-revealed");
    btn.setAttribute("aria-pressed", "false");
    return;
  }

  input.classList.add("is-revealed");
  btn.setAttribute("aria-pressed", "true");
  const timer = setTimeout(() => {
    input.classList.remove("is-revealed");
    btn.setAttribute("aria-pressed", "false");
    secretRevealTimers.delete(targetId);
  }, 10_000);
  secretRevealTimers.set(targetId, timer);
}

function renderLlmModelOptions(models) {
  if (!els.vLlmModelList) return;
  const options = models.map((m) => {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.label = m.displayName && m.displayName !== m.id ? `${m.id} (${m.displayName})` : m.id;
    return opt;
  });
  els.vLlmModelList.replaceChildren(...options);
}

async function refreshLlmModels({ forceRefresh = false, showFeedback = false } = {}) {
  const vault = loadVault();
  const keyInputVal = String(els.vaultForm?.elements?.GEMINI_API_KEY?.value ?? "").trim();
  const apiKey = keyInputVal || String(vault.GEMINI_API_KEY ?? "").trim();
  if (els.btnRefreshModels) els.btnRefreshModels.disabled = true;
  try {
    const models = await fetchLiveGeminiModels(apiKey, { forceRefresh });
    renderLlmModelOptions(models);
    const modelInput = els.vaultForm?.elements?.LLM_MODEL;
    if (modelInput) {
      const preferred = selectPreferredGeminiModel(models, modelInput.value);
      if (modelInput.value.trim() !== preferred) {
        modelInput.value = preferred;
      }
      if (forceRefresh && !models.some((m) => m.id === vault.LLM_MODEL) && preferred !== vault.LLM_MODEL) {
        saveVault({ LLM_MODEL: preferred });
        state.bridge?.notifyVaultUpdated({ updatedBy: "shell" });
      }
    }
    if (showFeedback && els.vaultFeedback) {
      delete els.vaultFeedback.dataset.tone;
      els.vaultFeedback.textContent = apiKey
        ? `Modèles Gemini actualisés (${models.length} disponibles).`
        : "Clé Gemini absente — liste de secours chargée.";
    }
  } finally {
    if (els.btnRefreshModels) els.btnRefreshModels.disabled = false;
  }
}

function openSettingsModal({ focusToken = false, message = "" } = {}) {
  populateVaultForm(loadVault());
  if (els.chkIncludeApiKeys) {
    els.chkIncludeApiKeys.checked = false;
  }
  if (message) {
    els.vaultFeedback.textContent = message;
    els.vaultFeedback.dataset.tone = "warn";
  } else {
    els.vaultFeedback.textContent = "";
    delete els.vaultFeedback.dataset.tone;
  }
  els.settingsBackdrop.hidden = false;
  if (focusToken && els.vaultForm?.elements?.sportCoreToken) {
    const tokenInput = els.vaultForm.elements.sportCoreToken;
    const parentDetails = tokenInput.closest?.("details");
    if (parentDetails) {
      parentDetails.open = true;
    }
    setTimeout(() => {
      try {
        tokenInput.focus();
        tokenInput.scrollIntoView?.({ block: "center", behavior: "smooth" });
      } catch {
        // ignore
      }
    }, 50);
  }
  refreshLlmModels({ forceRefresh: false, showFeedback: false }).catch(() => {});
}

function closeSettingsModal() {
  resetAllSecretReveals();
  els.settingsBackdrop.hidden = true;
}

function handleVaultSubmit(event) {
  event.preventDefault();
  const fd = new FormData(els.vaultForm);
  const driveUrl = String(fd.get("DRIVE_WEBHOOK_URL") ?? "").trim();
  if (driveUrl) {
    const check = validateDriveWebhookUrl(driveUrl, { requireAppsScript: false });
    if (!check.valid) {
      els.vaultFeedback.dataset.tone = "error";
      els.vaultFeedback.textContent = check.error ?? "URL Webhook invalide.";
      return;
    }
  }

  const rawModel = String(fd.get("LLM_MODEL") ?? "").trim();
  const llmModel = rawModel || selectPreferredGeminiModel([], "");

  saveVault({
    INTERVALS_ATHLETE_ID: String(fd.get("INTERVALS_ATHLETE_ID") ?? "").trim(),
    INTERVALS_API_KEY: String(fd.get("INTERVALS_API_KEY") ?? "").trim(),
    GEMINI_API_KEY: String(fd.get("GEMINI_API_KEY") ?? "").trim(),
    LLM_MODEL: llmModel,
    DRIVE_WEBHOOK_URL: driveUrl,
    DRIVE_WEBHOOK_SECRET: String(fd.get("DRIVE_WEBHOOK_SECRET") ?? "").trim(),
    sportCoreUrl: String(fd.get("sportCoreUrl") ?? "").trim(),
    sportCoreToken: String(fd.get("sportCoreToken") ?? "").trim(),
    syncPassphrase: String(fd.get("syncPassphrase") ?? "").trim(),
  });
  resetAllSecretReveals();

  state.bridge?.notifyVaultUpdated({ updatedBy: "shell" });
  updateStatusPill();
  runDualModeSync().catch(() => {});
  delete els.vaultFeedback.dataset.tone;
  els.vaultFeedback.textContent = "Coffre-fort enregistré et synchronisé.";
}

function handleExportBackup() {
  const includeApiKeys = Boolean(els.chkIncludeApiKeys?.checked);
  const json = exportMigrationBackupJson({ includeApiKeys });
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const dateTag = new Date().toISOString().slice(0, 10);
  const link = document.createElement("a");
  link.href = url;
  link.download = includeApiKeys
    ? `sport-hub-backup-full-${dateTag}.json`
    : `sport-hub-backup-public-${dateTag}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);

  delete els.vaultFeedback.dataset.tone;
  els.vaultFeedback.textContent = includeApiKeys
    ? "Sauvegarde JSON exportée (clés API incluses)."
    : "Sauvegarde JSON exportée (clés API omises).";
}

function handleImportBackupClick() {
  if (!els.importBackupInput) return;
  els.importBackupInput.value = "";
  els.importBackupInput.click();
}

async function handleImportBackupFile(event) {
  const file = event.target?.files?.[0];
  if (!file) return;
  try {
    const jsonText = stripBom(await file.text());
    const res = importMigrationBackup(jsonText, { bridge: state.bridge });
    populateVaultForm(loadVault());
    updateStatusPill();
    renderReadinessSummary();
    delete els.vaultFeedback.dataset.tone;
    const restored = [];
    if (res.vaultImported) restored.push("Coffre-fort");
    if (res.ledgerImported) restored.push("Registre");
    els.vaultFeedback.textContent = `Sauvegarde JSON importée (${restored.join(" + ")}) et synchronisée.`;
  } catch (err) {
    els.vaultFeedback.dataset.tone = "error";
    els.vaultFeedback.textContent =
      err instanceof Error ? err.message : "Échec de l'import JSON.";
  } finally {
    if (els.importBackupInput) {
      els.importBackupInput.value = "";
    }
  }
}

const applyInitialHash = createHashChangeHandler({
  getRegistry: () => state.registry,
  onModule: (mod, opts) => openModule(mod, opts),
  onTab: (tabId) => selectTab(tabId),
});

function bindEvents() {
  els.btnOpenSettings.addEventListener("click", () => openSettingsModal());
  els.btnOpenCoachDrawer?.addEventListener("click", () => {
    state.coachDrawer?.toggle();
  });
  els.btnDataSourcePill?.addEventListener("click", () => {
    if (state.dataMode === DATA_MODES.TOKEN_REQUIRED) {
      openSettingsModal({
        focusToken: true,
        message:
          "Serveur SportCore PC détecté. Renseignez votre Token SportCore (X-SportCore-Token) puis enregistrez pour activer 🟢 Lakehouse PC.",
      });
      return;
    }
    runDualModeSync().catch(() => {});
  });
  els.btnSyncLakehouse?.addEventListener("click", () => {
    handleTriggerLakehouseSync().catch(() => {});
  });
  els.btnPushMobileSnapshot?.addEventListener("click", () => {
    handlePushMobileSnapshot().catch(() => {});
  });
  els.btnCloseSettings.addEventListener("click", closeSettingsModal);
  els.btnCancelSettings.addEventListener("click", closeSettingsModal);
  els.btnRefreshModels?.addEventListener("click", () => {
    refreshLlmModels({ forceRefresh: true, showFeedback: true }).catch(() => {});
  });
  els.btnExportBackup.addEventListener("click", handleExportBackup);
  els.btnImportBackup.addEventListener("click", handleImportBackupClick);
  els.importBackupInput.addEventListener("change", handleImportBackupFile);
  els.vaultForm.addEventListener("submit", handleVaultSubmit);
  els.vaultForm.addEventListener("click", (ev) => {
    const toggleBtn =
      ev.target instanceof Element ? ev.target.closest("[data-toggle-secret]") : null;
    if (toggleBtn) {
      toggleTemporarySecretReveal(toggleBtn);
    }
  });
  els.settingsBackdrop.addEventListener("click", (ev) => {
    if (ev.target === els.settingsBackdrop) closeSettingsModal();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (!els.settingsBackdrop.hidden) closeSettingsModal();
      if (state.coachDrawer?.isOpen()) state.coachDrawer.close();
    }
  });
  window.addEventListener("online", updateStatusPill);
  window.addEventListener("offline", updateStatusPill);
  window.addEventListener("hashchange", applyInitialHash);
}

async function bootstrap() {
  initDomRefs();
  registerRootServiceWorker();
  bindEvents();
  migrateLegacyStorage().catch(() => {});

  state.bridge = createHubBridge({ source: "shell" });
  state.dataClient = createDataClient({ bridge: state.bridge });
  state.sessionPlayer = getSessionPlayer();
  if (els.sessionMiniBar) {
    state.sessionPlayer.mountMiniBar(els.sessionMiniBar, {
      onOpenModule: (modId) => {
        const target = state.registry.modules.find((m) => m.id === modId && m.enabled);
        if (target) openModule(target);
      },
    });
  }
  state.coachDrawer = createCoachDrawer({
    getContext: () => ({
      moduleId: state.activeModuleId,
      tabId: state.activeTab,
      bundle: state.bootstrapBundle,
    }),
  });
  state.bridge.subscribe((msg) => {
    if (msg.type === HUB_EVENTS.LEDGER_UPDATED || msg.type === HUB_EVENTS.SNAPSHOT_UPDATED) {
      renderReadinessSummary();
      // Ne pas re-monter cockpitView.mount() ici : cockpitView écoute déjà le bridge
      // et préserve l'onglet de tendance actif ainsi que l'étape du check-in.
    } else if (msg.type === HUB_EVENTS.VAULT_UPDATED) {
      updateStatusPill();
      updateDataSourcePill();
    }
  });

  const resp = await fetch("./config/modules.registry.json");
  if (!resp.ok) {
    throw new Error(`Impossible de charger modules.registry.json (${resp.status})`);
  }
  state.registry = await resp.json();

  updateStatusPill();
  updateDataSourcePill();
  renderBottomNav();
  applyInitialHash();
  runDualModeSync().catch(() => {});
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  bootstrap();
}
