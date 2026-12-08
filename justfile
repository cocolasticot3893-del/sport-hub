set shell := ["powershell.exe", "-NoProfile", "-Command"]

# Serveur HTTP local statique sur le port libre 8090 (à enregistrer dans PORTS_REGISTRY.md)
start:
    python -m http.server 8090 --bind 127.0.0.1

# Vérification syntaxe JS (node --check) + tests unitaires Node
test:
    Get-ChildItem -Recurse -Include *.js,*.mjs | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }; `
    node --test tests/hub.test.mjs

# Vérification de santé des artefacts PWA (manifest, SW, registre, modules actifs)
health:
    $req = @("index.html", "styles.css", "app.js", "manifest.json", "sw.js", "icon.svg", "config/modules.registry.json"); `
    $missing = $req | Where-Object { -not (Test-Path $_) }; `
    if ($missing) { Write-Error ("Fichiers manquants : " + ($missing -join ", ")); exit 1 }; `
    $reg = Get-Content "config/modules.registry.json" -Raw | ConvertFrom-Json; `
    $enabled = $reg.modules | Where-Object { $_.enabled -eq $true }; `
    Write-Host ("Sport Hub OK — {0} modules actifs / {1} déclarés" -f $enabled.Count, $reg.modules.Count)
