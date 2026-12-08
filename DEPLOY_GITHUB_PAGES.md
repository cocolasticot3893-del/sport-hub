# Déploiement GitHub Pages & Migration Pixel

## 1. Publication sur `cocolasticot3893-del/sport-hub` (branche `main`, racine `/`)

```powershell
cd C:\Workspace\01_SPORT_BIO\sport-hub
git init
git branch -M main
git remote add origin https://github.com/cocolasticot3893-del/sport-hub.git
git add -A
git commit -m "feat(sport-hub): deploy App Shell PWA"
git push -u origin main
```

Activer GitHub Pages : **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `/ (root)` → Save**.
URL de production : `https://cocolasticot3893-del.github.io/sport-hub/`

## 2. Procédure de migration Pixel (4 étapes)

1. **Export JSON des anciens réglages** : depuis les anciens modules/réglages, exporter la sauvegarde JSON (ou préparer `INTERVALS_ATHLETE_ID`, `INTERVALS_API_KEY`, `GEMINI_API_KEY`, `DRIVE_WEBHOOK_URL`).
2. **Saisie unique / Import dans Paramètres Sport Hub** : ouvrir `https://cocolasticot3893-del.github.io/sport-hub/` sur Chrome Pixel → **⚙ Paramètres** → **Importer sauvegarde JSON** (ou saisir les clés une seule fois) → **Enregistrer**.
3. **Installation icône unique (PWA)** : menu Chrome `⋮` → **Ajouter à l'écran d'accueil / Installer l'application** (une seule icône Sport Hub unifiée).
4. **Mise à jour MacroDroid (`Garmin Connect` post-sortie)** : remplacer l'URL cible par :
   `https://cocolasticot3893-del.github.io/sport-hub/#pilotage/physio-telemetry?mode=debrief`
   *(Note : l'alias `?source=garmin` — `#pilotage/physio-telemetry?source=garmin` — est également accepté et déclenche le même mode débrief post-sortie.)*
