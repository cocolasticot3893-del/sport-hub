/**
 * Contrôleur principal de l'App Shell Sport Hub (Vanilla JS ES Modules).
 * Sécurité : aucune utilisation de `innerHTML` (exclusivement `textContent` et DOM API).
 */

import { loadVault, saveVault } from "./shared/vault.js";
import { exportMigrationBackupJson, importMigrationBackup } from "./shared/migration.js";
import { validateDriveWebhookUrl } from "./shared/driveSync.js";
import { readEcosystemLedger } from "./shared/ecosystemLedger.js";
import { createHubBridge, HUB_EVENTS } from "./shared/hubBridge.js";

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

const state = {
  registry: { tabs: [], modules: [] },
  activeTab: "readiness",
  activeModuleId: null,
  bridge: null,
};

const els = {
  title: document.getElementById("hubActiveTitle"),
  subtitle: document.getElementById("hubActiveSubtitle"),
  statusPill: document.getElementById("hubStatusPill"),
  statusText: document.getElementById("hubStatusText"),
  subnavPills: document.getElementById("subnavPills"),
  dashboardView: document.getElementById("dashboardView"),
  readinessSummaryCard: document.getElementById("readinessSummaryCard"),
  readinessFlagsGrid: document.getElementById("readinessFlagsGrid"),
  ledgerUpdatedAt: document.getElementById("ledgerUpdatedAt"),
  tabModulesHeading: document.getElementById("tabModulesHeading"),
  tabModulesMeta: document.getElementById("tabModulesMeta"),
  tabModulesGrid: document.getElementById("tabModulesGrid"),
  moduleStage: document.getElementById("moduleStage"),
  moduleFrame: document.getElementById("moduleFrame"),
  bottomNavInner: document.getElementById("bottomNavInner"),
  settingsBackdrop: document.getElementById("settingsBackdrop"),
  vaultForm: document.getElementById("vaultForm"),
  vaultFeedback: document.getElementById("vaultFeedback"),
  btnOpenSettings: document.getElementById("btnOpenSettings"),
  btnCloseSettings: document.getElementById("btnCloseSettings"),
  btnCancelSettings: document.getElementById("btnCancelSettings"),
  chkIncludeApiKeys: document.getElementById("chkIncludeApiKeys"),
  btnExportBackup: document.getElementById("btnExportBackup"),
  btnImportBackup: document.getElementById("btnImportBackup"),
  importBackupInput: document.getElementById("importBackupInput"),
};

function registerRootServiceWorker() {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
}

