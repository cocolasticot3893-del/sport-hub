/**
 * Service Worker racine unique pour Sport Hub (App Shell + shared/ + 13 modules complets).
 * Implémente skipWaiting(), clients.claim() et purge stricte des anciens caches.
 */

const CACHE_VERSION = "sport-hub-v7";
const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.json",
  "./icon.svg",
  "./config/modules.registry.json",
  "./modules/pilotage/webplanner/data/horizon_snapshot.json",
  "./shared/driveSync.js",
  "./shared/ecosystemLedger.js",
  "./shared/errorGuard.js",
  "./shared/gemini-help-widget.js",
  "./shared/hubBridge.js",
  "./shared/migration.js",
  "./shared/outbox.js",
  "./shared/vault.js",
  "./modules/readiness/cmj/index.html",
  "./modules/readiness/cmj/icon.svg",
  "./modules/readiness/handgrip/index.html",
  "./modules/readiness/handgrip/app.js",
  "./modules/readiness/neuro-readiness/index.html",
  "./modules/readiness/wblt-ankle/index.html",
  "./modules/readiness/wblt-ankle/icon.svg",
  "./modules/seances/reset-t6t7/index.html",
  "./modules/seances/tabatapro/index.html",
  "./modules/seances/webbreath/index.html",
  "./modules/seances/webbreath/styles.css",
  "./modules/seances/webbreath/app.js",
  "./modules/seances/webbreath/catalog.js",
  "./modules/seances/webbreath/directoryBuilder.js",
  "./modules/seances/webbreath/driveSync.js",
  "./modules/seances/webbreath/engine.js",
  "./modules/seances/webbreath/errorGuard.js",
  "./modules/seances/webbreath/fallbackGenerator.js",
  "./modules/seances/webbreath/gemini-help-widget-init.js",
  "./modules/seances/webbreath/geminiClient.js",
  "./modules/seances/webbreath/intervalsClient.js",
  "./modules/seances/webbreath/k5Parser.js",
  "./modules/seances/webbreath/mdParser.js",
  "./modules/seances/webbreath/outbox.js",
  "./modules/seances/webbreath/pacer.js",
  "./modules/seances/webbreath/svgHelper.js",
  "./modules/seances/webbreath/telemetryFusion.js",
  "./modules/seances/webbreath/vault.js",
  "./modules/seances/webmental/index.html",
  "./modules/seances/webmental/styles.css",
  "./modules/seances/webmental/app.js",
  "./modules/seances/webmental/betEngine.js",
  "./modules/seances/webmental/bleHr.js",
  "./modules/seances/webmental/catalog.js",
  "./modules/seances/webmental/driveSync.js",
  "./modules/seances/webmental/engine.js",
  "./modules/seances/webmental/errorGuard.js",
  "./modules/seances/webmental/fallbackGenerator.js",
  "./modules/seances/webmental/gemini-help-init.js",
  "./modules/seances/webmental/geminiClient.js",
  "./modules/seances/webmental/intervalsClient.js",
  "./modules/seances/webmental/outbox.js",
  "./modules/seances/webmental/vault.js",
  "./modules/seances/webrecovery/index.html",
  "./modules/seances/webrecovery/styles.css",
  "./modules/seances/webrecovery/app.js",
  "./modules/seances/webrecovery/bleOximeter.js",
  "./modules/seances/webrecovery/catalog.js",
  "./modules/seances/webrecovery/driveSync.js",
  "./modules/seances/webrecovery/engine.js",
  "./modules/seances/webrecovery/errorGuard.js",
  "./modules/seances/webrecovery/fallbackGenerator.js",
  "./modules/seances/webrecovery/gemini-help-init.js",
  "./modules/seances/webrecovery/geminiClient.js",
  "./modules/seances/webrecovery/intervalsClient.js",
  "./modules/seances/webrecovery/outbox.js",
  "./modules/seances/webrecovery/timer.js",
  "./modules/seances/webrecovery/vault.js",
  "./modules/seances/webstrength/index.html",
  "./modules/seances/webstrength/styles.css",
  "./modules/seances/webstrength/app.js",
  "./modules/seances/webstrength/catalog.js",
  "./modules/seances/webstrength/directoryBuilder.js",
  "./modules/seances/webstrength/driveSync.js",
  "./modules/seances/webstrength/engine.js",
  "./modules/seances/webstrength/errorGuard.js",
  "./modules/seances/webstrength/extendedCatalog.js",
  "./modules/seances/webstrength/fallbackGenerator.js",
  "./modules/seances/webstrength/gemini-help-widget-init.js",
  "./modules/seances/webstrength/geminiClient.js",
  "./modules/seances/webstrength/intervalsClient.js",
  "./modules/seances/webstrength/mdParser.js",
  "./modules/seances/webstrength/outbox.js",
  "./modules/seances/webstrength/svgHelper.js",
  "./modules/seances/webstrength/vault.js",
  "./modules/pilotage/physio-telemetry/index.html",
  "./modules/pilotage/physio-telemetry/styles.css",
  "./modules/pilotage/physio-telemetry/app.js",
  "./modules/pilotage/physio-telemetry/debrief-ai.js",
  "./modules/pilotage/physio-telemetry/debrief-storage.js",
  "./modules/pilotage/physio-telemetry/debrief-sync.js",
  "./modules/pilotage/physio-telemetry/debrief-tier.js",
  "./modules/pilotage/physio-telemetry/debrief-ui.js",
  "./modules/pilotage/physio-telemetry/export-day-gemini.js",
  "./modules/pilotage/physio-telemetry/gemini_client.js",
  "./modules/pilotage/physio-telemetry/intervals_client.js",
  "./modules/pilotage/physio-telemetry/physio_engine.js",
  "./modules/pilotage/physio-telemetry/vault.js",
  "./modules/pilotage/webplanner/index.html",
  "./modules/pilotage/webplanner/styles.css",
  "./modules/pilotage/webplanner/app.js",
  "./modules/pilotage/webplanner/driveSync.js",
  "./modules/pilotage/webplanner/gemini-help-init.js",
  "./modules/pilotage/webplanner/geminiCoach.js",
  "./modules/pilotage/webplanner/goalDiagnostic.js",
  "./modules/pilotage/webplanner/intervalsPlannerClient.js",
  "./modules/pilotage/webplanner/nutritionEngine.js",
  "./modules/pilotage/webplanner/outbox.js",
  "./modules/pilotage/webplanner/plannerEngine.js",
  "./modules/pilotage/webplanner/plannerVault.js",
  "./modules/pilotage/webplanner/storage.js",
  "./modules/pilotage/webplanner/vault.js",
  "./modules/pilotage/webplanner/workoutBuilder.js",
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

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_VERSION)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === "basic") {
            const clone = response.clone();
            caches
              .open(CACHE_VERSION)
              .then((cache) => cache.put(request, clone))
              .catch(() => {});
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
