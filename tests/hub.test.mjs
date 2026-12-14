import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  HUB_CHANNEL_NAME,
  HUB_EVENTS,
  createBridgeMessage,
  isHubBridgeMessage,
  createHubBridge,
} from "../shared/hubBridge.js";
import {
  ECOSYSTEM_LEDGER_KEY,
  INTERFERENCE_WINDOWS_H,
  readEcosystemLedger,
  updateReadinessFlags,
  recordInterferenceEvent,
  getActiveInterferenceLocks,
} from "../shared/ecosystemLedger.js";
import {
  VAULT_KEY,
  FLAT_KEYS,
  DEFAULT_VAULT,
  createVault,
  filterAndRankGeminiModels,
} from "../shared/vault.js";
import {
  h,
  clearEl,
  stripBom,
  safeJsonParse,
  createMinimalDocument,
} from "../shared/dom.js";
import {
  CRYPTO_ENVELOPE_VERSION,
  PBKDF2_ITERATIONS,
  isEncryptedEnvelope,
  encryptJsonPayload,
  decryptJsonPayload,
} from "../shared/cryptoSync.js";
import {
  SPORT_HUB_DB_NAME,
  SPORT_HUB_STORES,
  createSportHubDb,
  migrateLegacyStorage,
  saveGlycoStateWithQuotaGuard,
  loadGlycoStateAsync,
} from "../shared/db.js";
import {
  requestAiCoach,
  validateAgainstResponseSchema,
} from "../shared/aiCoach.js";
import {
  DATA_MODES,
  createDataClient,
} from "../shared/dataClient.js";
import { createCoachDrawer } from "../shared/coachDrawer.js";
import * as handgripView from "../modules/readiness/handgrip/view.js";
import * as wbltView from "../modules/readiness/wblt-ankle/view.js";
import * as neuroView from "../modules/readiness/neuro-readiness/view.js";
import * as cmjView from "../modules/readiness/cmj/view.js";
import * as bilanSoirView from "../modules/readiness/bilan-soir/view.js";
import * as cockpitView from "../modules/readiness/cockpitView.js";
import {
  resolveIntervalsCredentials,
  commitReadinessMeasurement,
  formatReadinessFeedback,
} from "../modules/readiness/readinessSync.js";
import { createSessionPlayer, PLAYER_STATUS } from "../shared/sessionPlayer.js";
import * as tabataView from "../modules/seances/tabatapro/view.js";
import * as t6t7View from "../modules/seances/reset-t6t7/view.js";
import * as webbreathView from "../modules/seances/webbreath/view.js";
import * as webmentalView from "../modules/seances/webmental/view.js";
import * as webrecoveryView from "../modules/seances/webrecovery/view.js";
import * as webstrengthView from "../modules/seances/webstrength/view.js";
import {
  MIGRATION_SCHEMA_VERSION,
  exportMigrationBackupJson,
  importMigrationBackup,
} from "../shared/migration.js";
import {
  parseHashRoute,
  sanitizeHashQuery,
  isSafeNativeModuleSpecifier,
  resolveHashRoute,
  createHashChangeHandler,
} from "../app.js";
import { decimateLTTB, mountLineChart } from "../shared/chartCanvas.js";
import { computeLocalDailyAdaptation } from "../shared/adaptationEngine.js";
import * as physioView from "../modules/pilotage/physio-telemetry/view.js";
import * as glycoView from "../modules/pilotage/glycolab30/view.js";
import * as plannerView from "../modules/pilotage/webplanner/view.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HUB_ROOT = path.resolve(__dirname, "..");

function readUtf8(relPath) {
  return fs.readFileSync(path.join(HUB_ROOT, relPath), "utf8");
}

function existsRel(relPath) {
  const clean = relPath.replace(/^\.\//, "");
  return fs.existsSync(path.join(HUB_ROOT, clean));
}

describe("manifest.json — PWA installable", () => {
  it("est un JSON valide avec display=standalone et icônes présentes", () => {
    const manifest = JSON.parse(readUtf8("manifest.json"));
    assert.equal(manifest.display, "standalone");
    assert.ok(typeof manifest.name === "string" && manifest.name.length > 0);
    assert.ok(typeof manifest.short_name === "string" && manifest.short_name.length > 0);
    assert.ok(existsRel(manifest.start_url), `start_url introuvable: ${manifest.start_url}`);
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);
    for (const icon of manifest.icons) {
      assert.ok(existsRel(icon.src), `Icône manquante: ${icon.src}`);
    }
  });
});

describe("config/modules.registry.json — registre des 14 modules", () => {
  const registry = JSON.parse(readUtf8("config/modules.registry.json"));

  it("déclare exactement 3 onglets et 14 modules, tous actifs (0 planifié)", () => {
    const tabIds = registry.tabs.map((t) => t.id);
    assert.deepEqual(tabIds, ["readiness", "seances", "pilotage"]);
    assert.equal(registry.modules.length, 14);

    const enabled = registry.modules.filter((m) => m.enabled === true);
    const planned = registry.modules.filter((m) => m.enabled === false);
    assert.equal(enabled.length, 14);
    assert.equal(planned.length, 0);
    assert.deepEqual(
      enabled.map((m) => m.id).sort(),
      [
        "bilan-soir",
        "cmj",
        "glycolab30",
        "handgrip",
        "neuro-readiness",
        "physio-telemetry",
        "reset-t6t7",
        "tabatapro",
        "wblt-ankle",
        "webbreath",
        "webmental",
        "webplanner",
        "webrecovery",
        "webstrength",
      ]
    );
    const glyco = enabled.find((m) => m.id === "glycolab30");
    assert.ok(glyco, "Module glycolab30 manquant");
    assert.equal(glyco.tab, "pilotage");
    assert.equal(glyco.kind, "native");
    assert.equal(glyco.nativeModule, "./modules/pilotage/glycolab30/view.js");
    assert.deepEqual(planned, []);
  });

  it("référence des fichiers natifs existants pour tous les modules actifs et aucun SW individuel", () => {
    for (const mod of registry.modules) {
      assert.ok(
        registry.tabs.some((t) => t.id === mod.tab),
        `Onglet inconnu pour ${mod.id}: ${mod.tab}`
      );
      if (mod.enabled) {
        assert.equal(mod.kind, "native", `${mod.id} doit être natif (0 iframe)`);
        assert.equal(mod.entry, undefined, `${mod.id} ne doit plus exposer de champ entry mort`);
        assert.ok(typeof mod.nativeModule === "string" && mod.nativeModule.length > 0);
        assert.ok(existsRel(mod.nativeModule), `Module natif manquant pour ${mod.id}: ${mod.nativeModule}`);
      }
    }
  });
});

