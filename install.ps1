# openKot (ok) – Installation und Update für Windows
# Aufruf: irm https://raw.githubusercontent.com/silasnetwin/OpenKot/main/install.ps1 | iex
# Installiert nach $env:USERPROFILE\.openkot\app und macht `ok` global verfügbar.

$ErrorActionPreference = "Stop"

$RepoUrl = "https://github.com/silasnetwin/OpenKot.git"
$AppDir = Join-Path $env:USERPROFILE ".openkot\app"
$MinNodeMajor = 22

function Write-Step {
    param([string]$Text)
    Write-Host ""
    Write-Host "» $Text" -ForegroundColor DarkYellow
}

function Write-Gold {
    param([string]$Text)
    $supportsVt = $false
    try { $supportsVt = [bool]$Host.UI.SupportsVirtualTerminal } catch { }
    if ($supportsVt) {
        Write-Host "$([char]27)[38;2;255;209;102m$Text$([char]27)[0m"
    }
    else {
        Write-Host $Text -ForegroundColor Yellow
    }
}

# Wirft absichtlich statt `exit`, damit `irm … | iex` das Terminal nicht schließt.
function Fail {
    param([string]$Message, [string]$Hint)
    throw @{ Kind = "InstallFail"; Message = $Message; Hint = $Hint }
}

function Invoke-Native {
    param([string]$Name, [scriptblock]$Command)
    & $Command
    if ($LASTEXITCODE -ne 0) { Fail "$Name ist mit Code $LASTEXITCODE fehlgeschlagen." }
}

try {
    Write-Gold ""
    Write-Gold "  ✦  openKot · ok  ✦"
    Write-Gold ""

    # ── 1) Voraussetzungen ────────────────────────────────────────────
    Write-Step "Prüfe Voraussetzungen (git, node ≥ $MinNodeMajor) …"

    $missing = @()
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { $missing += "git" }
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { $missing += "node" }
    if ($missing.Count -gt 0) {
        Fail ("Fehlt: " + ($missing -join ", ")) "Installiere zuerst: winget install OpenJS.NodeJS.LTS Git.Git – danach das Terminal neu öffnen."
    }

    $nodeRaw = (& node --version) 2>$null
    $nodeMajor = 0
    if ($nodeRaw -match '^v(\d+)\.') { $nodeMajor = [int]$Matches[1] }
    if ($nodeMajor -lt $MinNodeMajor) {
        Fail "Node.js ist zu alt ($nodeRaw) – openKot braucht ≥ v$MinNodeMajor." "Upgrade: winget install OpenJS.NodeJS.LTS – danach das Terminal neu öffnen."
    }
    if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
        Fail "npm wurde nicht gefunden." "npm kommt mit Node.js – installiere: winget install OpenJS.NodeJS.LTS"
    }

    Write-Host "  ✓ git, node $nodeRaw, npm" -ForegroundColor Green

    # ── 2) Repo holen oder aktualisieren ──────────────────────────────
    Write-Step "Hole openKot nach $AppDir …"

    if (Test-Path (Join-Path $AppDir ".git")) {
        Write-Host "  Installation gefunden – aktualisiere (git pull --ff-only) …" -ForegroundColor DarkGray
        Invoke-Native "git pull" { git -C $AppDir pull --ff-only }
    }
    else {
        if (Test-Path $AppDir) {
            $existing = @(Get-ChildItem -Force $AppDir)
            if ($existing.Count -gt 0) {
                Fail "$AppDir existiert bereits und ist kein openKot-Repo." "Verschiebe oder lösche den Ordner und starte den Befehl erneut."
            }
            Remove-Item $AppDir -Force
        }
        $parent = Split-Path $AppDir -Parent
        if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        Invoke-Native "git clone" { git clone $RepoUrl $AppDir }
    }

    Push-Location $AppDir
    try {
        # ── 3) Abhängigkeiten, Build ─────────────────────────────────
        Write-Step "Installiere Abhängigkeiten (npm install) …"
        Invoke-Native "npm install" { npm install }

        Write-Step "Prüfe Laufzeit-Abhängigkeiten …"
        $depProbe = @'
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const missing = Object.keys(pkg.dependencies ?? {}).filter((name) => !existsSync(join("node_modules", name)));
if (missing.length > 0) { console.error(missing.join(", ")); process.exit(1); }
'@
        $missingDeps = & node --input-type=module -e $depProbe 2>&1
        if ($LASTEXITCODE -ne 0) {
            Fail "Fehlende Laufzeit-Abhängigkeiten: $missingDeps" "Lösche $AppDir\node_modules und starte die Installation erneut."
        }

        Write-Step "Baue openKot (npm run build) …"
        Invoke-Native "npm run build" { npm run build }

        # ── 4) Global verlinken ──────────────────────────────────────
        Write-Step "Verlinke ok global (npm link) …"
        Invoke-Native "npm link" { npm link }
    }
    finally {
        Pop-Location
    }

    # ok erreichbar? Sonst auf den npm-bin-Pfad hinweisen.
    if (-not (Get-Command ok -ErrorAction SilentlyContinue)) {
        Write-Host ""
        Write-Host "  ! ok ist noch nicht im PATH – füge $env:APPDATA\npm hinzu und öffne das Terminal neu." -ForegroundColor Yellow
    }

    # ── Erfolg ───────────────────────────────────────────────────────
    Write-Host ""
    Write-Gold "  ────────────────────────────────────────────"
    Write-Gold "   ✦  openKot wurde installiert!"
    Write-Gold "  ────────────────────────────────────────────"
    Write-Gold "   Starte jetzt mit:  ok"
    Write-Host ""
}
catch {
    $failure = $_.TargetObject
    if ($failure -is [hashtable] -and $failure.Kind -eq "InstallFail") {
        Write-Host ""
        Write-Host "✗ $($failure.Message)" -ForegroundColor Red
        if ($failure.Hint) { Write-Host "  $($failure.Hint)" -ForegroundColor Yellow }
        Write-Host ""
        return
    }
    throw
}
