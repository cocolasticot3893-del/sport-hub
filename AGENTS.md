# sport-hub — App Shell PWA Unifié (Vague 1)

## Rôle
App Shell PWA unique (Option 1 GitHub Pages, zéro build Node/Vite) hébergeant les modules de `01_SPORT_BIO` en `<iframe>` même origine (isolation CSS/DOM, partage intégral de `localStorage` et du Service Worker racine).

## Commandes `just`
- `just start` : sert l'App Shell en local sur `http://127.0.0.1:8090` (Python `http.server`, port `8090`).
- `just test` : vérifie la syntaxe JS (`node --check`) et exécute `node --test tests/hub.test.mjs`.
- `just health` : vérifie la présence de `manifest.json`, `sw.js`, `config/modules.registry.json` et des modules actifs.

## Règles Qualité & Sécurité
- **Un seul Service Worker** (`sw.js` racine) : `skipWaiting()`, `clients.claim()`, purge des anciens caches (`caches.delete`). Les modules intégrés n'enregistrent jamais leur propre `sw.js`.
- **Sticky header (`PWA_CSS_HEADER_COLLISION`)** : zéro `overflow: hidden` sur un ancêtre du header `position: sticky`.
- **Anti-XSS** : zéro `innerHTML` non échappé sur données utilisateur (`textContent` par défaut).
- **Secrets & Storage** : zéro secret en dur ; `GLOBAL_ATHLETE_VAULT_V1` (`shared/vault.js`) + `ECOSYSTEM_ACTIVITY_LEDGER_V1` (`shared/ecosystemLedger.js`) synchronisés via `shared/hubBridge.js`.
- **Déploiement** : Vanilla JS ES Modules pur, directement publiable sur GitHub Pages.