describe("sw.js & garde-fous Qualité/Sécurité", () => {
  it("aucun fichier des 13 modules n'appelle serviceWorker.register", () => {
    const registry = JSON.parse(readUtf8("config/modules.registry.json"));
    const walk = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) return walk(full);
        return /\.(js|mjs|html)$/.test(e.name) ? [full] : [];
      });
    for (const mod of registry.modules) {
      const dir = path.dirname(path.join(HUB_ROOT, mod.nativeModule.replace(/^\.\//, "")));
      for (const file of walk(dir)) {
        const src = fs.readFileSync(file, "utf8");
        assert.equal(
          /serviceWorker\s*\.\s*register\s*\(/.test(src),
          false,
          `${path.relative(HUB_ROOT, file)} ne doit pas enregistrer de SW`
        );
      }
    }
  });

  const swSource = readUtf8("sw.js");

  it("contient skipWaiting(), clients.claim() et caches.delete()", () => {
    assert.match(swSource, /skipWaiting\s*\(\s*\)/);
    assert.match(swSource, /clients\.claim\s*\(\s*\)/);
    assert.match(swSource, /caches\.delete\s*\(/);
  });

  it("utilise CACHE_VERSION sport-hub-v26 stratifié en 2 paliers (< 260 Ko Palier 0) et couvre 100 % des assets runtime", () => {
    assert.match(swSource, /const\s+CACHE_VERSION\s*=\s*"sport-hub-v26"\s*;/);
    const t0Match = swSource.match(/const\s+TIER0_ASSETS\s*=\s*\[([\s\S]*?)\];/);
    const t1Match = swSource.match(/const\s+TIER1_ASSETS\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(t0Match, "TIER0_ASSETS introuvable dans sw.js");
    assert.ok(t1Match, "TIER1_ASSETS introuvable dans sw.js");

    const tier0 = [...t0Match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const tier1 = [...t1Match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const entries = [...tier0, ...tier1];

    // Palier 0 bloquant à install < 260 Ko
    assert.match(swSource, /cache\.addAll\s*\(\s*TIER0_ASSETS\s*\)/);
    let tier0Bytes = 0;
    for (const asset of tier0) {
      if (asset === "./") continue;
      assert.ok(existsRel(asset), `Asset SW Palier 0 introuvable: ${asset}`);
      tier0Bytes += fs.statSync(path.join(HUB_ROOT, asset.replace(/^\.\//, ""))).size;
    }
    assert.ok(
      tier0Bytes < 260 * 1024,
      `Palier 0 trop lourd (${tier0Bytes} octets >= ${260 * 1024})`
    );

    // 100 % des fichiers runtime sur disque (racine, shared/, config/, modules/) couverts
    const walkRuntime = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        if (e.name === ".git" || e.name === "tests") return [];
        const full = path.join(dir, e.name);
        if (e.isDirectory()) return walkRuntime(full);
        if ([".gitignore", "justfile", "sw.js"].includes(e.name)) return [];
        if (e.name.endsWith(".md")) return [];
        const relPosix = "./" + path.relative(HUB_ROOT, full).split(path.sep).join("/");
        return [relPosix];
      });

    const diskRuntimeFiles = walkRuntime(HUB_ROOT).sort();
    const swSet = new Set(entries.filter((a) => a !== "./"));
    for (const diskAsset of diskRuntimeFiles) {
      assert.ok(swSet.has(diskAsset), `Fichier runtime oublié dans sw.js: ${diskAsset}`);
    }
    for (const asset of swSet) {
      assert.ok(existsRel(asset), `Asset SW introuvable sur disque: ${asset}`);
    }
  });

  it("respecte l'absence d'innerHTML dans app.js et la règle sticky dans styles.css", () => {
    const appSource = readUtf8("app.js");
    assert.equal(/\.innerHTML\b/.test(appSource), false, "app.js ne doit pas utiliser innerHTML");

    const cssSource = readUtf8("styles.css");
    assert.match(cssSource, /\.hub-header\s*\{[^}]*position:\s*sticky/);
    assert.equal(
      /html\s*,\s*body\s*\{[^}]*overflow:\s*hidden/.test(cssSource),
      false,
      "html/body ne doivent pas avoir overflow: hidden"
    );
  });

  it("n'utilise aucun chemin absolu commençant par '/' dans manifest.json, sw.js (PRECACHE_ASSETS) et config/modules.registry.json", () => {
    const manifest = JSON.parse(readUtf8("manifest.json"));
    assert.equal(manifest.start_url, "./");
    assert.equal(manifest.scope, "./");
    assert.equal(manifest.start_url.startsWith("/"), false);
    assert.equal(manifest.scope.startsWith("/"), false);
    for (const icon of manifest.icons) {
      assert.equal(icon.src.startsWith("/"), false, `Icône manifest absolue interdite: ${icon.src}`);
    }

    const t0Match = swSource.match(/const\s+TIER0_ASSETS\s*=\s*\[([\s\S]*?)\];/);
    const t1Match = swSource.match(/const\s+TIER1_ASSETS\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(t0Match && t1Match, "TIER0_ASSETS / TIER1_ASSETS introuvables dans sw.js");
    const precacheEntries = [
      ...[...t0Match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]),
      ...[...t1Match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]),
    ];
    for (const asset of precacheEntries) {
      assert.equal(asset.startsWith("/"), false, `Asset SW absolu interdit: ${asset}`);
      assert.ok(asset.startsWith("./"), `Asset SW doit commencer par './': ${asset}`);
    }

    const registry = JSON.parse(readUtf8("config/modules.registry.json"));
    for (const mod of registry.modules) {
      assert.equal(mod.nativeModule.startsWith("/"), false, `Entrée module absolue interdite (${mod.id}): ${mod.nativeModule}`);
      assert.ok(mod.nativeModule.startsWith("./"), `Entrée module doit commencer par './' (${mod.id}): ${mod.nativeModule}`);
    }

    const indexHtml = readUtf8("index.html");
    assert.equal(/(?:src|href)\s*=\s*["']\//.test(indexHtml), false, "index.html ne doit contenir aucun src/href absolu '/'");
    for (const mod of registry.modules) {
      assert.equal(
        mod.nativeModule.startsWith("/"),
        false,
        `Module natif absolu interdit: ${mod.nativeModule}`
      );
    }
  });

  it("physio-telemetry/styles.css et view.js ne contiennent plus de mojibake", () => {
    const css = readUtf8("modules/pilotage/physio-telemetry/styles.css");
    const view = readUtf8("modules/pilotage/physio-telemetry/view.js");
    const mojibakeRe = /â€”|Ã©|Ã¨|Ã |â€™|â–¸/;
    assert.equal(mojibakeRe.test(css), false, "Mojibake détecté dans physio-telemetry/styles.css");
    assert.equal(mojibakeRe.test(view), false, "Mojibake détecté dans physio-telemetry/view.js");
  });

  it("glycolab30/view.js utilise le thème sombre unifié, shared/db.js et zéro globale window.Glyco*", () => {
    const glycoViewSrc = readUtf8("modules/pilotage/glycolab30/view.js");
    const strippedGlyco = glycoViewSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    assert.equal(/window\.Glyco/.test(strippedGlyco), false, "Aucune globale window.Glyco* autorisée");
    assert.ok(glycoViewSrc.includes("saveGlycoStateWithQuotaGuard"));
    assert.ok(glycoViewSrc.includes("glycolab30_snapshot"));
    const glycoCss = readUtf8("modules/pilotage/glycolab30/styles.css");
    assert.equal(
      /html\s*,\s*body\s*\{[^}]*overflow(?:-x|-y)?:\s*hidden/.test(glycoCss),
      false,
      "html/body de glycolab30 ne doivent pas avoir overflow: hidden"
    );
  });
});

describe("shared/hubBridge.js — bus léger même origine", () => {
  it("crée et valide les messages de pont et rejette les types inconnus", () => {
    const msg = createBridgeMessage(HUB_EVENTS.VAULT_UPDATED, { key: "k" }, "shell");
    assert.equal(msg.channel, HUB_CHANNEL_NAME);
    assert.equal(msg.type, HUB_EVENTS.VAULT_UPDATED);
    assert.equal(isHubBridgeMessage(msg), true);
    assert.equal(isHubBridgeMessage({ channel: "OTHER", type: "VAULT_UPDATED" }), false);
    assert.throws(() => createBridgeMessage("INVALID_EVENT"));
  });

  it("notifie les abonnés locaux, parent.postMessage même origine et événements storage", () => {
    const received = [];
    const postedToParent = [];
    const listeners = new Map();

    const fakeWindow = {
      location: { origin: "https://example.github.io" },
      parent: {
        postMessage(data, origin) {
          postedToParent.push({ data, origin });
        },
      },
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      removeEventListener(type) {
        listeners.delete(type);
      },
    };

    const bridge = createHubBridge({
      source: "handgrip",
      BroadcastChannelImpl: null,
      windowImpl: fakeWindow,
    });

    const unsub = bridge.subscribe((msg) => received.push(msg));
    bridge.notifyLedgerUpdated({ snc: "GREEN" });

    assert.equal(received.length, 1);
    assert.equal(received[0].type, HUB_EVENTS.LEDGER_UPDATED);
    assert.equal(received[0].payload.snc, "GREEN");
    assert.equal(postedToParent.length, 1);
    assert.equal(postedToParent[0].origin, "https://example.github.io");

    // Simulation d'un événement storage cross-tab
    listeners.get("storage")({ key: "GLOBAL_ATHLETE_VAULT_V1" });
    assert.equal(received.length, 2);
    assert.equal(received[1].type, HUB_EVENTS.VAULT_UPDATED);

    // Un message cross-origin doit être ignoré
    listeners.get("message")({
      origin: "https://evil.example",
      data: createBridgeMessage(HUB_EVENTS.VAULT_UPDATED, {}, "evil"),
    });
    assert.equal(received.length, 2);

    unsub();
    bridge.notifyVaultUpdated({});
    assert.equal(received.length, 2);
    bridge.close();
  });
});

describe("shared/ecosystemLedger.js — priorité des sources direct vs estimated", () => {
  function createMemoryStorage() {
    const store = new Map();
    return {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(k, String(v));
      },
      removeItem: (k) => {
        store.delete(k);
      },
    };
  }

  function todayLocalKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  it("empêche source=estimated (webplanner) d'écraser snc/tendon direct du jour mais met à jour sna", () => {
    const storage = createMemoryStorage();
    const today = todayLocalKey();

    updateReadinessFlags({ snc: "GREEN" }, storage, { source: "direct" });
    updateReadinessFlags({ tendon: "AMBER" }, storage, { source: "direct" });

    const afterEst = updateReadinessFlags(
      { sna: "RED", snc: "RED", tendon: "RED" },
      storage,
      { source: "estimated" }
    );

    assert.equal(afterEst.readinessFlags.sna, "RED");
    assert.equal(afterEst.readinessFlags.snc, "GREEN");
    assert.equal(afterEst.readinessFlags.tendon, "AMBER");
    assert.deepEqual(afterEst.readinessMeta.sna, { source: "estimated", date: today });
    assert.deepEqual(afterEst.readinessMeta.snc, { source: "direct", date: today });
    assert.deepEqual(afterEst.readinessMeta.tendon, { source: "direct", date: today });

    // Une nouvelle mesure directe écrase bien snc/tendon
    const afterDirect = updateReadinessFlags({ snc: "RED" }, storage, { source: "direct" });
    assert.equal(afterDirect.readinessFlags.snc, "RED");
    assert.deepEqual(afterDirect.readinessMeta.snc, { source: "direct", date: today });
  });

  it("reste rétrocompatible avec l'ancien format sans readinessMeta et autorise estimated si direct date d'un autre jour", () => {
    const storage = createMemoryStorage();
    storage.setItem(
      ECOSYSTEM_LEDGER_KEY,
      JSON.stringify({
        schemaVersion: 1,
        readinessFlags: { sna: "GREEN", snc: "GREEN", tendon: "GREEN", updatedAt: null },
      })
    );
    const noMetaRead = readEcosystemLedger(storage);
    assert.deepEqual(noMetaRead.readinessMeta, { sna: null, snc: null, tendon: null });

    storage.setItem(
      ECOSYSTEM_LEDGER_KEY,
      JSON.stringify({
        schemaVersion: 1,
        readinessFlags: { sna: "GREEN", snc: "GREEN", tendon: "GREEN", updatedAt: null },
        readinessMeta: {
          sna: null,
          snc: { source: "direct", date: "2020-01-01" },
          tendon: null,
        },
      })
    );

    const legacyRead = readEcosystemLedger(storage);
    assert.equal(legacyRead.readinessFlags.snc, "GREEN");

    const updated = updateReadinessFlags(
      { snc: "AMBER", tendon: "RED" },
      storage,
      { source: "estimated" }
    );
    assert.equal(updated.readinessFlags.snc, "AMBER");
    assert.equal(updated.readinessFlags.tendon, "RED");

    // Appel historique 2 arguments (partial, storageImpl)
    const legacyCall = updateReadinessFlags({ sna: "AMBER" }, storage);
    assert.equal(legacyCall.readinessFlags.sna, "AMBER");
    assert.equal(legacyCall.readinessMeta.sna.source, "direct");
  });

  it("vérifie les appels explicites source direct dans readinessSync.js", () => {
    const syncSrc = readUtf8("modules/readiness/readinessSync.js");
    assert.match(syncSrc, /updateReadinessFlags\([\s\S]*?source:\s*['"]direct['"]/);
  });
});

describe("Couche 1 Readiness — fallback GLOBAL_ATHLETE_VAULT_V1", () => {
  it("préserve les clés locales historiques dans les vues natives Readiness", () => {
    const modules = [
      { path: "modules/readiness/cmj/view.js", storageName: "cmj_telemetry_sessions_v2" },
      { path: "modules/readiness/handgrip/view.js", storageName: "handgrip_hist_v1" },
      { path: "modules/readiness/neuro-readiness/view.js", storageName: "neuro_history" },
      { path: "modules/readiness/wblt-ankle/view.js", storageName: "wblt_logs" },
    ];
    for (const mod of modules) {
      const src = readUtf8(mod.path);
      assert.ok(src.includes(mod.storageName), `${mod.path} doit préserver ${mod.storageName}`);
    }
  });
});

describe("shared/migration.js — Export / Import JSON de migration", () => {
  function createMemoryStorage() {
    const store = new Map();
    return {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(k, String(v));
      },
      removeItem: (k) => {
        store.delete(k);
      },
      _store: store,
    };
  }

  it("exporte GLOBAL_ATHLETE_VAULT_V1 + ECOSYSTEM_ACTIVITY_LEDGER_V1 en omettant les clés API par défaut", () => {
    const storage = createMemoryStorage();
    storage.setItem(
      VAULT_KEY,
      JSON.stringify({
        INTERVALS_ATHLETE_ID: "i999",
        INTERVALS_API_KEY: "secret-icu",
        GEMINI_API_KEY: "AIza-secret",
        LLM_MODEL: "gemini-3.5-flash",
        DRIVE_WEBHOOK_URL: "https://script.google.com/macros/s/abc/exec",
        DRIVE_WEBHOOK_SECRET: "top-secret",
      })
    );
    updateReadinessFlags({ sna: "GREEN", snc: "AMBER" }, storage, { source: "direct" });

    const publicJson = exportMigrationBackupJson({ includeApiKeys: false, storageImpl: storage });
    const publicObj = JSON.parse(publicJson);
    assert.equal(publicObj.schema, MIGRATION_SCHEMA_VERSION);
    assert.equal(publicObj.includeApiKeys, false);
    assert.equal(publicObj[VAULT_KEY].INTERVALS_ATHLETE_ID, "i999");
    assert.equal(publicObj[VAULT_KEY].LLM_MODEL, "gemini-3.5-flash");
    assert.equal("INTERVALS_API_KEY" in publicObj[VAULT_KEY], false);
    assert.equal("GEMINI_API_KEY" in publicObj[VAULT_KEY], false);
    assert.equal("DRIVE_WEBHOOK_URL" in publicObj[VAULT_KEY], false);
    assert.equal("DRIVE_WEBHOOK_SECRET" in publicObj[VAULT_KEY], false);
    assert.equal(publicObj[ECOSYSTEM_LEDGER_KEY].readinessFlags.sna, "GREEN");
    assert.equal(publicObj[ECOSYSTEM_LEDGER_KEY].readinessFlags.snc, "AMBER");

    const fullObj = JSON.parse(
      exportMigrationBackupJson({ includeApiKeys: true, storageImpl: storage })
    );
    assert.equal(fullObj.includeApiKeys, true);
    assert.equal(fullObj[VAULT_KEY].INTERVALS_API_KEY, "secret-icu");
    assert.equal(fullObj[VAULT_KEY].GEMINI_API_KEY, "AIza-secret");
  });

  it("rejette récursivement __proto__, constructor et prototype à l'import sans modifier le stockage", () => {
    const storage = createMemoryStorage();
    const maliciousPayloads = [
      `{"__proto__":{"polluted":true},"${VAULT_KEY}":{}}`,
      `{"${VAULT_KEY}":{"nested":{"constructor":{"prototype":{"polluted":true}}}}}`,
      `{"${ECOSYSTEM_LEDGER_KEY}":{"readinessFlags":{},"extra":[{"prototype":{"x":1}}]}}`,
    ];

    for (const payload of maliciousPayloads) {
      assert.throws(() => importMigrationBackup(payload, { storageImpl: storage }), /Clé interdite/);
    }
    assert.equal(storage.getItem(VAULT_KEY), null);
    assert.equal(storage.getItem(ECOSYSTEM_LEDGER_KEY), null);
    assert.equal(({}).polluted, undefined);
  });

  it("écrit dans localStorage (vault, FLAT_KEYS, ledger) et diffuse via hubBridge", () => {
    const storage = createMemoryStorage();
    const bridge = createHubBridge({
      source: "shell",
      BroadcastChannelImpl: null,
      windowImpl: null,
    });
    const events = [];
    bridge.subscribe((msg) => events.push(msg));

    const backup = JSON.stringify({
      schema: MIGRATION_SCHEMA_VERSION,
      [VAULT_KEY]: {
        INTERVALS_ATHLETE_ID: "i42",
        INTERVALS_API_KEY: "icu-42",
        GEMINI_API_KEY: "gem-42",
        LLM_MODEL: "gemini-3.5-flash",
      },
      [ECOSYSTEM_LEDGER_KEY]: {
        schemaVersion: 1,
        readinessFlags: { sna: "GREEN", snc: "GREEN", tendon: "AMBER", updatedAt: "2026-12-08T07:00:00.000Z" },
      },
    });

    const result = importMigrationBackup(backup, { storageImpl: storage, bridge });
    assert.equal(result.vaultImported, true);
    assert.equal(result.ledgerImported, true);
    assert.equal(storage.getItem("INTERVALS_ATHLETE_ID"), "i42");
    assert.equal(storage.getItem("INTERVALS_API_KEY"), "icu-42");
    assert.equal(storage.getItem("GEMINI_API_KEY"), "gem-42");
    assert.equal(readEcosystemLedger(storage).readinessFlags.tendon, "AMBER");
    assert.deepEqual(
      events.map((e) => e.type),
      [HUB_EVENTS.VAULT_UPDATED, HUB_EVENTS.LEDGER_UPDATED]
    );
    bridge.close();
  });
});

describe("app.js — routage par hash & deep-links sécurisés", () => {
  const registry = JSON.parse(readUtf8("config/modules.registry.json"));
  const baseHref = "https://cocolasticot3893-del.github.io/sport-hub/";

  it("résout les deep-links directs vers les onglets et modules natifs sans iframe", () => {
    const cases = [
      { hash: "#pilotage/physio-telemetry", tabId: "pilotage", moduleId: "physio-telemetry", nativeModule: "./modules/pilotage/physio-telemetry/view.js" },
      { hash: "#pilotage/webplanner", tabId: "pilotage", moduleId: "webplanner", nativeModule: "./modules/pilotage/webplanner/view.js" },
      { hash: "#pilotage/glycolab30", tabId: "pilotage", moduleId: "glycolab30", nativeModule: "./modules/pilotage/glycolab30/view.js" },
      { hash: "#readiness/handgrip", tabId: "readiness", moduleId: "handgrip", nativeModule: "./modules/readiness/handgrip/view.js" },
      { hash: "#seances/webstrength", tabId: "seances", moduleId: "webstrength", nativeModule: "./modules/seances/webstrength/view.js" },
    ];

    for (const tc of cases) {
      const route = resolveHashRoute(tc.hash, registry, baseHref);
      assert.equal(route.valid, true, `Route valide attendue pour ${tc.hash}`);
      assert.equal(route.tabId, tc.tabId);
      assert.equal(route.module?.id, tc.moduleId);
      assert.equal(route.nativeModule, tc.nativeModule);
      assert.equal(route.canonicalHash, tc.hash);
    }
  });

  it("transmet les query params sanitisés derrière le hash vers la vue native (ex: #pilotage/physio-telemetry?source=garmin)", () => {
    const route = resolveHashRoute("#pilotage/physio-telemetry?source=garmin", registry, baseHref);
    assert.equal(route.valid, true);
    assert.equal(route.tabId, "pilotage");
    assert.equal(route.module?.id, "physio-telemetry");
    assert.equal(route.queryString, "source=garmin");
    assert.equal(route.nativeModule, "./modules/pilotage/physio-telemetry/view.js");
    assert.equal(route.canonicalHash, "#pilotage/physio-telemetry?source=garmin");

    const mixedQuery = sanitizeHashQuery(
      "source=garmin&__proto__=1&constructor=x&redirect=https://evil.com&mode=debrief&bad=javascript:alert(1)&xss=<script>&trav=../../etc"
    );
    assert.equal(mixedQuery, "source=garmin&mode=debrief");

    const mixedRoute = resolveHashRoute(
      "#pilotage/physio-telemetry?source=garmin&redirect=https://evil.com&bad=javascript:alert(1)",
      registry,
      baseHref
    );
    assert.equal(mixedRoute.valid, true);
    assert.equal(mixedRoute.queryString, "source=garmin");
  });

  it("rejette les chemins, schémas, traversées et origines externes invalides", () => {
    const invalidHashes = [
      "#javascript:alert(1)",
      "#data:text/html,<script>alert(1)</script>",
      "#https://evil.com/phish",
      "#//evil.com/sport-hub",
      "#pilotage/../secret",
      "#pilotage/physio-telemetry/extra",
      "#pilotage/physio%20telemetry",
      "#unknown-tab/physio-telemetry",
    ];

    for (const badHash of invalidHashes) {
      const route = resolveHashRoute(badHash, registry, baseHref);
      assert.equal(route.valid, false, `Rejet attendu pour ${badHash}`);
      assert.equal(route.tabId, "readiness");
      assert.equal(route.module, null);
      assert.equal(route.nativeModule, null);
    }

    assert.equal(isSafeNativeModuleSpecifier("https://evil.com/mod.js", baseHref), false);
    assert.equal(isSafeNativeModuleSpecifier("//evil.com/mod.js", baseHref), false);
    assert.equal(isSafeNativeModuleSpecifier("./../../outside/mod.js", baseHref), false);
    assert.equal(isSafeNativeModuleSpecifier("/modules/pilotage/physio-telemetry/view.js", baseHref), false);
  });

  it("synchronise onglet et module lors des événements hashchange", () => {
    const fakeWindow = {
      location: { href: baseHref, hash: "#pilotage/physio-telemetry?source=garmin" },
    };
    const calls = [];
    const onHashChange = createHashChangeHandler({
      getRegistry: () => registry,
      getWindow: () => fakeWindow,
      onModule: (mod, opts) => calls.push({ type: "module", tab: mod.tab, id: mod.id, ...opts }),
      onTab: (tabId) => calls.push({ type: "tab", tab: tabId }),
    });

    onHashChange();
    fakeWindow.location.hash = "#seances/webstrength";
    onHashChange();
    fakeWindow.location.hash = "#pilotage";
    onHashChange();
    fakeWindow.location.hash = "#javascript:alert(1)";
    onHashChange();

    assert.deepEqual(calls, [
      { type: "module", tab: "pilotage", id: "physio-telemetry", queryString: "source=garmin" },
      { type: "module", tab: "seances", id: "webstrength", queryString: "" },
      { type: "tab", tab: "pilotage" },
      { type: "tab", tab: "readiness" },
    ]);
  });
});

describe("physio-telemetry/view.js — alias MacroDroid (?mode=debrief / ?source=garmin)", () => {
  it("active le mode debrief natif pour ?mode=debrief et ?source=garmin", () => {
    assert.equal(physioView.parseDebriefDeepLink("?mode=debrief").isDebrief, true);
    assert.equal(physioView.parseDebriefDeepLink("?source=garmin").isDebrief, true);
    assert.equal(physioView.parseDebriefDeepLink("?source=garmin").source, "garmin");
    assert.equal(physioView.parseDebriefDeepLink("").isDebrief, false);
    assert.equal(physioView.parseDebriefDeepLink("?mode=other").isDebrief, false);
  });

  it("route les deux variantes MacroDroid dans resolveHashRoute vers la vue native physio-telemetry", () => {
    const registry = JSON.parse(readUtf8("config/modules.registry.json"));
    const baseHref = "https://cocolasticot3893-del.github.io/sport-hub/";

    const byMode = resolveHashRoute("#pilotage/physio-telemetry?mode=debrief", registry, baseHref);
    assert.equal(byMode.valid, true);
    assert.equal(byMode.nativeModule, "./modules/pilotage/physio-telemetry/view.js");
    assert.equal(byMode.queryString, "mode=debrief");

    const bySource = resolveHashRoute("#pilotage/physio-telemetry?source=garmin", registry, baseHref);
    assert.equal(bySource.valid, true);
    assert.equal(bySource.nativeModule, "./modules/pilotage/physio-telemetry/view.js");
    assert.equal(bySource.queryString, "source=garmin");
  });
});

describe("shared/vault.js — filtrage et classement futur-proof des modèles Gemini", () => {
  it("utilise gemini-4-hydrogen par défaut et exclut les modèles non-texte tout en classant gemini-5-hydrogen devant gemini-4-hydrogen", () => {
    assert.equal(DEFAULT_VAULT.LLM_MODEL, "gemini-4-hydrogen");

    const rawModels = [
      {
        name: "models/gemini-2.5-flash",
        displayName: "Gemini 2.5 Flash",
        supportedGenerationMethods: ["generateContent"],
      },
      {
        name: "models/gemini-4-hydrogen",
        displayName: "Gemini 4 Hydrogen",
        supportedGenerationMethods: ["generateContent"],
      },
      {
        name: "models/gemini-4-hydrogen-preview",
        displayName: "Gemini 4 Hydrogen",
        supportedGenerationMethods: ["generateContent"],
      },
      {
        name: "models/gemini-5-hydrogen",
        displayName: "Gemini 5 Hydrogen",
        supportedGenerationMethods: ["generateContent"],
      },
      {
        name: "models/gemini-4-argon",
        displayName: "Gemini 4 Argon",
        supportedGenerationMethods: ["generateContent"],
      },
      {
        name: "models/gemini-3.8-flash",
        displayName: "Gemini 3.8 Flash",
        supportedGenerationMethods: ["generateContent"],
      },
      {
        name: "models/gemini-2.5-flash-image",
        displayName: "Nano Banana",
        supportedGenerationMethods: ["generateContent"],
      },
      {
        name: "models/gemini-antigravity-pro",
        displayName: "Gemini Antigravity",
        supportedGenerationMethods: ["generateContent"],
      },
      {
        name: "models/gemini-2.5-flash-preview-tts",
        displayName: "Gemini 2.5 Flash TTS",
        supportedGenerationMethods: ["generateContent"],
      },
      {
        name: "models/deep-research-pro-preview-12-2025",
        displayName: "Deep Research Pro",
        supportedGenerationMethods: ["generateContent"],
      },
      {
        name: "models/gemini-embedding-001",
        displayName: "Gemini Embedding",
        supportedGenerationMethods: ["embedContent"],
      },
    ];

    const ranked = filterAndRankGeminiModels(rawModels);
    const ids = ranked.map((m) => m.id);

    assert.deepEqual(ids, [
      "gemini-5-hydrogen",
      "gemini-4-hydrogen",
      "gemini-4-argon",
      "gemini-3.8-flash",
      "gemini-2.5-flash",
    ]);
  });

  it("préserve LLM_MODEL contre tout écrasement vide/auto/obsolète et persiste atomiquement sportCore/syncPassphrase", () => {
    const store = new Map();
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };

    const vaultApi = createVault();
    const v1 = vaultApi.saveVault(
      {
        INTERVALS_ATHLETE_ID: "i99",
        GEMINI_API_KEY: "AIza-test",
        LLM_MODEL: "gemini-4-argon",
        sportCoreUrl: "http://127.0.0.1:8091",
        sportCoreToken: "tok-local-secret",
        syncPassphrase: "correct-horse-battery",
      },
      storage
    );
    assert.equal(v1.LLM_MODEL, "gemini-4-argon");
    assert.equal(v1.rev, 1);
    assert.equal(storage.getItem("LLM_MODEL"), "gemini-4-argon");

    // Un patch partiel ou avec LLM_MODEL vide / auto ne doit jamais écraser gemini-4-argon
    const v2 = vaultApi.saveVault({ LLM_MODEL: "", CP_WATTS: 360 }, storage);
    assert.equal(v2.LLM_MODEL, "gemini-4-argon");
    assert.equal(v2.CP_WATTS, 360);
    assert.equal(v2.rev, 2);

    const v3 = vaultApi.saveVault({ LLM_MODEL: "auto" }, storage);
    assert.equal(v3.LLM_MODEL, "gemini-4-argon");

    // Un modèle retiré (gemini-1.5-flash) retombe sur gemini-4-hydrogen
    const v4 = vaultApi.saveVault({ LLM_MODEL: "gemini-1.5-flash" }, storage);
    assert.equal(v4.LLM_MODEL, "gemini-4-hydrogen");

    // Les nouveaux secrets sont purgés par défaut dans exportMigrationBackupJson public
    const publicBackup = JSON.parse(
      exportMigrationBackupJson({ includeApiKeys: false, storageImpl: storage })
    );
    assert.equal("sportCoreToken" in publicBackup[VAULT_KEY], false);
    assert.equal("syncPassphrase" in publicBackup[VAULT_KEY], false);
    assert.equal(publicBackup[VAULT_KEY].sportCoreUrl, "http://127.0.0.1:8091");
  });
});

describe("Lot 0 — Garde-fous Sécurité, Déduplication, CDN & Stockage", () => {
  it("interdit tout lien CDN externe (fonts.googleapis.com, etc.) dans tous les fichiers HTML et active la CSP racine", () => {
    const walkHtml = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        if (e.name === ".git" || e.name === "tests") return [];
        const full = path.join(dir, e.name);
        if (e.isDirectory()) return walkHtml(full);
        return e.name.endsWith(".html") ? [full] : [];
      });

    for (const htmlFile of walkHtml(HUB_ROOT)) {
      const rel = path.relative(HUB_ROOT, htmlFile);
      const html = fs.readFileSync(htmlFile, "utf8");
      assert.equal(
        /fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(html),
        false,
        `Google Fonts interdit dans ${rel}`
      );
      assert.equal(
        /<(?:script|link)\b[^>]+https?:\/\//i.test(html),
        false,
        `Chargement CDN externe <script>/<link> interdit dans ${rel}`
      );
    }

    const rootHtml = readUtf8("index.html");
    assert.match(rootHtml, /http-equiv="Content-Security-Policy"/i);
    assert.match(rootHtml, /http:\/\/127\.0\.0\.1:8091/);
    assert.match(rootHtml, /https:\/\/\*\.ts\.net/);
    assert.match(rootHtml, /frame-src 'none'/);
    // Préservation de l'isolation autofill secret-mask + bouton œil temporaire
    assert.match(rootHtml, /id="vGeminiKey"[^>]*type="text"[^>]*class="secret-mask"/);
    assert.match(rootHtml, /data-toggle-secret="vGeminiKey"/);
  });

  it("garantit zéro copie locale résiduelle de vault.js, driveSync.js, outbox.js et errorGuard.js dans modules/", () => {
    const forbiddenNames = new Set([
      "vault.js",
      "driveSync.js",
      "outbox.js",
      "errorGuard.js",
    ]);
    const walkModules = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) return walkModules(full);
        return forbiddenNames.has(e.name) ? [path.relative(HUB_ROOT, full)] : [];
      });

    const leftovers = walkModules(path.join(HUB_ROOT, "modules"));
    assert.deepEqual(
      leftovers,
      [],
      `Copies locales dupliquées résiduelles interdites : ${leftovers.join(", ")}`
    );
  });

  it("garantit la validation WORKOUT_ID_RE dans tabatapro/view.js et la persistance t6t7_logs dans reset-t6t7/view.js", () => {
    const tabataSrc = readUtf8("modules/seances/tabatapro/view.js");
    assert.match(tabataSrc, /WORKOUT_ID_RE/);
    const t6t7Src = readUtf8("modules/seances/reset-t6t7/view.js");
    assert.match(t6t7Src, /t6t7_logs/);
  });
});

describe("Lot 0 — shared/dom.js (DOM déclaratif sans innerHTML & anti-prototype-pollution)", () => {
  it("n'utilise ni innerHTML ni outerHTML dans son implémentation et échappe les chaînes comme TextNode", () => {
    const domSource = readUtf8("shared/dom.js");
    assert.equal(/\.(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(domSource), false);

    const doc = createMinimalDocument();
    let clicked = 0;
    const card = h(
      "div",
      { __doc: doc, className: "card", dataset: { moduleId: "cmj" } },
      h(
        "button",
        {
          __doc: doc,
          type: "button",
          onClick: () => {
            clicked += 1;
          },
        },
        "<img src=x onerror=alert(1)>"
      )
    );

    assert.equal(card.tagName, "DIV");
    assert.equal(card.getAttribute("data-module-id"), "cmj");
    assert.equal(card.children.length, 1);
    assert.equal(card.textContent, "<img src=x onerror=alert(1)>");
    card.children[0].dispatchEvent("click");
    assert.equal(clicked, 1);

    assert.throws(
      () => h("button", { __doc: doc, onclick: "alert(1)" }, "Bad"),
      /non-fonction interdit/
    );

    clearEl(card);
    assert.equal(card.children.length, 0);
    assert.equal(card.textContent, "");
  });

  it("nettoie le BOM UTF-8 et rejette récursivement __proto__, constructor et prototype", () => {
    assert.equal(stripBom("\uFEFF{\"ok\":true}"), "{\"ok\":true}");
    assert.deepEqual(safeJsonParse("\uFEFF{\"a\":1,\"b\":[2,3]}"), { a: 1, b: [2, 3] });
    assert.deepEqual(safeJsonParse("non-json", { fallback: true }), { fallback: true });

    assert.throws(() => safeJsonParse('{"__proto__":{"x":1}}'), /Clé interdite/);
    assert.throws(() => safeJsonParse('{"nested":{"constructor":1}}'), /Clé interdite/);
    assert.throws(() => safeJsonParse('{"arr":[{"prototype":true}]}'), /Clé interdite/);
    assert.equal(({}).x, undefined);
  });
});

describe("Lot 0 — shared/cryptoSync.js (WebCrypto AES-GCM 256 bits PBKDF2-SHA256)", () => {
  it("chiffre et déchiffre un snapshot JSON avec 210 000 itérations et rejette toute altération ou mauvaise phrase", async () => {
    const payload = {
      as_of: "2026-12-13",
      thresholds: { ftp_watts: 310, sv1_watts: 235 },
      flags: ["GREEN", "AMBER"],
    };
    const passphrase = "van-altitude-secret-passphrase";

    const envelope = await encryptJsonPayload(payload, passphrase);
    assert.equal(isEncryptedEnvelope(envelope), true);
    assert.equal(envelope.v, CRYPTO_ENVELOPE_VERSION);
    assert.equal(envelope.alg, "AES-GCM-256");
    assert.equal(envelope.kdf, "PBKDF2-SHA256");
    assert.equal(envelope.iter, PBKDF2_ITERATIONS);

    const restored = await decryptJsonPayload(JSON.stringify(envelope), passphrase);
    assert.deepEqual(restored, payload);

    // Mauvaise passphrase
    await assert.rejects(
      () => decryptJsonPayload(envelope, "wrong-passphrase-123"),
      /Échec du déchiffrement AES-GCM/
    );

    // Altération d'un octet du ciphertext (tag GCM invalide)
    const rawBytes = Buffer.from(envelope.ct, "base64");
    rawBytes[0] ^= 0xff;
    const tampered = { ...envelope, ct: rawBytes.toString("base64") };
    await assert.rejects(
      () => decryptJsonPayload(tampered, passphrase),
      /Échec du déchiffrement AES-GCM/
    );
  });
});

describe("Lot 0 — shared/db.js (sport_hub_db_v2, migration idempotente & quota-guard) + shared/aiCoach.js", () => {
  it("expose les 7 stores, migre idempotemment sans supprimer VAULT/FLAT_KEYS/LEDGER et protège GlycoLab 30 contre QuotaExceededError", async () => {
    assert.equal(SPORT_HUB_DB_NAME, "sport_hub_db_v2");
    assert.equal(SPORT_HUB_STORES.length, 7);

    const storeMap = new Map([
      [VAULT_KEY, JSON.stringify({ INTERVALS_ATHLETE_ID: "i77", LLM_MODEL: "gemini-4-hydrogen" })],
      ["INTERVALS_ATHLETE_ID", "i77"],
      ["INTERVALS_API_KEY", "icu-key"],
      ["GEMINI_API_KEY", "gem-key"],
      ["LLM_MODEL", "gemini-4-hydrogen"],
      [ECOSYSTEM_LEDGER_KEY, JSON.stringify({ schemaVersion: 1, readinessFlags: { sna: "GREEN" } })],
      ["glycolab30_state_v1", JSON.stringify({ version: 1, cgmPoints: [{ ts: 1000, g: 92 }] })],
      ["cmj_telemetry_sessions_v2", JSON.stringify([{ date: "2026-12-13", jhMean: 38.4 }])],
      ["wblt_logs", JSON.stringify([{ date: "2026-12-13", left: 11.5, right: 11.8 }])],
      ["tabata_pro_custom_v2", JSON.stringify([{ id: "w_1", name: "30/15" }])],
      [
        "WEBBREATH_OUTBOX_FALLBACK_V1",
        JSON.stringify([{ external_id: "breath_1", payload: { load: 18 } }]),
      ],
    ]);

    const storage = {
      getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => storeMap.set(k, String(v)),
      removeItem: (k) => storeMap.delete(k),
    };

    const db = createSportHubDb({ idb: null });
    const pass1 = await migrateLegacyStorage({ storage, db });
    assert.equal(pass1.migratedKeys.length, 5);
    const pass2 = await migrateLegacyStorage({ storage, db });
    assert.equal(pass2.migratedKeys.length, 5);

    // Idempotence : pas de doublon
    assert.equal(await db.countRecords("unified_outbox"), 1);
    const cgmRec = await db.getRecord("timeseries_cgm_bio", "glycolab30_state_v1");
    assert.equal(cgmRec.data.cgmPoints.length, 1);

    // Non-destructivité stricte : toutes les clés protégées et legacy sont intactes
    for (const k of [...FLAT_KEYS, VAULT_KEY, ECOSYSTEM_LEDGER_KEY, "glycolab30_state_v1", "wblt_logs"]) {
      assert.notEqual(storage.getItem(k), null, `La clé ${k} ne devait pas être supprimée`);
    }

    // Garde-fou QuotaExceededError sur localStorage plein
    const fullStorage = {
      getItem: () => null,
      setItem: () => {
        const err = new Error("Setting the value exceeded the quota.");
        err.name = "QuotaExceededError";
        throw err;
      },
    };
    const bigGlyco = { version: 1, cgmPoints: [{ ts: 2000, g: 88 }, { ts: 2300, g: 91 }] };
    const guardRes = await saveGlycoStateWithQuotaGuard(bigGlyco, { storage: fullStorage, db });
    assert.equal(guardRes.persistedInIdb, true);
    assert.equal(guardRes.persistedInLocalStorage, false);
    assert.equal(guardRes.quotaExceeded, true);

    const loadedAsync = await loadGlycoStateAsync({ storage: fullStorage, db });
    assert.equal(loadedAsync.cgmPoints.length, 2);
  });

  it("shared/aiCoach.js utilise exclusivement l'en-tête x-goog-api-key et valide le schéma JSON de réponse", async () => {
    const storeMap = new Map([
      [
        VAULT_KEY,
        JSON.stringify({
          GEMINI_API_KEY: "AIza-unit-test",
          LLM_MODEL: "gemini-4-hydrogen",
        }),
      ],
    ]);
    const storage = {
      getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => storeMap.set(k, String(v)),
    };

    let capturedUrl = "";
    let capturedHeaders = {};
    const fakeFetch = async (url, init) => {
      capturedUrl = String(url);
      capturedHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      verdict: "ADAPTED",
                      targetWatts: 245,
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    };

    const schema = {
      type: "OBJECT",
      required: ["verdict", "targetWatts"],
      properties: {
        verdict: { type: "STRING" },
        targetWatts: { type: "NUMBER" },
      },
    };

    const res = await requestAiCoach({
      prompt: "Adapte la séance du jour",
      contextMetrics: { sna_z: -1.6 },
      responseSchema: schema,
      storageImpl: storage,
      fetchImpl: fakeFetch,
    });

    assert.equal(capturedUrl.includes("AIza-unit-test"), false, "La clé API ne doit jamais figurer dans l'URL");
    assert.equal(capturedHeaders["x-goog-api-key"], "AIza-unit-test");
    assert.deepEqual(res.data, { verdict: "ADAPTED", targetWatts: 245 });
    assert.throws(
      () => validateAgainstResponseSchema({ verdict: "OK" }, schema),
      /Champ requis manquant/
    );
  });
});

describe("Lot 1 — shared/dataClient.js (Dual-Mode LIVE_PC -> DRIVE_SNAPSHOT AES-GCM -> OFFLINE_CACHE & Outbox)", () => {
  it("bascule LIVE_PC -> DRIVE_SNAPSHOT (AES-GCM réel) -> OFFLINE_CACHE et vide unified_outbox de façon idempotente", async () => {
    const passphrase = "dual-mode-test-passphrase-2026";
    const storeMap = new Map([
      [
        VAULT_KEY,
        JSON.stringify({
          sportCoreUrl: "http://127.0.0.1:8091",
          sportCoreToken: "tok-live-1",
          DRIVE_WEBHOOK_URL: "https://drive.local.test/exec",
          DRIVE_WEBHOOK_SECRET: "drv-sec",
          syncPassphrase: passphrase,
        }),
      ],
    ]);
    const storage = {
      getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => storeMap.set(k, String(v)),
      removeItem: (k) => storeMap.delete(k),
    };
    const db = createSportHubDb({ idb: null });
    const bridgeEvents = [];
    const fakeBridge = {
      publish: (type, payload) => bridgeEvents.push({ type, payload }),
    };

    const liveBundle = {
      schema_version: "sport_hub_bundle_v1",
      context_metrics: {
        thresholds: { eftp_watts: { value: 305, unit: "W" } },
      },
      cockpit_today: {
        axes: {
          sna: { status: "GREEN", hrv_z_28d: 0.45 },
          snc: { status: "AMBER", handgrip_z_28d: -0.9, pvt_z_28d: 0.2 },
          tendon: { status: "GREEN", wblt_asym_z_28d: 0.1 },
        },
      },
    };

    let storedDriveEnvelope = null;
    const ingestedUuids = new Set();

    // Phase 1 : LIVE_PC actif + flush outbox + push snapshot chiffré Drive
    let pcOnline = true;
    let driveOnline = true;
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith("http://127.0.0.1:8091")) {
        if (!pcOnline) throw new Error("ECONNREFUSED");
        if (u.endsWith("/api/v1/health")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ status: "ok", db_exists: true, streams_count: 4 }),
          };
        }
        if (u.endsWith("/api/v1/bootstrap")) {
          assert.equal(init.headers["X-SportCore-Token"], "tok-live-1");
          return { ok: true, status: 200, json: async () => liveBundle };
        }
        if (u.endsWith("/api/v1/ingest/outbox")) {
          const body = JSON.parse(init.body);
          const results = body.events.map((e) => {
            const dup = ingestedUuids.has(e.event_uuid);
            ingestedUuids.add(e.event_uuid);
            return {
              event_uuid: e.event_uuid,
              status: dup ? "duplicate" : "ingested",
              already_ingested: dup,
              target_table: "wellness_daily",
            };
          });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              accepted: results.filter((r) => !r.already_ingested).length,
              already_ingested: results.filter((r) => r.already_ingested).length,
              results,
            }),
          };
        }
      }
      if (u.startsWith("https://drive.local.test/exec")) {
        if (!driveOnline) throw new Error("NETWORK_DOWN");
        const body = JSON.parse(init.body);
        if (body.action === "push_snapshot") {
          storedDriveEnvelope = body.payload;
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ ok: true, fileName: "sport_hub_bundle_v1.json" }),
          };
        }
        if (body.action === "pull_snapshot") {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ ok: true, found: true, data: storedDriveEnvelope }),
          };
        }
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    const client = createDataClient({
      db,
      storageImpl: storage,
      fetchImpl: mockFetch,
      bridge: fakeBridge,
      probeTimeoutMs: 200,
    });

    // Empile un événement offline avant synchro
    const queued = await client.enqueueUnifiedEvent({
      event_uuid: "evt_handgrip_dual_01",
      source_module: "handgrip",
      event_type: "handgrip",
      payload: { handgrip_left: 51.2, handgrip_right: 52.0 },
      autoFlush: false,
    });
    assert.equal(queued.queued, true);
    assert.equal(await db.countRecords("unified_outbox"), 1);

    // 1) LIVE_PC : charge bootstrap et vide unified_outbox
    const liveRes = await client.syncDataSource();
    assert.equal(liveRes.mode, DATA_MODES.LIVE_PC);
    assert.equal(liveRes.flushedCount, 1);
    assert.equal(await db.countRecords("unified_outbox"), 0);
    assert.equal(liveRes.bundle.context_metrics.thresholds.eftp_watts.value, 305);

    // Pousse un snapshot mobile chiffré AES-GCM vers Drive
    const pushRes = await client.pushEncryptedMobileSnapshot(liveRes.bundle);
    assert.equal(pushRes.encrypted, true);
    assert.equal(isEncryptedEnvelope(storedDriveEnvelope), true);

    // 2) PC éteint -> bascule automatique DRIVE_SNAPSHOT (déchiffrement AES-GCM réel)
    pcOnline = false;
    const driveRes = await client.syncDataSource();
    assert.equal(driveRes.mode, DATA_MODES.DRIVE_SNAPSHOT);
    assert.equal(driveRes.bundle.cockpit_today.axes.sna.hrv_z_28d, 0.45);

    // 3) Réseau coupé -> bascule automatique OFFLINE_CACHE depuis sport_hub_db_v2
    driveOnline = false;
    const offRes = await client.syncDataSource();
    assert.equal(offRes.mode, DATA_MODES.OFFLINE_CACHE);
    assert.equal(offRes.bundle.context_metrics.thresholds.eftp_watts.value, 305);
    assert.ok(offRes.fetchedAt);
    assert.ok(bridgeEvents.some((e) => e.type === HUB_EVENTS.SNAPSHOT_UPDATED));
  });
});

