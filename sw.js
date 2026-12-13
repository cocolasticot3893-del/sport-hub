/**
 * Service Worker racine unique pour Sport Hub (stratifié en 2 paliers, Lot 0).
 * - Palier 0 (`TIER0_ASSETS`, < 250 Ko) : App Shell + `shared/*` précachés de façon bloquante à `install`.
 * - Palier 1 (`TIER1_ASSETS`) : 100 % des fichiers runtime des 13 modules (dont les 60 SVG WebStrength)
 *   précachés automatiquement en tâche de fond résiliente asset par asset lors de `activate`.
 * - Préserve `skipWaiting()`, `clients.claim()`, `caches.delete()` et 100 % de chemins relatifs `./...`.
 */

const CACHE_VERSION = "sport-hub-v12";

const TIER0_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.json",
  "./icon.svg",
  "./config/modules.registry.json",
  "./shared/aiCoach.js",
  "./shared/coachDrawer.js",
  "./shared/cryptoSync.js",
  "./shared/dataClient.js",
  "./shared/db.js",
  "./shared/dom.js",
  "./shared/driveSync.js",
  "./shared/ecosystemLedger.js",
  "./shared/errorGuard.js",
  "./shared/hubBridge.js",
  "./shared/migration.js",
  "./shared/outbox.js",
  "./shared/vault.js",
];

