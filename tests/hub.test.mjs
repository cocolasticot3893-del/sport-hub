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
  readEcosystemLedger,
  updateReadinessFlags,
} from "../shared/ecosystemLedger.js";
import { VAULT_KEY, DEFAULT_VAULT, filterAndRankGeminiModels } from "../shared/vault.js";
import {
  MIGRATION_SCHEMA_VERSION,
  exportMigrationBackupJson,
  importMigrationBackup,
} from "../shared/migration.js";
import {
  parseHashRoute,
  sanitizeHashQuery,
  buildModuleFrameSrc,
  resolveHashRoute,
  createHashChangeHandler,
} from "../app.js";
import { parseDebriefDeepLink } from "../modules/pilotage/physio-telemetry/debrief-ui.js";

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

describe("config/modules.registry.json — registre des 13 modules", () => {
  const registry = JSON.parse(readUtf8("config/modules.registry.json"));

  it("déclare exactement 3 onglets et 13 modules, tous actifs (0 planifié)", () => {
    const tabIds = registry.tabs.map((t) => t.id);
    assert.deepEqual(tabIds, ["readiness", "seances", "pilotage"]);
    assert.equal(registry.modules.length, 13);

    const enabled = registry.modules.filter((m) => m.enabled === true);
    const planned = registry.modules.filter((m) => m.enabled === false);
    assert.equal(enabled.length, 13);
    assert.equal(planned.length, 0);
    assert.deepEqual(
      enabled.map((m) => m.id).sort(),
      [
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
    assert.equal(glyco.entry, "./modules/pilotage/glycolab30/index.html");
    assert.deepEqual(planned, []);
  });

  it("référence des fichiers existants pour tous les modules actifs et aucun SW individuel", () => {
    for (const mod of registry.modules) {
      assert.ok(
        registry.tabs.some((t) => t.id === mod.tab),
        `Onglet inconnu pour ${mod.id}: ${mod.tab}`
      );
      if (mod.enabled) {
        assert.ok(typeof mod.entry === "string" && mod.entry.length > 0);
        assert.ok(existsRel(mod.entry), `Point d'entrée manquant pour ${mod.id}: ${mod.entry}`);
        const html = readUtf8(mod.entry.replace(/^\.\//, ""));
        assert.equal(
          /serviceWorker\.register\s*\(/.test(html),
          false,
          `${mod.id} ne doit plus enregistrer de sw.js individuel`
        );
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
      const dir = path.dirname(path.join(HUB_ROOT, mod.entry.replace(/^\.\//, "")));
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

  it("utilise CACHE_VERSION sport-hub-v9 et précache tous les assets existants sur disque (dont glycolab30)", () => {
    assert.match(swSource, /const\s+CACHE_VERSION\s*=\s*"sport-hub-v9"\s*;/);
    const match = swSource.match(/const\s+PRECACHE_ASSETS\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(match, "PRECACHE_ASSETS introuvable dans sw.js");
    const entries = [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(entries.length >= 110);
    assert.ok(entries.includes("./modules/pilotage/webplanner/data/horizon_snapshot.json"));
    const glycoAssets = [
      "./modules/pilotage/glycolab30/index.html",
      "./modules/pilotage/glycolab30/styles.css",
      "./modules/pilotage/glycolab30/icon.svg",
      "./modules/pilotage/glycolab30/js/api-clients.js",
      "./modules/pilotage/glycolab30/js/app.js",
      "./modules/pilotage/glycolab30/js/charts.js",
      "./modules/pilotage/glycolab30/js/engine-cgm.js",
      "./modules/pilotage/glycolab30/js/engine-evo.js",
      "./modules/pilotage/glycolab30/js/engine-fuel.js",
      "./modules/pilotage/glycolab30/js/help-data.js",
    ];
    for (const ga of glycoAssets) {
      assert.ok(entries.includes(ga), `Asset GlycoLab 30 manquant dans sw.js: ${ga}`);
    }
    for (const asset of entries) {
      if (asset === "./") continue;
      assert.ok(existsRel(asset), `Asset SW introuvable: ${asset}`);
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

    const match = swSource.match(/const\s+PRECACHE_ASSETS\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(match, "PRECACHE_ASSETS introuvable dans sw.js");
    const precacheEntries = [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    for (const asset of precacheEntries) {
      assert.equal(asset.startsWith("/"), false, `Asset SW absolu interdit: ${asset}`);
      assert.ok(asset.startsWith("./"), `Asset SW doit commencer par './': ${asset}`);
    }

    const registry = JSON.parse(readUtf8("config/modules.registry.json"));
    for (const mod of registry.modules) {
      assert.equal(mod.entry.startsWith("/"), false, `Entrée module absolue interdite (${mod.id}): ${mod.entry}`);
      assert.ok(mod.entry.startsWith("./"), `Entrée module doit commencer par './' (${mod.id}): ${mod.entry}`);
    }

    const indexHtml = readUtf8("index.html");
    assert.equal(/(?:src|href)\s*=\s*["']\//.test(indexHtml), false, "index.html ne doit contenir aucun src/href absolu '/'");
    for (const mod of registry.modules) {
      const modHtml = readUtf8(mod.entry.replace(/^\.\//, ""));
      assert.equal(
        /(?:src|href)\s*=\s*["']\//.test(modHtml),
        false,
        `${mod.entry} ne doit contenir aucun src/href absolu '/'`
      );
    }
  });

  it("physio-telemetry/styles.css et gemini_client.js ne contiennent plus de mojibake", () => {
    const css = readUtf8("modules/pilotage/physio-telemetry/styles.css");
    const client = readUtf8("modules/pilotage/physio-telemetry/gemini_client.js");
    const mojibakeRe = /â€”|Ã©|Ã¨|Ã |â€™|â–¸/;
    assert.equal(mojibakeRe.test(css), false, "Mojibake détecté dans physio-telemetry/styles.css");
    assert.equal(mojibakeRe.test(client), false, "Mojibake détecté dans physio-telemetry/gemini_client.js");
  });

  it("glycolab30 supporte GLOBAL_ATHLETE_VAULT_V1 en fallback et respecte la règle sticky CSS", () => {
    const glycoApp = readUtf8("modules/pilotage/glycolab30/js/app.js");
    assert.ok(glycoApp.includes("GLOBAL_ATHLETE_VAULT_V1"), "glycolab30/js/app.js doit supporter GLOBAL_ATHLETE_VAULT_V1");
    assert.ok(glycoApp.includes("INTERVALS_API_KEY"), "glycolab30/js/app.js doit lire INTERVALS_API_KEY");
    assert.ok(glycoApp.includes("GEMINI_API_KEY"), "glycolab30/js/app.js doit lire GEMINI_API_KEY");
    const glycoCss = readUtf8("modules/pilotage/glycolab30/styles.css");
    assert.equal(
      /html\s*,\s*body\s*\{[^}]*overflow(?:-x|-y)?:\s*hidden/.test(glycoCss),
      false,
      "html/body de glycolab30 ne doivent pas avoir overflow: hidden"
    );
  });

  it("neuro-readiness/index.html expose un feedback visuel Intervals.icu explicite et sûr", () => {
    const neuroHtml = readUtf8("modules/readiness/neuro-readiness/index.html");
    assert.equal(/\.innerHTML\b/.test(neuroHtml), false, "neuro-readiness ne doit pas utiliser innerHTML");
    assert.equal(
      /html\s*,\s*body\s*\{[^}]*overflow:\s*hidden/.test(neuroHtml),
      false,
      "html/body de neuro-readiness ne doivent pas avoir overflow: hidden"
    );
    assert.match(neuroHtml, /id="intervals-toast"/);
    assert.match(neuroHtml, /id="sync-log"/);
    assert.match(neuroHtml, /id="btn-push-intervals"/);
    assert.match(neuroHtml, /position:\s*sticky/);
    assert.ok(neuroHtml.includes("⏳ Envoi vers Intervals.icu..."));
    assert.ok(neuroHtml.includes("✅ Neuro 90s synchronisé sur Intervals.icu"));
    assert.ok(neuroHtml.includes("❌ Échec envoi Intervals.icu (HTTP"));
    assert.match(neuroHtml, /sanitizeIntervalsError/);
    assert.match(neuroHtml, /durationMs:\s*(?:6\d{3}|[7-9]\d{3}|\d{5,})/);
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

  it("vérifie les appels explicites source direct/estimated dans les modules", () => {
    const webplannerSrc = readUtf8("modules/pilotage/webplanner/app.js");
    assert.match(webplannerSrc, /updateReadinessFlags\([\s\S]*?source:\s*"estimated"/);

    for (const rel of [
      "modules/readiness/handgrip/app.js",
      "modules/readiness/neuro-readiness/index.html",
      "modules/readiness/wblt-ankle/index.html",
    ]) {
      const src = readUtf8(rel);
      assert.match(src, /updateReadinessFlags\([\s\S]*?source:\s*['"]direct['"]/, `${rel} doit passer source: "direct"`);
    }
  });
});

describe("Couche 1 Readiness — fallback GLOBAL_ATHLETE_VAULT_V1", () => {
  it("préserve les clés locales historiques et lit GLOBAL_ATHLETE_VAULT_V1 + FLAT_KEYS en fallback", () => {
    const modules = [
      { path: "modules/readiness/cmj/index.html", legacyKey: "cmj_telemetry_icu_v1" },
      { path: "modules/readiness/handgrip/app.js", legacyKey: "handgrip_cfg" },
      { path: "modules/readiness/neuro-readiness/index.html", legacyKey: "neuro_cfg" },
      { path: "modules/readiness/wblt-ankle/index.html", legacyKey: "wblt_intervals_cfg" },
    ];
    for (const mod of modules) {
      const src = readUtf8(mod.path);
      assert.ok(src.includes(mod.legacyKey), `${mod.path} doit préserver ${mod.legacyKey}`);
      assert.ok(src.includes("GLOBAL_ATHLETE_VAULT_V1"), `${mod.path} doit supporter GLOBAL_ATHLETE_VAULT_V1`);
      assert.ok(src.includes("INTERVALS_ATHLETE_ID"), `${mod.path} doit lire INTERVALS_ATHLETE_ID`);
      assert.ok(src.includes("INTERVALS_API_KEY"), `${mod.path} doit lire INTERVALS_API_KEY`);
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

  it("résout les deep-links directs vers les onglets et modules sans clic supplémentaire", () => {
    const cases = [
      {
        hash: "#pilotage/physio-telemetry",
        tabId: "pilotage",
        moduleId: "physio-telemetry",
        frameSrc: "./modules/pilotage/physio-telemetry/index.html",
      },
      {
        hash: "#pilotage/webplanner",
        tabId: "pilotage",
        moduleId: "webplanner",
        frameSrc: "./modules/pilotage/webplanner/index.html",
      },
      {
        hash: "#pilotage/glycolab30",
        tabId: "pilotage",
        moduleId: "glycolab30",
        frameSrc: "./modules/pilotage/glycolab30/index.html",
      },
      {
        hash: "#readiness/handgrip",
        tabId: "readiness",
        moduleId: "handgrip",
        frameSrc: "./modules/readiness/handgrip/index.html",
      },
      {
        hash: "#seances/webstrength",
        tabId: "seances",
        moduleId: "webstrength",
        frameSrc: "./modules/seances/webstrength/index.html",
      },
    ];

    for (const tc of cases) {
      const route = resolveHashRoute(tc.hash, registry, baseHref);
      assert.equal(route.valid, true, `Route valide attendue pour ${tc.hash}`);
      assert.equal(route.tabId, tc.tabId);
      assert.equal(route.module?.id, tc.moduleId);
      assert.equal(route.frameSrc, tc.frameSrc);
      assert.equal(route.canonicalHash, tc.hash);
    }
  });

  it("transmet les query params sanitisés derrière le hash à l'iframe (ex: #pilotage/physio-telemetry?source=garmin)", () => {
    const route = resolveHashRoute(
      "#pilotage/physio-telemetry?source=garmin",
      registry,
      baseHref
    );
    assert.equal(route.valid, true);
    assert.equal(route.tabId, "pilotage");
    assert.equal(route.module?.id, "physio-telemetry");
    assert.equal(route.queryString, "source=garmin");
    assert.equal(
      route.frameSrc,
      "./modules/pilotage/physio-telemetry/index.html?source=garmin"
    );
    assert.equal(route.canonicalHash, "#pilotage/physio-telemetry?source=garmin");

    // Filtrage des clés/valeurs suspectes tout en conservant les paramètres légitimes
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
    assert.equal(
      mixedRoute.frameSrc,
      "./modules/pilotage/physio-telemetry/index.html?source=garmin"
    );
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
      assert.equal(route.frameSrc, null);
    }

    assert.equal(parseHashRoute("#javascript:alert(1)"), null);
    assert.equal(parseHashRoute("#pilotage/../secret"), null);

    // Mauvais onglet ou module inexistant -> repli sécurisé sur l'onglet valide sans iframe
    const wrongTab = resolveHashRoute("#readiness/physio-telemetry", registry, baseHref);
    assert.equal(wrongTab.valid, false);
    assert.equal(wrongTab.tabId, "readiness");
    assert.equal(wrongTab.module, null);
    assert.equal(wrongTab.frameSrc, null);

    const unknownMod = resolveHashRoute("#pilotage/inexistant", registry, baseHref);
    assert.equal(unknownMod.valid, false);
    assert.equal(unknownMod.tabId, "pilotage");
    assert.equal(unknownMod.module, null);
    assert.equal(unknownMod.frameSrc, null);

    // Vérification stricte même origine dans buildModuleFrameSrc
    assert.equal(
      buildModuleFrameSrc("https://evil.com/module.html", "source=garmin", baseHref),
      null
    );
    assert.equal(
      buildModuleFrameSrc("//evil.com/module.html", "source=garmin", baseHref),
      null
    );
    assert.equal(
      buildModuleFrameSrc("./../../outside/index.html", "", baseHref),
      null
    );
    assert.equal(
      buildModuleFrameSrc("/modules/pilotage/physio-telemetry/index.html", "", baseHref),
      null
    );
  });

  it("synchronise onglet et module lors des événements hashchange", () => {
    const fakeWindow = {
      location: {
        href: baseHref,
        hash: "#pilotage/physio-telemetry?source=garmin",
      },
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
      {
        type: "module",
        tab: "pilotage",
        id: "physio-telemetry",
        queryString: "source=garmin",
        frameSrc: "./modules/pilotage/physio-telemetry/index.html?source=garmin",
      },
      {
        type: "module",
        tab: "seances",
        id: "webstrength",
        queryString: "",
        frameSrc: "./modules/seances/webstrength/index.html",
      },
      { type: "tab", tab: "pilotage" },
      { type: "tab", tab: "readiness" },
    ]);
  });
});

describe("physio-telemetry/debrief-ui.js — alias MacroDroid (?mode=debrief / ?source=garmin)", () => {
  it("active le mode debrief pour ?mode=debrief et pour l'alias ?source=garmin", () => {
    assert.deepEqual(parseDebriefDeepLink("?mode=debrief"), {
      target: "latest",
      activityId: null,
    });
    assert.deepEqual(parseDebriefDeepLink("?source=garmin"), {
      target: "latest",
      activityId: null,
    });
    assert.deepEqual(parseDebriefDeepLink("?source=garmin&activity_id=i42"), {
      target: "latest",
      activityId: "i42",
    });
    assert.deepEqual(
      parseDebriefDeepLink("?mode=debrief&target=recent&activity_id=i7"),
      {
        target: "recent",
        activityId: "i7",
      }
    );

    assert.equal(parseDebriefDeepLink(""), null);
    assert.equal(parseDebriefDeepLink("?mode=other"), null);
    assert.equal(parseDebriefDeepLink("?source=strava"), null);
  });

  it("route les deux variantes MacroDroid dans resolveHashRoute vers l'iframe physio-telemetry", () => {
    const registry = JSON.parse(readUtf8("config/modules.registry.json"));
    const baseHref = "https://cocolasticot3893-del.github.io/sport-hub/";

    const byMode = resolveHashRoute(
      "#pilotage/physio-telemetry?mode=debrief",
      registry,
      baseHref
    );
    assert.equal(byMode.valid, true);
    assert.equal(
      byMode.frameSrc,
      "./modules/pilotage/physio-telemetry/index.html?mode=debrief"
    );

    const bySource = resolveHashRoute(
      "#pilotage/physio-telemetry?source=garmin",
      registry,
      baseHref
    );
    assert.equal(bySource.valid, true);
    assert.equal(
      bySource.frameSrc,
      "./modules/pilotage/physio-telemetry/index.html?source=garmin"
    );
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
});