describe("Lot 2 — Vues SPA natives Readiness, Cockpit Matin & Coach Drawer", () => {
  it("exporte mount/unmount sur les 4 modules Readiness + cockpitView et nettoie le conteneur au unmount()", async () => {
    const doc = createMinimalDocument();
    const storeMap = new Map();
    const storage = {
      getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => storeMap.set(k, String(v)),
      removeItem: (k) => storeMap.delete(k),
    };
    const fakeBundle = {
      meta: { as_of: "2026-12-13" },
      context_metrics: {
        thresholds: {
          eftp_watts: { value: 308, unit: "W" },
          sv1_watts: { value: 230, unit: "W" },
          sv2_watts: { value: 285, unit: "W" },
        },
      },
      cockpit_today: {
        axes: {
          sna: { status: "GREEN", hrv_z_28d: 0.42 },
          snc: { status: "AMBER", handgrip_z_28d: -0.85, pvt_z_28d: 0.1 },
          tendon: { status: "GREEN", wblt_asym_z_28d: 0.05 },
        },
      },
    };

    const views = [
      ["handgrip", handgripView],
      ["wblt-ankle", wbltView],
      ["neuro-readiness", neuroView],
      ["cmj", cmjView],
      ["cockpit", cockpitView],
    ];

    for (const [name, mod] of views) {
      assert.equal(typeof mod.mount, "function", `${name} doit exporter mount()`);
      assert.equal(typeof mod.unmount, "function", `${name} doit exporter unmount()`);
      const container = doc.createElement("section");
      await mod.mount(container, {
        doc,
        storageImpl: storage,
        getBundle: () => fakeBundle,
      });
      assert.ok(container.children.length > 0, `${name} doit rendre du DOM natif`);
      mod.unmount();
      assert.equal(container.children.length, 0, `${name}.unmount() doit nettoyer le conteneur`);
    }

    // Calcul physique CMJ : h = g * t^2 / 8 (550 ms -> 37.1 cm)
    assert.equal(cmjView.flightTimeMsToHeightCm(550), 37.1);
  });

  it("garantit zéro innerHTML, zéro outerHTML et zéro attribut inline on*= dans les vues natives Lot 2 et coachDrawer.js", () => {
    const nativeFiles = [
      "shared/coachDrawer.js",
      "modules/readiness/readinessSync.js",
      "modules/readiness/cockpitView.js",
      "modules/readiness/handgrip/view.js",
      "modules/readiness/wblt-ankle/view.js",
      "modules/readiness/neuro-readiness/view.js",
      "modules/readiness/cmj/view.js",
      "modules/readiness/bilan-soir/view.js",
    ];
    for (const rel of nativeFiles) {
      const src = readUtf8(rel);
      assert.equal(/\.(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(src), false, `${rel} interdit innerHTML/outerHTML`);
      assert.equal(/\bon(?:click|change|input|submit)\s*=\s*["']/.test(src), false, `${rel} interdit les attributs inline on*=`);
    }

    // Vérification du rail desktop >= 1024px et du registre nativeModule
    const css = readUtf8("styles.css");
    assert.match(css, /@media\s*\(\s*min-width:\s*1024px\s*\)/);
    const reg = JSON.parse(readUtf8("config/modules.registry.json"));
    const nativeReadiness = reg.modules.filter((m) => m.tab === "readiness");
    assert.equal(nativeReadiness.length, 5);
    for (const m of nativeReadiness) {
      assert.equal(m.kind, "native");
      assert.ok(existsRel(m.nativeModule), `Module natif introuvable: ${m.nativeModule}`);
    }

    // Vérification instance coachDrawer
    const drawer = createCoachDrawer({
      getContext: () => ({ moduleId: "handgrip", tabId: "readiness", bundle: null }),
    });
    assert.equal(drawer.isOpen(), false);
    drawer.close();
    drawer.destroy();
  });
});

describe("Lot 3 (Gate A) — Active Session Player 60 fps, 5 Interférences & 6 vues Séances natives", () => {
  it("persiste à travers les changements de vue, avance l'horloge monotone et ne laisse 0 timer au stop()", () => {
    let fakeNow = 1000;
    let rafSeq = 0;
    const activeTimers = new Map();
    const player = createSessionPlayer({
      nowFn: () => fakeNow,
      rafFn: (cb) => {
        rafSeq += 1;
        activeTimers.set(rafSeq, cb);
        return rafSeq;
      },
      cancelRafFn: (id) => {
        activeTimers.delete(id);
      },
      navigatorRef: null,
    });

    const doc = createMinimalDocument();
    const miniHost = doc.createElement("aside");
    const unsubBar = player.mountMiniBar(miniHost, { doc });

    player.start({
      moduleId: "tabatapro",
      title: "Test Tabata",
      phases: [
        { id: "p1", label: "Travail 1", kind: "work", durationSec: 20 },
        { id: "p2", label: "Repos 1", kind: "rest", durationSec: 10 },
      ],
      audioEnabled: false,
    });
    assert.equal(player.getState().status, PLAYER_STATUS.RUNNING);
    assert.equal(miniHost.hidden, false);
    assert.equal(activeTimers.size, 1);

    // Simule 21s écoulées (transition phase 1 -> phase 2 sans dérive)
    fakeNow += 21000;
    const [[id1, cb1]] = [...activeTimers.entries()];
    activeTimers.delete(id1);
    cb1(fakeNow);
    assert.equal(player.getState().phaseIndex, 1);
    assert.equal(player.getState().currentPhase.id, "p2");

    // Pause -> 0 timer actif
    player.pause();
    assert.equal(player.getState().status, PLAYER_STATUS.PAUSED);
    assert.equal(activeTimers.size, 0);

    // Stop -> 0 fuite de timer, mini-barre masquée
    player.stop();
    assert.equal(player.getState().status, PLAYER_STATUS.IDLE);
    assert.equal(activeTimers.size, 0);
    assert.equal(player.getState().hasActiveTimer, false);
    assert.equal(miniHost.hidden, true);
    unsubBar();
  });

  it("applique de façon déterministe les 5 fenêtres d'interférence (6h, 30h, 4h, 1.5h, 2h)", () => {
    assert.equal(INTERFERENCE_WINDOWS_H.KBOX_TO_CWI, 6);
    assert.equal(INTERFERENCE_WINDOWS_H.KBOX_TO_KEY_OR_RUN, 30);
    assert.equal(INTERFERENCE_WINDOWS_H.ENV_TO_CWI, 4);
    assert.equal(INTERFERENCE_WINDOWS_H.CWI_TO_KBOX_OR_SPRINT, 1.5);
    assert.equal(INTERFERENCE_WINDOWS_H.RMT_TO_KEY, 2);

    const store = new Map();
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const baseMs = Date.parse("2026-12-13T08:00:00.000Z");
    recordInterferenceEvent("kbox_eccentric", { at: new Date(baseMs).toISOString() }, storage);
    recordInterferenceEvent("core_heat", { at: new Date(baseMs).toISOString() }, storage);
    recordInterferenceEvent("cwi", { at: new Date(baseMs).toISOString() }, storage);
    recordInterferenceEvent("rmt_heavy", { at: new Date(baseMs).toISOString() }, storage);

    const locksAt1h = getActiveInterferenceLocks(baseMs + 3600_000, storage);
    assert.equal(locksAt1h.length, 5, "Les 5 verrous doivent être actifs à T+1h");

    const locksAt5h = getActiveInterferenceLocks(baseMs + 5 * 3600_000, storage);
    const rulesAt5h = new Set(locksAt5h.map((l) => l.rule));
    assert.equal(rulesAt5h.has("KBOX_HEAVY_TO_CWI_COLD"), true);
    assert.equal(rulesAt5h.has("KBOX_HEAVY_TO_KEY_OR_RUN"), true);
    assert.equal(rulesAt5h.has("HEAT_OR_HYPOXIA_TO_CWI_COLD"), false);
    assert.equal(rulesAt5h.has("CWI_COLD_TO_KBOX_OR_SPRINT"), false);
    assert.equal(rulesAt5h.has("RMT_K5_MAX_TO_KEY_RIDE"), false);

    const locksAt31h = getActiveInterferenceLocks(baseMs + 31 * 3600_000, storage);
    assert.equal(locksAt31h.length, 0, "Tous les verrous doivent expirer après 30h");
  });

  it("monte/démonte les 6 vues Séances natives sans innerHTML, outerHTML ni on*=", async () => {
    const doc = createMinimalDocument();
    const store = new Map();
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const player = createSessionPlayer({
      nowFn: () => 0,
      rafFn: () => 1,
      cancelRafFn: () => {},
      navigatorRef: null,
    });

    const seanceViews = [
      ["tabatapro", tabataView, "modules/seances/tabatapro/view.js"],
      ["reset-t6t7", t6t7View, "modules/seances/reset-t6t7/view.js"],
      ["webbreath", webbreathView, "modules/seances/webbreath/view.js"],
      ["webmental", webmentalView, "modules/seances/webmental/view.js"],
      ["webrecovery", webrecoveryView, "modules/seances/webrecovery/view.js"],
      ["webstrength", webstrengthView, "modules/seances/webstrength/view.js"],
    ];

    for (const [id, mod, rel] of seanceViews) {
      const src = readUtf8(rel);
      assert.equal(/\.(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(src), false, `${rel} interdit innerHTML/outerHTML`);
      assert.equal(/\bon(?:click|change|input|submit)\s*=\s*["']/.test(src), false, `${rel} interdit on*=`);

      const container = doc.createElement("section");
      await mod.mount(container, { doc, storageImpl: storage, sessionPlayer: player });
      assert.ok(container.children.length > 0, `${id} doit rendre du DOM natif`);
      mod.unmount();
      assert.equal(container.children.length, 0, `${id}.unmount() doit nettoyer le conteneur`);
    }

    // Zéro outerHTML dans svgHelper.js et zéro copie locale intervalsClient/geminiClient dans modules/seances/
    assert.equal(/\.outerHTML\b/.test(readUtf8("modules/seances/webstrength/svgHelper.js")), false);
    for (const m of ["webbreath", "webmental", "webrecovery", "webstrength"]) {
      assert.equal(existsRel(`modules/seances/${m}/intervalsClient.js`), false);
      assert.equal(existsRel(`modules/seances/${m}/geminiClient.js`), false);
    }
    player.stop();
  });
});

describe("Lot 4 (Gate B) — Zéro iframe, CSP frame-src none, LTTB Canvas 2D & 3 vues Pilotage natives", () => {
  const walkCodeFiles = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      if (e.name === ".git" || e.name === "tests") return [];
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return walkCodeFiles(full);
      if (!/\.(?:js|mjs|html)$/.test(e.name)) return [];
      return [path.relative(HUB_ROOT, full).split(path.sep).join("/")];
    });

  it("éradique 100 % des <iframe, verrouille CSP frame-src 'none' et bannit innerHTML/outerHTML/on*= dans tout le code applicatif", () => {
    const rootHtml = readUtf8("index.html");
    assert.equal(/<iframe\b/i.test(rootHtml), false, "index.html ne doit contenir aucun <iframe");
    assert.match(rootHtml, /frame-src\s+'none'/i, "CSP racine doit imposer frame-src 'none'");

    const codeFiles = walkCodeFiles(HUB_ROOT);
    for (const rel of codeFiles) {
      const src = readUtf8(rel);
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      assert.equal(/<iframe\b/i.test(stripped), false, `${rel} ne doit contenir aucun <iframe`);
      if (rel.endsWith(".js") && rel !== "sw.js") {
        assert.equal(/\.(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(stripped), false, `${rel} interdit innerHTML/outerHTML`);
        assert.equal(/\bon(?:click|change|input|submit|load|error)\s*=\s*["']/.test(stripped), false, `${rel} interdit on*=`);
      }
      if (rel.startsWith("modules/")) {
        assert.equal(/cocolasticot3893-del\.github\.io\//.test(stripped), false, `${rel} interdit les URLs GitHub Pages codées en dur`);
      }
    }
  });

  it("décime une série 1 Hz de 10 800 points via LTTB <= 600 points en préservant les extrêmes", () => {
    const raw = [];
    for (let i = 0; i < 10800; i += 1) {
      let y = 200 + Math.sin(i / 180) * 35;
      if (i === 3456) y = 980; // Pic sprint maximal
      if (i === 7890) y = 42;  // Creux minimal
      raw.push({ x: i, y });
    }
    const dec = decimateLTTB(raw, 600);
    assert.ok(dec.length <= 600, `LTTB doit borner à <= 600 points (reçu ${dec.length})`);
    assert.equal(dec[0].x, 0);
    assert.equal(dec[dec.length - 1].x, 10799);
    assert.ok(dec.some((p) => p.y === 980), "LTTB doit préserver le pic maximal (980)");
    assert.ok(dec.some((p) => p.y === 42), "LTTB doit préserver le creux minimal (42)");

    const doc = createMinimalDocument();
    const host = doc.createElement("div");
    const chart = mountLineChart(host, {
      doc,
      series: [{ label: "Watts", unit: "W", data: raw }],
      bands: [{ yMin: 220, yMax: 280, color: "rgba(95,168,238,0.12)", label: "SV1-SV2" }],
    });
    assert.ok(host.children.length > 0);
    chart.destroy();
    assert.equal(host.children.length, 0);
  });

  it("monte/démonte les 3 vues Pilotage natives (dont MacroDroid ?source=garmin)", async () => {
    const doc = createMinimalDocument();
    const store = new Map();
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const fakeBundle = {
      context_metrics: { thresholds: { eftp_watts: { value: 310 }, sv1_watts: { value: 235 }, sv2_watts: { value: 285 } } },
      blood_biomarkers: [{ sample_date: "2026-11-15", biomarker: "Ferritine", value: 92, unit: "ng/mL" }],
    };

    const c1 = doc.createElement("section");
    await physioView.mount(c1, { doc, storageImpl: storage, queryString: "source=garmin", getBundle: () => fakeBundle });
    assert.ok(c1.textContent.includes("Garmin"));
    physioView.unmount();
    assert.equal(c1.children.length, 0);

    const c2 = doc.createElement("section");
    await glycoView.mount(c2, { doc, storageImpl: storage, getBundle: () => fakeBundle });
    assert.ok(c2.children.length > 0);
    glycoView.unmount();
    assert.equal(c2.children.length, 0);

    const c3 = doc.createElement("section");
    await plannerView.mount(c3, { doc, storageImpl: storage, getBundle: () => fakeBundle });
    assert.ok(c3.children.length > 0);
    plannerView.unmount();
    assert.equal(c3.children.length, 0);
  });
});

describe("Lot 5 (Gate C) — Miroir adaptation offline, Coach IA structuré & SW v15", () => {
  it("calcule les adaptations déterministes RED/AMBER/GREEN + 5 interférences hors-ligne sans réseau", () => {
    const planned = { title: "Seuil SV2 3x12", domain: "cycling", target_duration_s: 5400, target_tss: 100 };

    const green = computeLocalDailyAdaptation({
      dailyState: { hrv_z_28d: 0.4, rhr_z_28d: -0.2, handgrip_z_28d: 0.3, wblt_asym_z_28d: 0.0, ankle_stiffness: 1 },
      ledger: { readinessFlags: {}, interferenceTimestamps: {} },
      plannedSession: planned,
      thresholds: { sv1_watts: 230 },
    });
    assert.equal(green.decision, "KEEP");

    const snaRed = computeLocalDailyAdaptation({
      dailyState: { hrv_z_28d: -1.9 },
      ledger: { readinessFlags: {}, interferenceTimestamps: {} },
      plannedSession: planned,
      thresholds: { sv1_watts: 230 },
    });
    assert.equal(snaRed.decision, "SUBSTITUTE");
    assert.equal(snaRed.reason_code, "SNA_RED");
    assert.equal(snaRed.adapted_session.blocked_intensity, "> SV2");

    const sncRed = computeLocalDailyAdaptation({
      dailyState: { hrv_z_28d: 0.2, handgrip_z_28d: -1.8 },
      ledger: { readinessFlags: {}, interferenceTimestamps: {} },
      plannedSession: planned,
    });
    assert.equal(sncRed.decision, "SUBSTITUTE");
    assert.equal(sncRed.reason_code, "SNC_RED");

    const tendonRed = computeLocalDailyAdaptation({
      dailyState: { hrv_z_28d: 0.2, ankle_stiffness: 4 },
      ledger: { readinessFlags: {}, interferenceTimestamps: {} },
      plannedSession: planned,
    });
    assert.equal(tendonRed.decision, "SUBSTITUTE");
    assert.equal(tendonRed.reason_code, "TENDON_RED");

    const amber = computeLocalDailyAdaptation({
      dailyState: { hrv_z_28d: -1.0 },
      ledger: { readinessFlags: {}, interferenceTimestamps: {} },
      plannedSession: planned,
    });
    assert.equal(amber.decision, "ADJUST");
    assert.equal(amber.adapted_session.target_tss, 85);

    const nowMs = Date.parse("2026-12-13T12:00:00.000Z");
    const locked = computeLocalDailyAdaptation({
      dailyState: { hrv_z_28d: 0.3 },
      ledger: {
        readinessFlags: {},
        interferenceTimestamps: { lastKbox: { at: "2026-12-13T08:00:00.000Z" } },
      },
      plannedSession: planned,
      nowMs,
    });
    assert.equal(locked.decision, "ADJUST");
    assert.equal(locked.reason_code, "KBOX_HEAVY_TO_KEY_OR_RUN");
  });

  it("valide strictement le schéma JSON structuré Coach IA et borne le ContextPack < 12 Ko", () => {
    const validPayload = {
      rationale_metrics: [{ metric: "HRV z", value: "-1.6", impact: "RED" }],
      modifications: ["Remplacer Seuil SV2 par Zone 1 < 65% SV1"],
      session_payload: { title: "Zone 1 + WebBreath", domain: "recovery", target_duration_s: 1800, target_tss: 20 },
    };
    assert.equal(validateAgainstResponseSchema(validPayload, plannerView.COACH_ADAPTATION_SCHEMA), true);
    assert.throws(
      () => validateAgainstResponseSchema({ rationale_metrics: [] }, plannerView.COACH_ADAPTATION_SCHEMA),
      /Champ requis manquant/
    );

    const pack = plannerView.buildCompactCoachContextPack(
      { meta: { as_of: "2026-12-13" }, context_metrics: { thresholds: { eftp_watts: { value: 308 } } } },
      { readinessFlags: { sna: "GREEN", snc: "GREEN", tendon: "GREEN" } }
    );
    assert.ok(JSON.stringify(pack).length < 12 * 1024);
  });
});

describe("Lot 6 — Intégration E2E des 14 vues SPA + Cockpit, Sync 1-clic & Chart état vide", () => {
  it("monte et démonte proprement les 14 modules du registre + cockpitView sans erreur ni fuite DOM", async () => {
    const registry = JSON.parse(readUtf8("config/modules.registry.json"));
    assert.equal(registry.modules.length, 14);

    const doc = createMinimalDocument();
    const store = new Map();
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const player = createSessionPlayer({
      nowFn: () => 0,
      rafFn: () => 1,
      cancelRafFn: () => {},
      navigatorRef: null,
    });
    const fakeBundle = {
      meta: { as_of: "2026-12-14" },
      context_metrics: { thresholds: { eftp_watts: { value: 310 }, sv1_watts: { value: 235 }, sv2_watts: { value: 285 } } },
      cockpit_today: { axes: { sna: { status: "GREEN", hrv_z_28d: 0.3 }, snc: { status: "GREEN" }, tendon: { status: "GREEN" } } },
      blood_biomarkers: [{ sample_date: "2026-12-10", marker: "Ferritine", value: 88, unit: "ng/mL", ref_low: 50, ref_high: 150 }],
      adherence_summary: { total: 4, done: 3, partial: 1, missed: 0, planned: 0, adherence_rate_pct: 75 },
    };

    const allViews = [
      { id: "cockpit", spec: "../modules/readiness/cockpitView.js" },
      ...registry.modules.map((m) => ({ id: m.id, spec: `../${m.nativeModule.replace(/^\.\//, "")}` })),
    ];

    for (const v of allViews) {
      const mod = await import(v.spec);
      assert.equal(typeof mod.mount, "function", `${v.id} doit exporter mount()`);
      assert.equal(typeof mod.unmount, "function", `${v.id} doit exporter unmount()`);
      const host = doc.createElement("section");
      await mod.mount(host, {
        doc,
        storageImpl: storage,
        sessionPlayer: player,
        getBundle: () => fakeBundle,
        getDataMode: () => DATA_MODES.OFFLINE_CACHE,
      });
      assert.ok(host.children.length > 0, `${v.id} doit rendre du DOM natif`);
      mod.unmount();
      assert.equal(host.children.length, 0, `${v.id}.unmount() doit vider le conteneur`);
    }
    player.stop();
  });

  it("gère l'état vide de chartCanvas et triggerLakehouseSync (200 + 409)", async () => {
    const doc = createMinimalDocument();
    const emptyHost = doc.createElement("div");
    const emptyChart = mountLineChart(emptyHost, { doc, series: [{ label: "Vide", data: [] }] });
    assert.ok(emptyHost.textContent.includes("Aucune donnée numérique"));
    emptyChart.destroy();
    assert.equal(emptyHost.children.length, 0);

    const store = new Map();
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    storage.setItem(
      VAULT_KEY,
      JSON.stringify({ sportCoreUrl: "http://127.0.0.1:8091", sportCoreToken: "tok-test-sync" })
    );

    const db = createSportHubDb({ idb: null });
    let nextStatus = 200;
    const client = createDataClient({
      db,
      storageImpl: storage,
      fetchImpl: async () => ({
        ok: nextStatus === 200,
        status: nextStatus,
        json: async () => ({
          ok: true,
          synced_at: "2026-12-14T07:00:00Z",
          summary: { intervals: "ok" },
          bootstrap: { meta: { as_of: "2026-12-14" } },
        }),
      }),
    });

    const okRes = await client.triggerLakehouseSync();
    assert.equal(okRes.ok, true);
    assert.equal(okRes.bundle.meta.as_of, "2026-12-14");

    nextStatus = 409;
    await assert.rejects(() => client.triggerLakehouseSync(), /déjà en cours/);
  });
});

describe("Lot 6b — Layout PC/Mobile, Finition Pro & Cockpit SNAPSHOT_UPDATED", () => {
  it("supprime tout jargon technique (Lot 3/4, hors iframe, 1 commit) du registre et des vues", () => {
    const registryRaw = fs.readFileSync(path.join(HUB_ROOT, "config/modules.registry.json"), "utf8");
    assert.doesNotMatch(registryRaw, /Lot\s+[234]/i);
    const cockpitRaw = fs.readFileSync(path.join(HUB_ROOT, "modules/readiness/cockpitView.js"), "utf8");
    assert.doesNotMatch(cockpitRaw, /hors iframe/i);
    assert.doesNotMatch(cockpitRaw, /1 commit/i);
    assert.match(cockpitRaw, /Tests individuels/);
    assert.match(cockpitRaw, /Accès rapide/);
    assert.match(cockpitRaw, /1 test par étape/);
    assert.match(cockpitRaw, /Enregistrer & Suivant/);
  });

  it("impose le rail desktop margin-left: 216px et la barre basse mobile repeat(3, minmax(0, 1fr))", () => {
    const css = fs.readFileSync(path.join(HUB_ROOT, "styles.css"), "utf8");
    assert.match(css, /margin-left:\s*216px\s*;/);
    assert.match(css, /width:\s*calc\(100%\s*-\s*216px\)\s*;/);
    assert.match(css, /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)\s*;/);
    assert.match(css, /overflow-x:\s*clip\s*;/);
  });

  it("rafraîchit automatiquement cockpitView dès la réception de SNAPSHOT_UPDATED", async () => {
    const doc = createMinimalDocument();
    const host = doc.createElement("section");
    const store = new Map();
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const bridge = createHubBridge({ source: "test-lot6b", BroadcastChannelImpl: null, windowImpl: null });

    let liveBundle = null;
    let liveMode = DATA_MODES.OFFLINE_CACHE;

    await cockpitView.mount(host, {
      doc,
      bridge,
      storageImpl: storage,
      getBundle: () => liveBundle,
      getDataMode: () => liveMode,
    });

    assert.ok(host.textContent.includes("Mode local"));
    assert.ok(!host.textContent.includes("eFTP 400"));

    // Simule l'arrivée asynchrone du bundle LIVE_PC + publication SNAPSHOT_UPDATED
    liveMode = DATA_MODES.LIVE_PC;
    liveBundle = {
      meta: { as_of: "2026-12-14" },
      context_metrics: {
        thresholds: {
          eftp_watts: { value: 400, unit: "W" },
          sv1_watts: { value: 268, unit: "W" },
          sv2_watts: { value: 355, unit: "W" },
        },
      },
      cockpit_today: {
        as_of: "2026-12-14",
        axes: {
          sna: {
            status: "GREEN",
            hrv_latest: 72,
            hrv_z_28d: 0.45,
            resting_hr_latest: 47,
            rhr_z_28d: -0.2,
            measured_date: "2026-12-14",
            is_today: true,
          },
          snc: { status: "UNMEASURED" },
          tendon: { status: "GREEN", ankle_stiffness_latest: 2, measured_date: "2026-12-14", is_today: true },
        },
      },
    };
    bridge.publish(HUB_EVENTS.SNAPSHOT_UPDATED, { mode: DATA_MODES.LIVE_PC });

    assert.ok(host.textContent.includes("Lakehouse PC"));
    assert.ok(host.textContent.includes("eFTP 400 W"));
    assert.ok(host.textContent.includes("SV1 268 W"));
    assert.ok(host.textContent.includes("SV2 355 W"));
    assert.ok(host.textContent.includes("HRV 72 ms"));

    cockpitView.unmount();
    bridge.close();
  });
});

describe("Lot 6c — Token PC requis, WebStrength SVG, WebMental titres FR, Telemetry seuils réels & SW Network-First", () => {
  it("détecte TOKEN_REQUIRED quand /api/v1/health = 200 mais token absent ou /bootstrap = 401", async () => {
    const map = new Map();
    const store = {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };
    const vaultApi = createVault();
    vaultApi.saveVault({ sportCoreUrl: "http://127.0.0.1:8091", sportCoreToken: "" }, store);
    const db = createSportHubDb({ preferIndexedDb: false });
    const fakeFetch = async (url) => {
      if (String(url).endsWith("/api/v1/health")) {
        return { ok: true, status: 200, json: async () => ({ status: "ok", db_exists: true }) };
      }
      return { ok: false, status: 401, json: async () => ({ detail: "unauthorized" }) };
    };
    const client = createDataClient({ db, storageImpl: store, fetchImpl: fakeFetch });
    const res = await client.syncDataSource();
    assert.equal(res.mode, DATA_MODES.TOKEN_REQUIRED);
  });

  it("WebMental affiche les vrais titres FR du catalogue (0 ID snake_case brut)", async () => {
    const doc = createMinimalDocument();
    const host = doc.createElement("div");
    await webmentalView.mount(host, { doc });
    const text = host.textContent || "";
    assert.ok(text.includes("Amorçage PETTLEP"), "Titre FR attendu absent dans WebMental");
    assert.equal(/\bpre_comp_pettlep_\w+|\bin_crisis_\w+|\bcns_decomp_\w+/.test(text), false, `ID snake_case brut trouvé: ${text}`);
    webmentalView.unmount();
  });

  it("PhysioPulse Telemetry n'affiche jamais de seuils inventés (230/285/305/350) quand le bootstrap est vide", async () => {
    const doc = createMinimalDocument();
    const host = doc.createElement("div");
    await physioView.mount(host, {
      doc,
      getBundle: () => null,
      getDataMode: () => DATA_MODES.OFFLINE_CACHE,
    });
    const text = host.textContent || "";
    assert.equal(text.includes("230 W"), false);
    assert.equal(text.includes("285 W"), false);
    assert.equal(text.includes("305 W"), false);
    assert.equal(text.includes("350 W"), false);
    assert.ok(text.includes("—"));
    physioView.unmount();
  });

  it("WebStrength résout les vrais fichiers SVG assets/exos/*.svg présents sur disque", async () => {
    const doc = createMinimalDocument();
    const host = doc.createElement("div");
    await webstrengthView.mount(host, { doc });
    const imgs = [];
    const walk = (n) => {
      if (n.tagName === "IMG") imgs.push(n);
      for (const c of n.children || []) walk(c);
    };
    walk(host);
    assert.ok(imgs.length >= 1, "Aucune image SVG trouvée dans WebStrength");
    for (const img of imgs) {
      const src = String(img.getAttribute("src") || "");
      assert.ok(src.includes("modules/seances/webstrength/assets/exos/"), `Chemin SVG inattendu: ${src}`);
      assert.ok(existsRel(src), `Fichier SVG inexistant sur disque: ${src}`);
    }
    webstrengthView.unmount();
  });
});

describe("Amélioration Readiness Mobile — CMJ Ledger/Bridge, Fallback Vault, Feedback & Mode Focus", () => {
  function createMemStorage(initialEntries = []) {
    const map = new Map(initialEntries);
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => {
        map.set(k, String(v));
      },
      removeItem: (k) => {
        map.delete(k);
      },
    };
  }

  it("raccorde CMJ au ledger ECOSYSTEM_ACTIVITY_LEDGER_V1 (snc/tendon/updatedAt, source=direct) et diffuse via hubBridge", async () => {
    const storage = createMemStorage();
    const bridge = createHubBridge({ source: "test-shell", BroadcastChannelImpl: null, windowImpl: null });
    const received = [];
    bridge.subscribe((msg) => received.push(msg));

    const res = await commitReadinessMeasurement({
      sourceModule: "cmj",
      eventType: "cmj",
      dateIso: "2026-12-14",
      payload: { jh_mean_cm: 37.1, cv_pct: 1.4, flag: "GREEN" },
      ledgerFlags: { snc: "GREEN", tendon: "GREEN" },
      intervalsPatch: { CMJHeight: 37.1 },
      localConfigKey: "cmj_intervals_cfg_v1",
      dataClient: { enqueueUnifiedEvent: async () => ({ queued: true, flushed: false }) },
      bridge,
      storageImpl: storage,
    });

    const ledger = readEcosystemLedger(storage);
    assert.equal(ledger.readinessFlags.snc, "GREEN");
    assert.equal(ledger.readinessFlags.tendon, "GREEN");
    assert.equal(ledger.readinessMeta.snc.source, "direct");
    assert.equal(ledger.readinessMeta.tendon.source, "direct");
    assert.ok(ledger.readinessFlags.updatedAt, "readinessFlags.updatedAt doit être renseigné dans le ledger");
    assert.equal(res.ledger.readinessFlags.snc, "GREEN");
    assert.ok(
      received.some(
        (m) =>
          m.type === HUB_EVENTS.LEDGER_UPDATED &&
          m.payload.sourceModule === "cmj" &&
          Boolean(m.payload.updatedAt)
      ),
      "hubBridge doit diffuser LEDGER_UPDATED avec updatedAt pour cmj"
    );
    bridge.close();
  });

  it("bascule proprement sur GLOBAL_ATHLETE_VAULT_V1 quand la config locale module est vide et préserve la config locale si renseignée", () => {
    const vaultData = JSON.stringify({
      INTERVALS_ATHLETE_ID: "i999999",
      INTERVALS_API_KEY: "vault-secret-key",
    });

    // 1. Config locale absente -> fallback vault
    const storageVaultOnly = createMemStorage([[VAULT_KEY, vaultData]]);
    const fromVault = resolveIntervalsCredentials({
      localConfigKey: "cmj_intervals_cfg_v1",
      storageImpl: storageVaultOnly,
    });
    assert.equal(fromVault.configured, true);
    assert.equal(fromVault.source, "vault");
    assert.equal(fromVault.athleteId, "i999999");
    assert.equal(fromVault.apiKey, "vault-secret-key");

    // 2. Config locale présente mais vide -> fallback vault
    const storageEmptyLocal = createMemStorage([
      [VAULT_KEY, vaultData],
      ["neuro_cfg", JSON.stringify({ athlete: "", apikey: "" })],
    ]);
    const fallbackFromEmpty = resolveIntervalsCredentials({
      localConfigKey: "neuro_cfg",
      storageImpl: storageEmptyLocal,
    });
    assert.equal(fallbackFromEmpty.configured, true);
    assert.equal(fallbackFromEmpty.source, "vault");
    assert.equal(fallbackFromEmpty.athleteId, "i999999");

    // 3. Config locale renseignée -> prioritaire et préservée
    const storageLocal = createMemStorage([
      [VAULT_KEY, vaultData],
      ["cmj_intervals_cfg_v1", JSON.stringify({ athleteId: "i123456", apiKey: "local-key" })],
    ]);
    const fromLocal = resolveIntervalsCredentials({
      localConfigKey: "cmj_intervals_cfg_v1",
      storageImpl: storageLocal,
    });
    assert.equal(fromLocal.configured, true);
    assert.equal(fromLocal.source, "local");
    assert.equal(fromLocal.athleteId, "i123456");
    assert.equal(fromLocal.apiKey, "local-key");
  });

  it("formate des messages de statut explicites (succès, hors-ligne, erreur HTTP) et calcule frames240/QC CMJ", () => {
    assert.equal(cmjView.framesToFlightTimeMs(132, 240), 550);
    assert.equal(cmjView.evaluateCmjQuality(2.1, 3).tone, "ok");
    assert.equal(cmjView.evaluateCmjQuality(6.2, 3).tone, "error");

    const okFb = formatReadinessFeedback("CMJ 37.1 cm (GREEN)", {
      ledger: { updatedAt: "2026-12-14T08:00:00Z" },
      outbox: { flushed: true },
      intervals: { ok: true, skipped: false, offline: false, message: "Synchronisé Intervals.icu (2026-12-14)" },
    });
    assert.equal(okFb.tone, "ok");
    assert.match(okFb.text, /Ledger OK/);
    assert.match(okFb.text, /Synchronisé Intervals\.icu/);

    const offlineFb = formatReadinessFeedback("Neuro 215 ms (SNC GREEN)", {
      ledger: { updatedAt: "2026-12-14T08:00:00Z" },
      outbox: { flushed: false },
      intervals: { ok: false, skipped: true, offline: true, message: "Hors-ligne : enregistré localement." },
    });
    assert.equal(offlineFb.tone, "warn");
    assert.match(offlineFb.text, /Hors-ligne/);

    const errFb = formatReadinessFeedback("CMJ 37.1 cm (GREEN)", {
      ledger: { updatedAt: "2026-12-14T08:00:00Z" },
      outbox: { flushed: false },
      intervals: { ok: false, skipped: false, offline: false, message: "Erreur Intervals.icu (HTTP 401)" },
    });
    assert.equal(errFb.tone, "error");
    assert.match(errFb.text, /HTTP 401/);
  });

  it("préserve zéro overflow:hidden sur ancêtre sticky en mode focus et nettoie setFocusMode au unmount Neuro", async () => {
    const css = readUtf8("styles.css");
    assert.equal(
      /body\.hub-focus-mode\s*\{[^}]*overflow:\s*hidden/.test(css),
      false,
      "body.hub-focus-mode ne doit jamais appliquer overflow: hidden (collision sticky)"
    );

    const doc = createMinimalDocument();
    const host = doc.createElement("div");
    const focusStates = [];
    await neuroView.mount(host, {
      doc,
      storageImpl: createMemStorage(),
      setFocusMode: (active) => focusStates.push(active),
    });
    neuroView.unmount();
    assert.equal(focusStates.at(-1), false, "neuroView.unmount() doit toujours désactiver le mode focus");
  });
});

describe("Courbes historiques & métriques synthétiques des tests (shared/testHistoryWidget.js)", () => {
  it("calcule correctement les métriques historiques (fenêtres 14j/30j/90j/Tout, sens normal et inversé)", async () => {
    const {
      normalizeHistoryEntries,
      filterPointsByWindow,
      computeHistoryMetrics,
    } = await import("../shared/testHistoryWidget.js");

    const nowMs = Date.UTC(2026, 11, 14, 12, 0, 0); // 2026-12-14
    const raw = [
      { date: "2026-12-14", jhMean: 41.2, cvPct: 1.8 },
      { date: "2026-12-08", jhMean: 39.0, cvPct: 2.4 },
      { date: "2026-11-20", jhMean: 38.0, cvPct: 3.0 },
      { date: "2026-08-01", jhMean: 35.0, cvPct: 2.0 },
    ];

    const normalized = normalizeHistoryEntries(raw, { getValue: (x) => x.jhMean });
    assert.equal(normalized.length, 4);
    assert.equal(normalized[0].dateLabel, "2026-08-01");
    assert.equal(normalized[3].dateLabel, "2026-12-14");

    assert.equal(filterPointsByWindow(normalized, 14, nowMs).length, 2);
    assert.equal(filterPointsByWindow(normalized, 30, nowMs).length, 3);
    assert.equal(filterPointsByWindow(normalized, 90, nowMs).length, 3);
    assert.equal(filterPointsByWindow(normalized, 0, nowMs).length, 4);

    const m30 = computeHistoryMetrics(filterPointsByWindow(normalized, 30, nowMs), {
      lowerIsBetter: false,
      secondaryValues: [3.0, 2.4, 1.8],
    });
    assert.equal(m30.count, 3);
    assert.equal(m30.latest, 41.2);
    assert.equal(m30.best, 41.2);
    assert.ok(Math.abs(m30.deltaPrev - 2.2) < 1e-6);
    assert.equal(m30.trend, "up");
    assert.equal(m30.trendTone, "ok");
    assert.equal(m30.secondaryLatest, 1.8);
    assert.ok(Math.abs(m30.secondaryMean - 2.4) < 1e-6);

    // Sens inversé (ex: Neuro PVT-B en ms : baisse = amélioration)
    const pvtPts = normalizeHistoryEntries(
      [
        { date: "2026-12-10", pvtMedian: 265 },
        { date: "2026-12-14", pvtMedian: 235 },
      ],
      { getValue: (x) => x.pvtMedian }
    );
    const mPvt = computeHistoryMetrics(pvtPts, { lowerIsBetter: true, targetValue: 260 });
    assert.equal(mPvt.best, 235);
    assert.equal(mPvt.deltaPrev, -30);
    assert.equal(mPvt.trend, "down");
    assert.equal(mPvt.trendTone, "ok");
    assert.equal(mPvt.deltaTarget, -25);
  });

  it("affiche un état vide explicite (0 ou 1 mesure) et se met à jour en direct à l'ajout d'une mesure et via hubBridge", async () => {
    const { mountTestHistoryWidget } = await import("../shared/testHistoryWidget.js");
    const doc = createMinimalDocument();
    const host = doc.createElement("div");
    const bridge = createHubBridge({ source: "test-history", BroadcastChannelImpl: null, windowImpl: null });
    const nowMs = Date.UTC(2026, 11, 14, 12, 0, 0);

    let data = [];
    const widget = mountTestHistoryWidget(host, {
      title: "Test CMJ",
      unit: "cm",
      decimals: 1,
      getData: () => data,
      getValue: (x) => x.jhMean,
      emptyMessage: "Aucune mesure CMJ disponible.",
      bridge,
      nowProvider: () => nowMs,
      doc,
    });

    assert.ok(host.textContent.includes("Aucune mesure CMJ disponible."));

    // 1 seule mesure -> message explicite
    data = [{ date: "2026-12-12", jhMean: 38.5 }];
    widget.update();
    assert.ok(host.textContent.includes("1 mesure Intervals.icu"));
    assert.ok(host.textContent.includes("38.5 cm"));

    // Ajout d'une 2e mesure + notification hubBridge -> courbe Canvas rendue et KPI mis à jour
    data = [
      { date: "2026-12-14", jhMean: 40.5 },
      { date: "2026-12-12", jhMean: 38.5 },
    ];
    bridge.notifyLedgerUpdated({ sourceModule: "cmj" });
    assert.ok(host.textContent.includes("40.5 cm"));
    assert.ok(host.textContent.includes("+2.0 cm"));
    assert.ok(!host.textContent.includes("1 mesure Intervals.icu"));

    // Nettoyage complet au destroy()
    widget.destroy();
    assert.equal(host.children.length, 0);
    bridge.close();
  });

  it("met à jour la courbe dans handgrip/view.js et respecte les garde-fous DOM/CSS/SW", async () => {
    const widgetSrc = readUtf8("shared/testHistoryWidget.js");
    assert.doesNotMatch(widgetSrc, /\.innerHTML\s*=/);
    assert.doesNotMatch(widgetSrc, /\.outerHTML\s*=/);
    assert.doesNotMatch(widgetSrc, /\son[a-z]+\s*=\s*["']/i);

    const swSrc = readUtf8("sw.js");
    assert.match(swSrc, /\.\/shared\/testHistoryWidget\.js/);

    const css = readUtf8("styles.css");
    assert.equal(/\.history-widget-[^{]*\{[^}]*overflow:\s*hidden/.test(css), false);

    // Vérifie le montage + démontage propre d'une vue Readiness enrichie avec historique existant
    const doc = createMinimalDocument();
    const host = doc.createElement("div");
    const store = new Map();
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const { recordConfirmedIntervalsEntry } = await import("../shared/testHistorySync.js");
    recordConfirmedIntervalsEntry(
      "handgrip",
      { date: "2026-12-14", left: 54.0, right: 55.0, mean: 54.5, asymPct: 1.8 },
      storage
    );
    recordConfirmedIntervalsEntry(
      "handgrip",
      { date: "2026-12-10", left: 52.0, right: 53.0, mean: 52.5, asymPct: 1.9 },
      storage
    );
    const hgView = await import("../modules/readiness/handgrip/view.js");
    await hgView.mount(host, { doc, storageImpl: storage });
    assert.ok(host.textContent.includes("Évolution Handgrip"));
    assert.ok(host.textContent.includes("54.5 kg"));
    hgView.unmount();
    assert.equal(host.children.length, 0);
  });
});

describe("NeuroReadiness 90s — Protocole unique & Historique Intervals.icu", () => {
  it("supprime le mode PVT-B Rapide (10 essais) et conserve le protocole unique 90s", () => {
    const neuroSrc = readUtf8("modules/readiness/neuro-readiness/view.js");
    assert.doesNotMatch(neuroSrc, /PVT-B Rapide|QUICK_TRIALS|btnModeQuick|btnModeCombo|protocolMode/);
    assert.match(neuroSrc, /PVT 60s \+ Stroop 30s/);
    assert.match(neuroSrc, /✕ Quitter/);

    const cockpitSrc = readUtf8("modules/readiness/cockpitView.js");
    assert.doesNotMatch(cockpitSrc, /Réflexes 10 essais/);
  });

  it("extrait et fusionne/déduplique proprement les mesures Neuro depuis Intervals.icu Wellness", () => {
    const remote = neuroView.extractNeuroEntriesFromIntervalsWellness([
      { id: "2026-12-10", PvtMedian: 242, PvtLapses: 0, StroopIES: 615, CognitiveZ: 0.45 },
      { id: "2026-12-12", PvtMedian: 258, PvtLapses: 1, StroopIES: 660, CognitiveZ: -0.3 },
      { id: "2026-12-11", restingHR: 48 }, // sans PvtMedian -> ignoré
    ]);
    assert.equal(remote.length, 2);
    assert.equal(remote[0].date, "2026-12-10");
    assert.equal(remote[0].pvtMedian, 242);
    assert.equal(remote[0].stroopIES, 615);
    assert.equal(remote[1].flag, "AMBER");

    const local = [
      { date: "2026-12-12", pvtMedian: 255, pvtSpeed: 3.92, pvtLapses: 0, falseStarts: 1, flag: "GREEN", source: "local" },
      { date: "2026-12-14", pvtMedian: 230, pvtSpeed: 4.35, pvtLapses: 0, falseStarts: 0, flag: "GREEN", source: "local" },
    ];
    const merged = neuroView.mergeNeuroHistory(local, remote);
    assert.equal(merged.length, 3);
    assert.equal(merged[0].date, "2026-12-14");
    // Déduplication 2026-12-12 : priorité local (pvtMedian=255, pvtSpeed=3.92) + enrichissement StroopIES Intervals
    const d12 = merged.find((x) => x.date === "2026-12-12");
    assert.equal(d12.pvtMedian, 255);
    assert.equal(d12.pvtSpeed, 3.92);
    assert.equal(d12.stroopIES, 660);
    assert.equal(merged[2].date, "2026-12-10");
  });

  it("charge l'historique Intervals.icu dans neuro-readiness/view.js et gère hors-ligne / sans identifiants", async () => {
    const makeStore = () => {
      const m = new Map();
      return {
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
      };
    };

    // 1. Sans identifiants -> skipped proprement
    const noCredsRes = await neuroView.syncNeuroHistoryFromIntervals({ storageImpl: makeStore() });
    assert.equal(noCredsRes.skipped, true);
    assert.equal(noCredsRes.imported, 0);

    // 2. Avec vault configuré mais hors-ligne -> offline = true
    const offlineStore = makeStore();
    offlineStore.setItem(
      "GLOBAL_ATHLETE_VAULT_V1",
      JSON.stringify({ INTERVALS_ATHLETE_ID: "i999", INTERVALS_API_KEY: "secret-key" })
    );
    const offlineRes = await neuroView.syncNeuroHistoryFromIntervals({
      storageImpl: offlineStore,
      navigatorImpl: { onLine: false },
    });
    assert.equal(offlineRes.offline, true);
    assert.equal(offlineRes.skipped, true);

    // 3. Avec vault configuré et fetch Intervals.icu -> alimente neuro_history et la vue montée
    const liveStore = makeStore();
    liveStore.setItem(
      "GLOBAL_ATHLETE_VAULT_V1",
      JSON.stringify({ INTERVALS_ATHLETE_ID: "i999", INTERVALS_API_KEY: "secret-key" })
    );
    let requestedUrl = "";
    const mockFetch = async (url) => {
      requestedUrl = String(url);
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => [
          { id: "2026-12-10", PvtMedian: 248, PvtLapses: 0, StroopIES: 620, CognitiveZ: 0.2 },
          { id: "2026-12-14", PvtMedian: 232, PvtLapses: 0, StroopIES: 590, CognitiveZ: 0.7 },
        ],
      };
    };

    const doc = createMinimalDocument();
    const host = doc.createElement("div");
    await neuroView.mount(host, {
      doc,
      storageImpl: liveStore,
      fetchImpl: mockFetch,
      navigatorImpl: { onLine: true },
    });
    // Laisse la synchro asynchrone lancée au mount se terminer
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.match(requestedUrl, /intervals\.icu\/api\/v1\/athlete\/i999\/wellness\?oldest=/);
    assert.ok(host.textContent.includes("232 ms"));
    assert.ok(host.textContent.includes("248 ms"));
    assert.ok(!host.textContent.includes("PVT-B Rapide"));
    const saved = JSON.parse(liveStore.getItem("neuro_history") || "[]");
    assert.equal(saved.length, 2);

    neuroView.unmount();
    assert.equal(host.children.length, 0);
  });
});

describe("Isolation 1 test par écran & Sync courbes Intervals.icu tous tests", () => {
  function findNodes(root, predicate, acc = []) {
    if (!root || typeof root !== "object") return acc;
    if (predicate(root)) acc.push(root);
    const kids = Array.isArray(root.children) ? root.children : [];
    for (const c of kids) findNodes(c, predicate, acc);
    return acc;
  }

  function makeMemoryStorage() {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    };
  }

  it("isole 1 seul test actif par étape dans cockpitView.js (Précédent / Passer / Suivant)", async () => {
    const doc = createMinimalDocument();
    const host = doc.createElement("div");
    const storage = makeMemoryStorage();

    await cockpitView.mount(host, { doc, storageImpl: storage });

    // Étape 1 : Handgrip seul présent, WBLT / PVT / CMJ absents
    assert.equal(findNodes(host, (n) => n.id === "ckHgL").length, 1);
    assert.equal(findNodes(host, (n) => n.id === "ckHgR").length, 1);
    assert.equal(findNodes(host, (n) => n.id === "ckWbltL").length, 0);
    assert.equal(findNodes(host, (n) => n.id === "ckPvt").length, 0);
    assert.equal(findNodes(host, (n) => n.id === "ckCmj").length, 0);

    // Clic sur « Passer » -> Étape 2 : WBLT seul présent, Handgrip absent
    const skipBtn = findNodes(host, (n) => n.tagName === "BUTTON" && n.dataset?.action === "skip")[0];
    assert.ok(skipBtn, "Bouton Passer introuvable");
    skipBtn.dispatchEvent({ type: "click" });

    assert.equal(findNodes(host, (n) => n.id === "ckHgL").length, 0);
    assert.equal(findNodes(host, (n) => n.id === "ckWbltL").length, 1);
    assert.equal(findNodes(host, (n) => n.id === "ckPvt").length, 0);
    assert.equal(findNodes(host, (n) => n.id === "ckCmj").length, 0);

    // Clic sur « Précédent » -> retour à Handgrip seul
    const prevBtn = findNodes(host, (n) => n.tagName === "BUTTON" && n.dataset?.action === "prev")[0];
    assert.ok(prevBtn, "Bouton Précédent introuvable");
    prevBtn.dispatchEvent({ type: "click" });

    assert.equal(findNodes(host, (n) => n.id === "ckHgL").length, 1);
    assert.equal(findNodes(host, (n) => n.id === "ckWbltL").length, 0);

    cockpitView.unmount();
    assert.equal(host.children.length, 0);
  });

  it("isole Pacer/RMT et Test BOLT dans webbreath/view.js (1 seul mode actif à la fois)", async () => {
    const doc = createMinimalDocument();
    const host = doc.createElement("div");
    const storage = makeMemoryStorage();

    await webbreathView.mount(host, { doc, storageImpl: storage });
    // Par défaut : mode pacer uniquement (champ BOLT absent du DOM)
    assert.equal(findNodes(host, (n) => n.dataset?.activeTest === "pacer").length, 1);
    assert.equal(findNodes(host, (n) => n.id === "wbBoltInput").length, 0);

    // Bascule sur « Test BOLT » : seul BOLT actif, Pacer absent
    const boltBtn = findNodes(host, (n) => n.tagName === "BUTTON" && n.dataset?.mode === "bolt")[0];
    assert.ok(boltBtn, "Bouton mode Test BOLT introuvable");
    boltBtn.dispatchEvent({ type: "click" });

    assert.equal(findNodes(host, (n) => n.dataset?.activeTest === "bolt").length, 1);
    assert.equal(findNodes(host, (n) => n.dataset?.activeTest === "pacer").length, 0);
    assert.equal(findNodes(host, (n) => n.id === "wbBoltInput").length, 1);

    webbreathView.unmount();
    assert.equal(host.children.length, 0);
  });

  it("extrait, fusionne et synchronise l'historique Intervals.icu sur tous les tests (CMJ, Handgrip, WBLT, Neuro, BOLT, T6-T7)", async () => {
    const syncMod = await import("../shared/testHistorySync.js");

    // 1. Extraction & fusion/déduplication CMJ + Handgrip + WBLT
    const wellnessRows = [
      { id: "2026-12-10", CMJHeight: 37.5, CmjCvPct: 2.1, HandgripGauche: 51.0, HandgripDroit: 53.0, WBLTG: 11.2, WBLTD: 11.6, RaideurCheville: 2, PvtMedian: 245, BoltScore: 34, T6T7Relief: 4 },
      { id: "2026-12-13", CMJHeight: 39.2, CmjCvPct: 1.8, HandgripGauche: 53.5, HandgripDroit: 54.5, WBLTG: 11.5, WBLTD: 11.8, RaideurCheville: 2, PvtMedian: 235, BoltScore: 38, T6T7Relief: 5 },
    ];

    const cmjRemote = syncMod.extractTestEntriesFromWellness("cmj", wellnessRows);
    assert.equal(cmjRemote.length, 2);
    assert.equal(cmjRemote[1].jhMean, 39.2);

    // Priorité aux détails locaux (trials: 3) + enrichissement distant sans doublon sur la même date
    const cmjMerged = syncMod.mergeTestHistory(
      "cmj",
      [{ date: "2026-12-13", jhMean: 39.4, trials: 3 }],
      cmjRemote
    );
    assert.equal(cmjMerged.length, 2);
    assert.equal(cmjMerged[0].jhMean, 39.4);
    assert.equal(cmjMerged[0].trials, 3);
    assert.equal(cmjMerged[0].cvPct, 1.8);

    // 2. Fallback FLAT_KEYS + gestion hors-ligne / sans identifiants
    const emptyStore = makeMemoryStorage();
    const skippedRes = await syncMod.syncAllTestHistoriesFromIntervals({ storageImpl: emptyStore });
    assert.equal(skippedRes.skipped, true);

    const flatStore = makeMemoryStorage();
    flatStore.setItem("INTERVALS_ATHLETE_ID", "i777");
    flatStore.setItem("INTERVALS_API_KEY", "flat-secret");
    const offlineRes = await syncMod.syncAllTestHistoriesFromIntervals({
      storageImpl: flatStore,
      navigatorImpl: { onLine: false },
    });
    assert.equal(offlineRes.offline, true);
    assert.equal(offlineRes.skipped, true);

    // 3. Synchronisation live alimentant les 6 tests + mise à jour immédiate de cmj/view.js et cockpitView.js
    const liveStore = makeMemoryStorage();
    liveStore.setItem(
      "GLOBAL_ATHLETE_VAULT_V1",
      JSON.stringify({ INTERVALS_ATHLETE_ID: "i777", INTERVALS_API_KEY: "live-secret" })
    );
    let fetchCalls = 0;
    const mockFetch = async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => wellnessRows,
      };
    };

    const doc = createMinimalDocument();
    const host = doc.createElement("div");
    await cmjView.mount(host, {
      doc,
      storageImpl: liveStore,
      fetchImpl: mockFetch,
      navigatorImpl: { onLine: true },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.ok(fetchCalls >= 1);
    assert.ok(host.textContent.includes("39.2 cm"), "La courbe CMJ doit afficher la donnée Intervals.icu fusionnée");
    const cmjSaved = JSON.parse(liveStore.getItem("cmj_telemetry_sessions_v2") || "[]");
    assert.equal(cmjSaved.length, 2);
    cmjView.unmount();

    // Cockpit lit bien cmj_telemetry_sessions_v2 et rafraîchit toutes les courbes
    await cockpitView.mount(host, {
      doc,
      storageImpl: liveStore,
      fetchImpl: mockFetch,
      navigatorImpl: { onLine: true },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(host.textContent.includes("39.2 cm"), "cockpitView doit afficher la courbe CMJ à jour (cmj_telemetry_sessions_v2)");
    cockpitView.unmount();
  });

  it("respecte les garde-fous DOM, CSS sticky et Service Worker v26 sur les fichiers ajoutés/modifiés", () => {
    const syncSrc = readUtf8("shared/testHistorySync.js");
    assert.equal(/\.(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(syncSrc), false);
    assert.equal(/\bon(?:click|change|input|submit)\s*=\s*["']/.test(syncSrc), false);

    const css = readUtf8("styles.css");
    assert.equal(/\.checkin-[^{]*\{[^}]*overflow:\s*hidden/.test(css), false);

    const swSrc = readUtf8("sw.js");
    assert.match(swSrc, /const\s+CACHE_VERSION\s*=\s*"sport-hub-v26"\s*;/);
    assert.match(swSrc, /\.\/shared\/testHistorySync\.js/);
    assert.match(swSrc, /skipWaiting\s*\(\s*\)/);
    assert.match(swSrc, /clients\.claim\s*\(\s*\)/);
    assert.match(swSrc, /caches\.delete\s*\(/);
  });
});

describe("Bilan du soir — Vue native, Sync Intervals.icu, Courbes & Garde-fous", () => {
  it("construit les 11 champs custom Intervals.icu et préserve les drapeaux matinaux dans le ledger", async () => {
    const { entry, intervalsPatch } = bilanSoirView.buildEveningPayload(
      {
        eveningSrpe: 7,
        muscularStress: 4,
        physicalCap: 3,
        cogHours: 5.5,
        mentalDemand: 6,
        frustrationTilt: 3,
        overallStress: 2,
        emotionalBalance: 5,
        fuelingRecov: 3,
        sleepHygieneTags: ["caffeine"],
      },
      "2026-12-14"
    );

    assert.equal(entry.cogLoadUA, 33);
    assert.equal(entry.sleepHygiene, 0);
    assert.deepEqual(Object.keys(intervalsPatch).sort(), [
      "CogHours",
      "CogLoadUA",
      "EmotionalBalance",
      "EveningSrpe",
      "FrustrationTilt",
      "FuelingRecov",
      "MentalDemand",
      "MuscularStress",
      "OverallStress",
      "PhysicalCap",
      "SleepHygiene",
    ]);
    assert.equal(intervalsPatch.CogLoadUA, 33);
    assert.equal(intervalsPatch.SleepHygiene, 0);

    // Préservation des drapeaux matinaux dans ECOSYSTEM_ACTIVITY_LEDGER_V1
    const store = new Map();
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    updateReadinessFlags({ sna: "GREEN", snc: "AMBER", tendon: "GREEN" }, storage, { source: "direct" });

    const { recordEveningCheckin } = await import("../shared/ecosystemLedger.js");
    const afterEvening = recordEveningCheckin(entry, storage);
    assert.equal(afterEvening.readinessFlags.sna, "GREEN");
    assert.equal(afterEvening.readinessFlags.snc, "AMBER");
    assert.equal(afterEvening.readinessFlags.tendon, "GREEN");
    assert.equal(afterEvening.eveningCheckin.date, "2026-12-14");
    assert.equal(afterEvening.eveningCheckin.cogLoadUA, 33);
  });

  it("extrait, fusionne et déduplique l'historique Bilan du soir (Intervals.icu + legacy evening_telemetry_records_v1)", async () => {
    const {
      extractTestEntriesFromWellness,
      mergeTestHistory,
      readTestHistory,
      syncTestHistoryFromIntervals,
    } = await import("../shared/testHistorySync.js");

    const remoteRows = [
      {
        id: "2026-12-12",
        EveningSrpe: 6,
        MuscularStress: 3,
        PhysicalCap: 4,
        CogHours: 4.5,
        MentalDemand: 6,
        CogLoadUA: 27,
        FrustrationTilt: 2,
        OverallStress: 2,
        EmotionalBalance: 5,
        FuelingRecov: 2,
        SleepHygiene: 1,
      },
      {
        id: "2026-12-13",
        EveningSrpe: 8,
        MuscularStress: 5,
        PhysicalCap: 2,
        CogHours: 6.0,
        MentalDemand: 7,
        FrustrationTilt: 6,
        OverallStress: 4,
        EmotionalBalance: 3,
        FuelingRecov: 1,
        SleepHygiene: 0,
      },
    ];

    const extracted = extractTestEntriesFromWellness("evening", remoteRows);
    assert.equal(extracted.length, 2);
    assert.equal(extracted[1].cogLoadUA, 42); // Calculé automatiquement (6.0 * 7)

    const merged = mergeTestHistory(
      "evening",
      [{ date: "2026-12-13", eveningSrpe: 7, cogLoadUA: 38.5, sleepHygieneTags: ["late_screen"], source: "local" }],
      extracted
    );
    assert.equal(merged.length, 2);
    assert.equal(merged[0].date, "2026-12-13");
    assert.equal(merged[0].eveningSrpe, 7); // Priorité locale
    assert.equal(merged[0].muscularStress, 5); // Enrichissement distant

    // Compatibilité legacy dictionary `evening_telemetry_records_v1` + sync Intervals.icu
    const store = new Map([
      [
        "evening_telemetry_records_v1",
        JSON.stringify({
          "2026-12-11": {
            date: "2026-12-11",
            sport_srpe: 5,
            sport_muscular_stress: 2,
            sport_physical_cap: 5,
            work_cognitive_hours: 3.5,
            work_mental_demand: 5,
            work_frustration_tilt: 2,
            other_overall_stress: 2,
            other_emotional_balance: 5,
            other_fueling_recovery: 3,
            other_sleep_hygiene: 1,
            sleep_hygiene_tags: ["none"],
          },
        }),
      ],
      [
        VAULT_KEY,
        JSON.stringify({ INTERVALS_ATHLETE_ID: "i99999", INTERVALS_API_KEY: "secret-key" }),
      ],
    ]);
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };

    const legacyRead = readTestHistory("evening", storage);
    assert.equal(legacyRead.length, 1);
    assert.equal(legacyRead[0].cogLoadUA, 17.5);

    const syncRes = await syncTestHistoryFromIntervals("evening", {
      storageImpl: storage,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => remoteRows,
        text: async () => JSON.stringify(remoteRows),
      }),
      navigatorImpl: { onLine: true },
    });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.imported, 2);
    assert.equal(syncRes.entries.length, 3);
  });

  it("isole 1 seule étape active à la fois, sauvegarde, met à jour la courbe et respecte les garde-fous", async () => {
    const doc = createMinimalDocument();
    const host = doc.createElement("section");
    const store = new Map([
      [
        VAULT_KEY,
        JSON.stringify({ INTERVALS_ATHLETE_ID: "i12345", INTERVALS_API_KEY: "api-key-test" }),
      ],
    ]);
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const bridge = createHubBridge({ source: "test-evening", BroadcastChannelImpl: null, windowImpl: null });
    let putCalls = 0;
    let lastPutBody = null;
    let focusState = false;

    const mockFetch = async (_url, opts = {}) => {
      if (opts.method === "PUT") {
        putCalls += 1;
        lastPutBody = JSON.parse(opts.body);
        return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
      }
      const rows = [
        { id: "2026-12-12", EveningSrpe: 5, CogHours: 4, MentalDemand: 5, CogLoadUA: 20, OverallStress: 2, EmotionalBalance: 5, FuelingRecov: 2, SleepHygiene: 1 },
        { id: "2026-12-13", EveningSrpe: 6, CogHours: 5, MentalDemand: 6, CogLoadUA: 30, OverallStress: 3, EmotionalBalance: 4, FuelingRecov: 2, SleepHygiene: 1 },
      ];
      return { ok: true, status: 200, json: async () => rows, text: async () => JSON.stringify(rows) };
    };

    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== "object") return acc;
      if (pred(node)) acc.push(node);
      if (Array.isArray(node.children)) {
        for (const c of node.children) findNodes(c, pred, acc);
      }
      return acc;
    };

    await bilanSoirView.mount(host, {
      doc,
      storageImpl: storage,
      bridge,
      fetchImpl: mockFetch,
      navigatorImpl: { onLine: true },
      setFocusMode: (val) => {
        focusState = Boolean(val);
      },
      dataClient: {
        enqueueUnifiedEvent: async () => ({ flushed: true }),
      },
    });
    await new Promise((r) => setTimeout(r, 25));

    // Étape 1 active uniquement : sRPE présent, champs étape 2 absents
    assert.equal(findNodes(host, (n) => n.id === "eveningSrpeInput").length, 1);
    assert.equal(findNodes(host, (n) => n.id === "eveningCogHoursInput").length, 0);

    // Passage étape 1 -> étape 2 -> étape 3
    const nextBtn1 = findNodes(host, (n) => n.dataset?.navAction === "next")[0];
    assert.ok(nextBtn1);
    nextBtn1.dispatchEvent({ type: "click" });
    assert.equal(findNodes(host, (n) => n.id === "eveningCogHoursInput").length, 1);
    assert.equal(findNodes(host, (n) => n.id === "eveningSrpeInput").length, 0);

    const nextBtn2 = findNodes(host, (n) => n.dataset?.navAction === "next")[0];
    assert.ok(nextBtn2);
    nextBtn2.dispatchEvent({ type: "click" });
    const saveBtn = findNodes(host, (n) => n.dataset?.navAction === "save")[0];
    assert.ok(saveBtn);
    saveBtn.dispatchEvent({ type: "click" });
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(putCalls, 1);
    assert.equal(lastPutBody.EveningSrpe, 4);
    assert.equal(lastPutBody.CogLoadUA, 20);
    assert.ok(host.textContent.includes("Synchronisé Intervals.icu"));
    assert.ok(host.textContent.includes("20.0 UA"));

    // Nettoyage focus + DOM au unmount
    bilanSoirView.unmount();
    bridge.close();
    assert.equal(focusState, false);
    assert.equal(host.children.length, 0);

    // Garde-fous DOM / CSS / SW
    const viewSrc = readUtf8("modules/readiness/bilan-soir/view.js");
    assert.equal(/\.(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(viewSrc), false);
    assert.equal(/\bon(?:click|change|input|submit)\s*=\s*["']/.test(viewSrc), false);
    assert.equal(/serviceWorker\.register/.test(viewSrc), false);
    const css = readUtf8("styles.css");
    assert.equal(/\.evening-[^{]*\{[^}]*overflow:\s*hidden/.test(css), false);
    const swSrc = readUtf8("sw.js");
    assert.match(swSrc, /\.\/modules\/readiness\/bilan-soir\/view\.js/);
    assert.match(swSrc, /\.\/modules\/readiness\/bilan-soir\/icon\.svg/);
  });
});

describe("Source unique Intervals.icu, HRV4Training & Stroop IES (v25)", () => {
  it("n'affiche jamais de mesure uniquement locale dans les graphes (Source : Intervals.icu uniquement)", async () => {
    const {
      readIntervalsChartHistory,
      recordConfirmedIntervalsEntry,
      syncTestHistoryFromIntervals,
    } = await import("../shared/testHistorySync.js");

    const store = new Map([
      // Données purement locales (non présentes sur Intervals.icu)
      [
        "handgrip_hist_v1",
        JSON.stringify([
          { date: "2026-12-12", left: 50, right: 52, mean: 51, source: "local" },
          { date: "2026-12-13", left: 52, right: 54, mean: 53, source: "local" },
        ]),
      ],
    ]);
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };

    // Aucune donnée Intervals.icu -> graphe strictement vide
    assert.equal(readIntervalsChartHistory("handgrip", storage).length, 0);

    const doc = createMinimalDocument();
    const host = doc.createElement("section");
    await handgripView.mount(host, {
      doc,
      storageImpl: storage,
      navigatorImpl: { onLine: false },
    });
    assert.ok(host.textContent.includes("Source : Intervals.icu"));
    assert.ok(host.textContent.includes("Aucune mesure Handgrip sur Intervals.icu"));
    handgripView.unmount();

    // Confirmation HTTP 200 -> apparaît dans le cache Intervals.icu
    recordConfirmedIntervalsEntry("handgrip", { date: "2026-12-13", left: 52, right: 54, mean: 53 }, storage);
    assert.equal(readIntervalsChartHistory("handgrip", storage).length, 1);

    // Sync Intervals.icu -> alimente les courbes avec les données /wellness
    store.set(VAULT_KEY, JSON.stringify({ INTERVALS_ATHLETE_ID: "i123", INTERVALS_API_KEY: "k123" }));
    const res = await syncTestHistoryFromIntervals("handgrip", {
      storageImpl: storage,
      fetchImpl: async () => {
        const body = [
          { id: "2026-12-11", HandgripGauche: 49, HandgripDroit: 51 },
          { id: "2026-12-12", HandgripGauche: 51, HandgripDroit: 53 },
        ];
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body),
          json: async () => body,
        };
      },
      navigatorImpl: { onLine: true },
    });
    assert.equal(res.ok, true);
    assert.equal(readIntervalsChartHistory("handgrip", storage).length, 3);
  });

  it("extrait HRV4Training (hrv / restingHR / hrvSDNN), met à jour SNA dans le ledger et affiche la courbe dans cockpitView", async () => {
    const {
      extractTestEntriesFromWellness,
      computeHrvSnaFlag,
      readIntervalsChartHistory,
      syncAllTestHistoriesFromIntervals,
    } = await import("../shared/testHistorySync.js");

    const wellnessRows = [
      { id: "2026-12-09", hrv: 74, restingHR: 48, hrvSDNN: 62 },
      { id: "2026-12-10", hrv: 76, restingHR: 47, hrvSDNN: 64 },
      { id: "2026-12-11", hrv: 75, restingHR: 48, hrvSDNN: 63 },
      { id: "2026-12-12", hrv: 73, restingHR: 49, hrvSDNN: 61 },
      { id: "2026-12-13", hrv: 58, restingHR: 55, hrvSDNN: 49 },
    ];

    const hrvExtracted = extractTestEntriesFromWellness("hrv", wellnessRows);
    assert.equal(hrvExtracted.length, 5);
    assert.equal(hrvExtracted[4].hrv, 58);
    assert.equal(hrvExtracted[4].restingHR, 55);
    assert.equal(hrvExtracted[4].hrvSDNN, 49);

    const snaEval = computeHrvSnaFlag(hrvExtracted);
    assert.equal(snaEval.flag, "RED");

    const store = new Map([
      [VAULT_KEY, JSON.stringify({ INTERVALS_ATHLETE_ID: "i777", INTERVALS_API_KEY: "k777" })],
    ]);
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };

    const syncRes = await syncAllTestHistoriesFromIntervals({
      storageImpl: storage,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(wellnessRows),
        json: async () => wellnessRows,
      }),
      navigatorImpl: { onLine: true },
    });
    assert.equal(syncRes.ok, true);
    assert.equal(readIntervalsChartHistory("hrv", storage).length, 5);
    const ledger = readEcosystemLedger(storage);
    assert.equal(ledger.readinessFlags.sna, "RED");

    // Affichage dans cockpitView (onglet ❤️ HRV4Training)
    const doc = createMinimalDocument();
    const host = doc.createElement("section");
    await cockpitView.mount(host, {
      doc,
      storageImpl: storage,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(wellnessRows),
        json: async () => wellnessRows,
      }),
      navigatorImpl: { onLine: true },
    });
    await new Promise((r) => setTimeout(r, 25));

    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== "object") return acc;
      if (pred(node)) acc.push(node);
      if (Array.isArray(node.children)) {
        for (const c of node.children) findNodes(c, pred, acc);
      }
      return acc;
    };

    const hrvTab = findNodes(host, (n) => n.dataset?.trendId === "hrv")[0];
    assert.ok(hrvTab, "L'onglet ❤️ HRV4Training doit être présent dans cockpitView");
    hrvTab.dispatchEvent({ type: "click" });
    assert.ok(host.textContent.includes("HRV4Training"));
    assert.ok(host.textContent.includes("58 ms"));
    assert.ok(host.textContent.includes("55 bpm"));
    assert.ok(host.textContent.includes("Source : Intervals.icu"));
    cockpitView.unmount();
  });

  it("affiche la courbe Stroop IES (Source : Intervals.icu) dans neuro-readiness/view.js et cockpitView.js", async () => {
    const store = new Map([
      [VAULT_KEY, JSON.stringify({ INTERVALS_ATHLETE_ID: "i888", INTERVALS_API_KEY: "k888" })],
    ]);
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const neuroRows = [
      { id: "2026-12-11", PvtMedian: 242, PvtLapses: 0, StroopIES: 640, StroopAcc: 96, CognitiveZ: 0.4 },
      { id: "2026-12-12", PvtMedian: 238, PvtLapses: 0, StroopIES: 615, StroopAcc: 98, CognitiveZ: 0.7 },
      { id: "2026-12-13", PvtMedian: 235, PvtLapses: 0, StroopIES: 590, StroopAcc: 100, CognitiveZ: 1.1 },
    ];
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(neuroRows),
      json: async () => neuroRows,
    });

    const doc = createMinimalDocument();
    const host = doc.createElement("section");
    await neuroView.mount(host, {
      doc,
      storageImpl: storage,
      fetchImpl: mockFetch,
      navigatorImpl: { onLine: true },
    });
    await new Promise((r) => setTimeout(r, 25));

    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== "object") return acc;
      if (pred(node)) acc.push(node);
      if (Array.isArray(node.children)) {
        for (const c of node.children) findNodes(c, pred, acc);
      }
      return acc;
    };

    const stroopTab = findNodes(host, (n) => n.dataset?.neuroMetric === "stroop")[0];
    assert.ok(stroopTab, "Le sélecteur Stroop IES doit être présent dans neuro-readiness/view.js");
    stroopTab.dispatchEvent({ type: "click" });
    assert.ok(host.textContent.includes("Stroop IES"));
    assert.ok(host.textContent.includes("590 ms"));
    assert.ok(host.textContent.includes("Source : Intervals.icu"));
    neuroView.unmount();

    // Vérification aussi dans cockpitView (onglet 🎯 Stroop IES)
    const cockpitHost = doc.createElement("section");
    await cockpitView.mount(cockpitHost, {
      doc,
      storageImpl: storage,
      fetchImpl: mockFetch,
      navigatorImpl: { onLine: true },
    });
    await new Promise((r) => setTimeout(r, 25));
    const cockpitStroopTab = findNodes(cockpitHost, (n) => n.dataset?.trendId === "stroop")[0];
    assert.ok(cockpitStroopTab, "L'onglet 🎯 Stroop IES doit être présent dans cockpitView");
    cockpitStroopTab.dispatchEvent({ type: "click" });
    assert.ok(cockpitHost.textContent.includes("590 ms"));
    cockpitView.unmount();
  });
});

