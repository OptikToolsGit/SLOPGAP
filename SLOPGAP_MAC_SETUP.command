#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"

# Ensure Apple Silicon Homebrew, Intel Homebrew, and common Node managers are on PATH when launched from Finder
for p in "/opt/homebrew/bin" "/usr/local/bin" "$HOME/.volta/bin" "$HOME/.fnm/current/bin" "$HOME/.asdf/shims" "$HOME/.local/share/mise/shims"; do
  if [ -d "$p" ] && [[ ":$PATH:" != *":$p:"* ]]; then
    PATH="$p:$PATH"
  fi
done
if ! command -v node >/dev/null 2>&1 && [ -d "$HOME/.nvm/versions/node" ]; then
  NVM_VER="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sed 's/^v//' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1 || true)"
  if [ -n "$NVM_VER" ] && [ -d "$HOME/.nvm/versions/node/v$NVM_VER/bin" ]; then
    PATH="$HOME/.nvm/versions/node/v$NVM_VER/bin:$PATH"
  elif [ -n "$NVM_VER" ] && [ -d "$HOME/.nvm/versions/node/$NVM_VER/bin" ]; then
    PATH="$HOME/.nvm/versions/node/$NVM_VER/bin:$PATH"
  fi
fi
export PATH

NODE_OK=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0]) || 0' 2>/dev/null || echo 0)"
  if [ "$NODE_MAJOR" -ge 18 ] 2>/dev/null; then
    NODE_OK=1
  fi
fi

if [ "$NODE_OK" -ne 1 ]; then
  echo ""
  echo "=============================================================="
  echo "  Node.js 18+ is required to open the Slopgap Setup Wizard."
  if command -v node >/dev/null 2>&1; then
    echo "  Detected: $(node -v 2>/dev/null || echo unknown) (too old)"
  fi
  echo "  Install Node.js 18+ LTS free from: https://nodejs.org"
  echo "  Then double-click SLOPGAP_MAC_SETUP.command again."
  echo "=============================================================="
  echo ""
  read -r -p "Press Enter to close..." _
  exit 1
fi

echo ""
echo "Starting Slopgap Setup Wizard (local loopback only on 127.0.0.1)..."
echo "Keep this window open while using the wizard, or close it when done."
echo ""
node "$DIR/slopgap/setup_wizard.mjs" "$@" || {
  rc=$?
  echo ""
  echo "Wizard exited with code $rc."
  read -r -p "Press Enter to close..." _
  exit "$rc"
}