function updateStatusPill() {
  if (!navigator.onLine) {
    els.statusPill.dataset.state = "offline";
    els.statusText.textContent = "Hors-ligne";
    return;
  }
  const vault = loadVault();
  const hasIntervals = Boolean(vault.INTERVALS_API_KEY && vault.INTERVALS_ATHLETE_ID && vault.INTERVALS_ATHLETE_ID !== "0");
  const hasGemini = Boolean(vault.GEMINI_API_KEY);
  if (hasIntervals && hasGemini) {
    els.statusPill.dataset.state = "ok";
    els.statusText.textContent = "Coffre-fort prêt";
  } else if (hasIntervals || hasGemini) {
    els.statusPill.dataset.state = "warn";
    els.statusText.textContent = "Coffre-fort partiel";
  } else {
    els.statusPill.dataset.state = "warn";
    els.statusText.textContent = "Coffre-fort à configurer";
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

function renderReadinessSummary() {
  const ledger = readEcosystemLedger();
  const flags = ledger.readinessFlags;
  els.ledgerUpdatedAt.textContent = formatIsoShort(flags.updatedAt);
  els.readinessFlagsGrid.replaceChildren();

  for (const axis of ["sna", "snc", "tendon"]) {
    const meta = FLAG_META[axis];
    const flagVal = flags[axis];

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
    hint.textContent = meta.hint;

    card.append(lbl, badge, hint);
    els.readinessFlagsGrid.appendChild(card);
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
      tag.textContent = mod.wave;
      pill.appendChild(tag);
    }

    pill.addEventListener("click", () => {
      if (mod.enabled && mod.entry) {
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
    badge.textContent = mod.enabled ? mod.wave : `Migration ${mod.wave}`;

    head.append(h3, badge);

    const desc = document.createElement("p");
    desc.className = "module-card-desc";
    desc.textContent = mod.description;

    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    if (mod.enabled && mod.entry) {
      actionBtn.className = "btn btn-primary btn-sm";
      actionBtn.textContent = "Ouvrir le module";
      actionBtn.addEventListener("click", () => openModule(mod));
    } else {
      actionBtn.className = "btn btn-sm";
      actionBtn.disabled = true;
      actionBtn.textContent = `Planifié (${mod.wave})`;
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
  const nextHash = state.activeModuleId
    ? `#${state.activeTab}/${state.activeModuleId}`
    : `#${state.activeTab}`;
  if (window.location.hash !== nextHash) {
    window.history.replaceState(null, "", nextHash);
  }
}

function openDashboard() {
  state.activeModuleId = null;
  els.moduleStage.hidden = true;
  els.dashboardView.hidden = false;
  renderReadinessSummary();
  renderTabModulesGrid();
  renderSubnavPills();
  updateHeaderForCurrentView();
  syncHash();
}

function openModule(mod) {
  state.activeTab = mod.tab;
  state.activeModuleId = mod.id;
  els.dashboardView.hidden = true;
  els.moduleStage.hidden = false;
  els.moduleFrame.title = mod.name;
  if (els.moduleFrame.getAttribute("src") !== mod.entry) {
    els.moduleFrame.setAttribute("src", mod.entry);
  }
  renderBottomNav();
  renderSubnavPills();
  updateHeaderForCurrentView();
  syncHash();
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
}

function openSettingsModal() {
  populateVaultForm(loadVault());
  if (els.chkIncludeApiKeys) {
    els.chkIncludeApiKeys.checked = false;
  }
  els.vaultFeedback.textContent = "";
  delete els.vaultFeedback.dataset.tone;
  els.settingsBackdrop.hidden = false;
}

function closeSettingsModal() {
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

  saveVault({
    INTERVALS_ATHLETE_ID: String(fd.get("INTERVALS_ATHLETE_ID") ?? "").trim(),
    INTERVALS_API_KEY: String(fd.get("INTERVALS_API_KEY") ?? "").trim(),
    GEMINI_API_KEY: String(fd.get("GEMINI_API_KEY") ?? "").trim(),
    LLM_MODEL: String(fd.get("LLM_MODEL") ?? "").trim(),
    DRIVE_WEBHOOK_URL: driveUrl,
    DRIVE_WEBHOOK_SECRET: String(fd.get("DRIVE_WEBHOOK_SECRET") ?? "").trim(),
  });

  state.bridge?.notifyVaultUpdated({ updatedBy: "shell" });
  updateStatusPill();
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
    const jsonText = await file.text();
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

function applyInitialHash() {
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw) {
    selectTab("readiness");
    return;
  }
  const [tabId, modId] = raw.split("/");
  if (modId) {
    const mod = state.registry.modules.find((m) => m.id === modId && m.enabled && m.entry);
    if (mod) {
      openModule(mod);
      return;
    }
  }
  if (state.registry.tabs.some((t) => t.id === tabId)) {
    selectTab(tabId);
    return;
  }
  selectTab("readiness");
}

function bindEvents() {
  els.btnOpenSettings.addEventListener("click", openSettingsModal);
  els.btnCloseSettings.addEventListener("click", closeSettingsModal);
  els.btnCancelSettings.addEventListener("click", closeSettingsModal);
  els.btnExportBackup.addEventListener("click", handleExportBackup);
  els.btnImportBackup.addEventListener("click", handleImportBackupClick);
  els.importBackupInput.addEventListener("change", handleImportBackupFile);
  els.vaultForm.addEventListener("submit", handleVaultSubmit);
  els.settingsBackdrop.addEventListener("click", (ev) => {
    if (ev.target === els.settingsBackdrop) closeSettingsModal();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !els.settingsBackdrop.hidden) closeSettingsModal();
  });
  window.addEventListener("online", updateStatusPill);
  window.addEventListener("offline", updateStatusPill);
  window.addEventListener("hashchange", applyInitialHash);
}

async function bootstrap() {
  registerRootServiceWorker();
  bindEvents();

  state.bridge = createHubBridge({ source: "shell" });
  state.bridge.subscribe((msg) => {
    if (msg.type === HUB_EVENTS.LEDGER_UPDATED) {
      renderReadinessSummary();
    } else if (msg.type === HUB_EVENTS.VAULT_UPDATED) {
      updateStatusPill();
    }
  });

  const resp = await fetch("./config/modules.registry.json");
  if (!resp.ok) {
    throw new Error(`Impossible de charger modules.registry.json (${resp.status})`);
  }
  state.registry = await resp.json();

  updateStatusPill();
  renderBottomNav();
  applyInitialHash();
}

bootstrap();