describe("Régression v26 — Export recordEveningCheckin, SW Network-First & bascule onglets Cockpit", () => {
  it("importe modules/readiness/bilan-soir/view.js, vérifie l'export recordEveningCheckin et le Network-First no-cache du SW v26", async () => {
    const ledgerMod = await import("../shared/ecosystemLedger.js");
    assert.equal(typeof ledgerMod.recordEveningCheckin, "function");

    const eveningMod = await import("../modules/readiness/bilan-soir/view.js");
    assert.equal(typeof eveningMod.mount, "function");
    assert.equal(typeof eveningMod.unmount, "function");
    assert.equal(typeof eveningMod.buildEveningPayload, "function");

    const swSrc = readUtf8("sw.js");
    assert.match(swSrc, /const\s+CACHE_VERSION\s*=\s*"sport-hub-v26"\s*;/);
    assert.match(swSrc, /fetch\s*\(\s*request\s*,\s*\{\s*cache:\s*"no-cache"\s*\}\s*\)/);

    const appSrc = readUtf8("app.js");
    assert.match(appSrc, /serviceWorker\.register\s*\(\s*"\.\/sw\.js"\s*,\s*\{\s*updateViaCache:\s*"none"\s*\}\s*\)/);
  });

  it("bascule effectivement entre ❤️ HRV4Training, Handgrip, 🎯 Stroop IES et 🌙 Bilan soir dans cockpitView et met à jour SNA", async () => {
    const store = new Map([
      [VAULT_KEY, JSON.stringify({ INTERVALS_ATHLETE_ID: "i2626", INTERVALS_API_KEY: "k2626" })],
    ]);
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    const bridge = createHubBridge({ source: "test-v26-cockpit", BroadcastChannelImpl: null, windowImpl: null });
    const wellnessRows = [
      { id: "2026-12-10", hrv: 72, restingHR: 48, CMJHeight: 37.5, HandgripGauche: 51, HandgripDroit: 53, PvtMedian: 245, StroopIES: 630, EveningSrpe: 5, CogHours: 4, MentalDemand: 5, CogLoadUA: 20 },
      { id: "2026-12-11", hrv: 74, restingHR: 47, CMJHeight: 38.0, HandgripGauche: 52, HandgripDroit: 54, PvtMedian: 240, StroopIES: 610, EveningSrpe: 6, CogHours: 5, MentalDemand: 5, CogLoadUA: 25 },
      { id: "2026-12-12", hrv: 73, restingHR: 48, CMJHeight: 38.5, HandgripGauche: 53, HandgripDroit: 55, PvtMedian: 236, StroopIES: 595, EveningSrpe: 7, CogHours: 5, MentalDemand: 6, CogLoadUA: 30 },
      { id: "2026-12-13", hrv: 78, restingHR: 46, CMJHeight: 39.2, HandgripGauche: 54, HandgripDroit: 56, PvtMedian: 232, StroopIES: 580, EveningSrpe: 6, CogHours: 4.5, MentalDemand: 6, CogLoadUA: 27 },
    ];
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(wellnessRows),
      json: async () => wellnessRows,
    });

    const doc = createMinimalDocument();
    const host = doc.createElement("section");
    await cockpitView.mount(host, {
      doc,
      storageImpl: storage,
      bridge,
      fetchImpl: mockFetch,
      navigatorImpl: { onLine: true },
    });
    await new Promise((r) => setTimeout(r, 30));

    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== "object") return acc;
      if (pred(node)) acc.push(node);
      if (Array.isArray(node.children)) {
        for (const c of node.children) findNodes(c, pred, acc);
      }
      return acc;
    };

    // Carte SNA mise à jour dès la synchro HRV4Training
    assert.ok(host.textContent.includes("HRV 78 ms"), "La carte SNA doit afficher la dernière HRV");
    assert.ok(host.textContent.includes("FC repos 46 bpm"), "La carte SNA doit afficher la dernière FC repos");

    const checks = [
      { id: "hrv", expectedTitle: "Tendances HRV4Training — SNA", expectedVal: "78 ms" },
      { id: "handgrip", expectedTitle: "Tendances Handgrip — Force G/D", expectedVal: "55.0 kg" },
      { id: "stroop", expectedTitle: "Tendances NeuroReadiness — Stroop IES", expectedVal: "580 ms" },
      { id: "evening", expectedTitle: "Tendances Bilan du soir — Charge cognitive", expectedVal: "27.0 UA" },
    ];

    for (const c of checks) {
      const tabBtn = findNodes(host, (n) => n.dataset?.trendId === c.id)[0];
      assert.ok(tabBtn, `Onglet ${c.id} introuvable`);
      tabBtn.dispatchEvent({ type: "click" });
      assert.equal(tabBtn.dataset.active, "true", `Onglet ${c.id} doit devenir actif`);
      assert.equal(tabBtn.getAttribute("aria-selected"), "true");
      assert.ok(host.textContent.includes(c.expectedTitle), `Titre attendu pour ${c.id}: ${c.expectedTitle}`);
      assert.ok(host.textContent.includes(c.expectedVal), `Valeur attendue pour ${c.id}: ${c.expectedVal}`);
    }

    // Un événement intervals-sync ne doit pas réinitialiser l'onglet actif sur CMJ
    bridge.notifyLedgerUpdated({ sourceModule: "intervals-sync:all", imported: 4 });
    const eveningTabAfter = findNodes(host, (n) => n.dataset?.trendId === "evening")[0];
    assert.equal(eveningTabAfter.dataset.active, "true");
    assert.ok(host.textContent.includes("Tendances Bilan du soir — Charge cognitive"));

    cockpitView.unmount();
    bridge.close();
  });
});