const TIER1_ASSETS = [
  "./shared/gemini-help-widget.js",
  "./modules/pilotage/glycolab30/icon.svg",
  "./modules/pilotage/glycolab30/index.html",
  "./modules/pilotage/glycolab30/js/api-clients.js",
  "./modules/pilotage/glycolab30/js/app.js",
  "./modules/pilotage/glycolab30/js/charts.js",
  "./modules/pilotage/glycolab30/js/engine-cgm.js",
  "./modules/pilotage/glycolab30/js/engine-evo.js",
  "./modules/pilotage/glycolab30/js/engine-fuel.js",
  "./modules/pilotage/glycolab30/js/help-data.js",
  "./modules/pilotage/glycolab30/styles.css",
  "./modules/pilotage/physio-telemetry/app.js",
  "./modules/pilotage/physio-telemetry/debrief-ai.js",
  "./modules/pilotage/physio-telemetry/debrief-storage.js",
  "./modules/pilotage/physio-telemetry/debrief-sync.js",
  "./modules/pilotage/physio-telemetry/debrief-tier.js",
  "./modules/pilotage/physio-telemetry/debrief-ui.js",
  "./modules/pilotage/physio-telemetry/export-day-gemini.js",
  "./modules/pilotage/physio-telemetry/gemini_client.js",
  "./modules/pilotage/physio-telemetry/icon.svg",
  "./modules/pilotage/physio-telemetry/index.html",
  "./modules/pilotage/physio-telemetry/intervals_client.js",
  "./modules/pilotage/physio-telemetry/physio_engine.js",
  "./modules/pilotage/physio-telemetry/styles.css",
  "./modules/pilotage/webplanner/app.js",
  "./modules/pilotage/webplanner/data/horizon_snapshot.json",
  "./modules/pilotage/webplanner/gemini-help-init.js",
  "./modules/pilotage/webplanner/geminiCoach.js",
  "./modules/pilotage/webplanner/goalDiagnostic.js",
  "./modules/pilotage/webplanner/icon.svg",
  "./modules/pilotage/webplanner/index.html",
  "./modules/pilotage/webplanner/intervalsPlannerClient.js",
  "./modules/pilotage/webplanner/nutritionEngine.js",
  "./modules/pilotage/webplanner/plannerEngine.js",
  "./modules/pilotage/webplanner/plannerVault.js",
  "./modules/pilotage/webplanner/storage.js",
  "./modules/pilotage/webplanner/styles.css",
  "./modules/pilotage/webplanner/workoutBuilder.js",
  "./modules/readiness/cmj/icon.svg",
  "./modules/readiness/cmj/index.html",
  "./modules/readiness/cmj/view.js",
  "./modules/readiness/cockpitView.js",
  "./modules/readiness/handgrip/app.js",
  "./modules/readiness/handgrip/index.html",
  "./modules/readiness/handgrip/view.js",
  "./modules/readiness/neuro-readiness/index.html",
  "./modules/readiness/neuro-readiness/view.js",
  "./modules/readiness/readinessSync.js",
  "./modules/readiness/wblt-ankle/icon.svg",
  "./modules/readiness/wblt-ankle/index.html",
  "./modules/readiness/wblt-ankle/view.js",
  "./modules/seances/reset-t6t7/icon.svg",
  "./modules/seances/reset-t6t7/index.html",
  "./modules/seances/tabatapro/index.html",
  "./modules/seances/webbreath/app.js",
  "./modules/seances/webbreath/catalog.js",
  "./modules/seances/webbreath/directoryBuilder.js",
  "./modules/seances/webbreath/engine.js",
  "./modules/seances/webbreath/fallbackGenerator.js",
  "./modules/seances/webbreath/gemini-help-widget-init.js",
  "./modules/seances/webbreath/geminiClient.js",
  "./modules/seances/webbreath/icon.svg",
  "./modules/seances/webbreath/index.html",
  "./modules/seances/webbreath/intervalsClient.js",
  "./modules/seances/webbreath/k5Parser.js",
  "./modules/seances/webbreath/mdParser.js",
  "./modules/seances/webbreath/pacer.js",
  "./modules/seances/webbreath/styles.css",
  "./modules/seances/webbreath/svgHelper.js",
  "./modules/seances/webbreath/telemetryFusion.js",
  "./modules/seances/webmental/app.js",
  "./modules/seances/webmental/betEngine.js",
  "./modules/seances/webmental/bleHr.js",
  "./modules/seances/webmental/catalog.js",
  "./modules/seances/webmental/engine.js",
  "./modules/seances/webmental/fallbackGenerator.js",
  "./modules/seances/webmental/gemini-help-init.js",
  "./modules/seances/webmental/geminiClient.js",
  "./modules/seances/webmental/icon.svg",
  "./modules/seances/webmental/index.html",
  "./modules/seances/webmental/intervalsClient.js",
  "./modules/seances/webmental/styles.css",
  "./modules/seances/webrecovery/app.js",
  "./modules/seances/webrecovery/bleOximeter.js",
  "./modules/seances/webrecovery/catalog.js",
  "./modules/seances/webrecovery/engine.js",
  "./modules/seances/webrecovery/fallbackGenerator.js",
  "./modules/seances/webrecovery/gemini-help-init.js",
  "./modules/seances/webrecovery/geminiClient.js",
  "./modules/seances/webrecovery/icon.svg",
  "./modules/seances/webrecovery/index.html",
  "./modules/seances/webrecovery/intervalsClient.js",
  "./modules/seances/webrecovery/styles.css",
  "./modules/seances/webrecovery/timer.js",
  "./modules/seances/webstrength/app.js",
  "./modules/seances/webstrength/assets/exos/BAND_FACE_PULL.svg",
  "./modules/seances/webstrength/assets/exos/BAND_MONSTER_WALK.svg",
  "./modules/seances/webstrength/assets/exos/BAND_PALLOF_PRESS.svg",
  "./modules/seances/webstrength/assets/exos/BAND_PSOAS_MARCH.svg",
  "./modules/seances/webstrength/assets/exos/CORE_MCGILL_BIG3.svg",
  "./modules/seances/webstrength/assets/exos/DB_COPENHAGEN.svg",
  "./modules/seances/webstrength/assets/exos/DB_FARMER_UNI.svg",
  "./modules/seances/webstrength/assets/exos/DB_RENEGADE_ROW.svg",
  "./modules/seances/webstrength/assets/exos/DB_SL_RDL.svg",
  "./modules/seances/webstrength/assets/exos/DB_STEP_DOWN.svg",
  "./modules/seances/webstrength/assets/exos/KBOX_CALF_ECC.svg",
  "./modules/seances/webstrength/assets/exos/KBOX_HIGH_PULL.svg",
  "./modules/seances/webstrength/assets/exos/KBOX_HIP_THRUST.svg",
  "./modules/seances/webstrength/assets/exos/KBOX_RDL.svg",
  "./modules/seances/webstrength/assets/exos/KBOX_SPLIT_SQUAT.svg",
  "./modules/seances/webstrength/assets/exos/KBOX_SQUAT_BELT.svg",
  "./modules/seances/webstrength/assets/exos/KBOX_SQUAT_HARNESS.svg",
  "./modules/seances/webstrength/assets/exos/SPRINT_ACCEL_DRIVE_15M.svg",
  "./modules/seances/webstrength/assets/exos/SPRINT_DECEL_STICK_LANDING.svg",
  "./modules/seances/webstrength/assets/exos/SPRINT_FLYING_CADENCE_BURST.svg",
  "./modules/seances/webstrength/assets/exos/SPRINT_RESISTED_BAND_START.svg",
  "./modules/seances/webstrength/assets/exos/SPRINT_UPHILL_POWER_DRIVE.svg",
  "./modules/seances/webstrength/assets/exos/USER_BIRD_DOG_ANTI_ROTATION_AU_SOL.svg",
  "./modules/seances/webstrength/assets/exos/USER_GAINAGE_PLANCHE_VENTRALE_GAINAGE_PROFOND.svg",
  "./modules/seances/webstrength/assets/exos/USER_TIRAGE_HORIZONTAL_ELASTIQUE.svg",
  "./modules/seances/webstrength/assets/exos/ab_wheel_offset_angle.svg",
  "./modules/seances/webstrength/assets/exos/ab_wheel_rollout_knees.svg",
  "./modules/seances/webstrength/assets/exos/band_acceleration_step_out.svg",
  "./modules/seances/webstrength/assets/exos/band_chop_diagonal.svg",
  "./modules/seances/webstrength/assets/exos/band_clamshell_resisted.svg",
  "./modules/seances/webstrength/assets/exos/band_high_knee_drive_fast.svg",
  "./modules/seances/webstrength/assets/exos/band_pallof_press_split.svg",
  "./modules/seances/webstrength/assets/exos/band_tibialis_dorsiflexion.svg",
  "./modules/seances/webstrength/assets/exos/barbell_bent_row_overhand.svg",
  "./modules/seances/webstrength/assets/exos/barbell_hang_high_pull_light.svg",
  "./modules/seances/webstrength/assets/exos/barbell_overhead_press_strict.svg",
  "./modules/seances/webstrength/assets/exos/barbell_romanian_deadlift_tempo.svg",
  "./modules/seances/webstrength/assets/exos/db_deadbug_hold_load.svg",
  "./modules/seances/webstrength/assets/exos/db_one_arm_row_brace.svg",
  "./modules/seances/webstrength/assets/exos/db_step_up_high_box.svg",
  "./modules/seances/webstrength/assets/exos/kb_goblet_cossack_squat.svg",
  "./modules/seances/webstrength/assets/exos/kb_hip_thrust_single.svg",
  "./modules/seances/webstrength/assets/exos/kb_rack_march.svg",
  "./modules/seances/webstrength/assets/exos/kb_strict_press_bottom_up.svg",
  "./modules/seances/webstrength/assets/exos/kb_suitcase_carry.svg",
  "./modules/seances/webstrength/assets/exos/kb_swing_snap_velocity.svg",
  "./modules/seances/webstrength/assets/exos/kb_windmill_light.svg",
  "./modules/seances/webstrength/assets/exos/kbox_calf_press_bent_knee.svg",
  "./modules/seances/webstrength/assets/exos/kbox_high_pull_velocity.svg",
  "./modules/seances/webstrength/assets/exos/kbox_single_leg_rdl.svg",
  "./modules/seances/webstrength/assets/exos/kbox_squat_velocity_light.svg",
  "./modules/seances/webstrength/assets/exos/plyo_ankle_pogo_double.svg",
  "./modules/seances/webstrength/assets/exos/plyo_ankle_pogo_single.svg",
  "./modules/seances/webstrength/assets/exos/plyo_box_jump_step_down.svg",
  "./modules/seances/webstrength/assets/exos/plyo_lateral_skater_bound.svg",
  "./modules/seances/webstrength/assets/exos/plyo_push_up_explosive_incline.svg",
  "./modules/seances/webstrength/assets/exos/plyo_split_scissor_switch.svg",
  "./modules/seances/webstrength/assets/exos/pull_up_pronation_scap_isometric.svg",
  "./modules/seances/webstrength/assets/exos/pull_up_pronation_strict_bw.svg",
  "./modules/seances/webstrength/assets/exos/pull_up_pronation_tempo_ecc.svg",
  "./modules/seances/webstrength/catalog.js",
  "./modules/seances/webstrength/directoryBuilder.js",
  "./modules/seances/webstrength/engine.js",
  "./modules/seances/webstrength/extendedCatalog.js",
  "./modules/seances/webstrength/fallbackGenerator.js",
  "./modules/seances/webstrength/gemini-help-widget-init.js",
  "./modules/seances/webstrength/geminiClient.js",
  "./modules/seances/webstrength/icon.svg",
  "./modules/seances/webstrength/index.html",
  "./modules/seances/webstrength/intervalsClient.js",
  "./modules/seances/webstrength/mdParser.js",
  "./modules/seances/webstrength/styles.css",
  "./modules/seances/webstrength/svgHelper.js",
];

const PRECACHE_ASSETS = [...TIER0_ASSETS, ...TIER1_ASSETS];
const TIER1_CONCURRENCY = 6;

async function precacheTier1Resilient() {
  const cache = await caches.open(CACHE_VERSION);
  let cursor = 0;

  async function worker() {
    while (cursor < TIER1_ASSETS.length) {
      const idx = cursor;
      cursor += 1;
      const assetUrl = TIER1_ASSETS[idx];
      try {
        const existing = await cache.match(assetUrl);
        if (existing) continue;
        const resp = await fetch(assetUrl, { cache: "no-cache" });
        if (resp && resp.ok) {
          await cache.put(assetUrl, resp);
        }
      } catch {
        // Résilience individuelle : un échec isolé ne bloque ni l'activation ni les autres assets
      }
    }
  }

  const workers = Array.from({ length: TIER1_CONCURRENCY }, () => worker());
  await Promise.all(workers);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(TIER0_ASSETS))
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
      .then(() => {
        precacheTier1Resilient().catch(() => {});
      })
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
