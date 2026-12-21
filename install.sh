#!/usr/bin/env bash
# openKot (ok) – Installation und Update für macOS/Linux
# Aufruf: curl -fsSL https://raw.githubusercontent.com/silasnetwin/OpenKot/main/install.sh | bash
# Installiert nach $HOME/.openkot/app und macht `ok` global verfügbar.

set -euo pipefail

REPO_URL="https://github.com/silasnetwin/OpenKot.git"
APP_DIR="$HOME/.openkot/app"
MIN_NODE_MAJOR=22

GOLD=$'\033[38;2;255;209;102m'
DARK_GOLD=$'\033[38;2;244;162;97m'
GREEN=$'\033[32m'
RED=$'\033[31m'
YELLOW=$'\033[33m'
GRAY=$'\033[90m'
RESET=$'\033[0m'

step() { printf '\n%s» %s%s\n' "$DARK_GOLD" "$1" "$RESET"; }
gold() { printf '%s%s%s\n' "$GOLD" "$1" "$RESET"; }

fail() {
    printf '\n%s✗ %s%s\n' "$RED" "$1" "$RESET" >&2
    if [ -n "${2:-}" ]; then printf '  %s%s%s\n' "$YELLOW" "$2" "$RESET" >&2; fi
    printf '\n' >&2
    exit 1
}

gold ""
gold "  ✦  openKot · ok  ✦"
gold ""

# ── 1) Voraussetzungen ────────────────────────────────────────────────
step "Prüfe Voraussetzungen (git, node ≥ $MIN_NODE_MAJOR) …"

missing=""
command -v git >/dev/null 2>&1 || missing="$missing git"
command -v node >/dev/null 2>&1 || missing="$missing node"
if [ -n "$missing" ]; then
    fail "Fehlt:$missing" "macOS: brew install node git · Debian/Ubuntu: sudo apt install nodejs npm git"
fi

NODE_RAW="$(node --version 2>/dev/null || true)"
NODE_MAJOR="$(printf '%s' "$NODE_RAW" | sed -E 's/^v([0-9]+).*/\1/')"
if [ -z "$NODE_MAJOR" ] || [ "$NODE_MAJOR" -lt "$MIN_NODE_MAJOR" ]; then
    fail "Node.js ist zu alt (${NODE_RAW:-unbekannt}) – openKot braucht ≥ v$MIN_NODE_MAJOR." "Upgrade z. B. mit nvm: nvm install --lts · macOS: brew upgrade node"
fi
command -v npm >/dev/null 2>&1 || fail "npm wurde nicht gefunden." "npm kommt mit Node.js – installiere Node.js LTS."

printf '  %s✓ git, node %s, npm%s\n' "$GREEN" "$NODE_RAW" "$RESET"

# ── 2) Repo holen oder aktualisieren ──────────────────────────────────
step "Hole openKot nach $APP_DIR …"

if [ -d "$APP_DIR/.git" ]; then
    printf '  %sInstallation gefunden – aktualisiere (git pull --ff-only) …%s\n' "$GRAY" "$RESET"
    git -C "$APP_DIR" pull --ff-only || fail "git pull ist fehlgeschlagen." "Lokale Änderungen in $APP_DIR? Aufräumen und erneut versuchen."
else
    if [ -e "$APP_DIR" ]; then
        if [ -n "$(ls -A "$APP_DIR" 2>/dev/null || true)" ]; then
            fail "$APP_DIR existiert bereits und ist kein openKot-Repo." "Verschiebe oder lösche den Ordner und starte den Befehl erneut."
        fi
        rmdir "$APP_DIR" 2>/dev/null || true
    fi
    mkdir -p "$(dirname "$APP_DIR")"
    git clone "$REPO_URL" "$APP_DIR" || fail "git clone ist fehlgeschlagen."
fi

cd "$APP_DIR"

# ── 3) Abhängigkeiten, Build ──────────────────────────────────────────
step "Installiere Abhängigkeiten (npm install) …"
npm install || fail "npm install ist fehlgeschlagen."

step "Prüfe Laufzeit-Abhängigkeiten …"
if ! node --input-type=module -e '
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const missing = Object.keys(pkg.dependencies ?? {}).filter((name) => !existsSync(join("node_modules", name)));
if (missing.length > 0) { console.error(missing.join(", ")); process.exit(1); }
'; then
    fail "Laufzeit-Abhängigkeiten fehlen." "Lösche $APP_DIR/node_modules und starte die Installation erneut."
fi

step "Baue openKot (npm run build) …"
npm run build || fail "npm run build ist fehlgeschlagen."

# ── 4) Global verlinken ──────────────────────────────────────────────
step "Verlinke ok global (npm link) …"
npm link || fail "npm link ist fehlgeschlagen." "Eventuell fehlen Schreibrechte im globalen npm-Verzeichnis."

if ! command -v ok >/dev/null 2>&1; then
    NPM_BIN="$(npm prefix -g 2>/dev/null)/bin"
    printf '\n  %s! ok ist noch nicht im PATH – füge %s hinzu und öffne das Terminal neu.%s\n' "$YELLOW" "$NPM_BIN" "$RESET"
fi

# ── Erfolg ───────────────────────────────────────────────────────────
printf '\n'
gold "  ────────────────────────────────────────────"
gold "   ✦  openKot wurde installiert!"
gold "  ────────────────────────────────────────────"
gold "   Starte jetzt mit:  ok"
printf '\n'
