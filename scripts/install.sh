#!/usr/bin/env bash
set -euo pipefail
if [ "$(uname -s)" != Linux ]; then echo 'This installer targets Linux.' >&2; exit 1; fi
for cmd in git node npm tar; do command -v "$cmd" >/dev/null || { echo "Install $cmd using your distribution or official vendor instructions first." >&2; exit 1; }; done
node -e 'if(Number(process.versions.node.split(".")[0])<24)process.exit(1)' || { echo 'Node.js 24 or later is required.' >&2; exit 1; }
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ] || { [ "$#" -eq 2 ] && [ "$2" != --with-ai ]; }; then echo 'Usage: bash scripts/install.sh /absolute/new/install/path [--with-ai]' >&2; exit 1; fi
target=$1
case "$target" in /*) ;; *) echo 'Use an absolute path.' >&2; exit 1;; esac
if [ -e "$target" ]; then echo 'Destination already exists; it will not be overwritten.' >&2; exit 1; fi
source_root=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$target"
git -C "$source_root" archive HEAD | tar -x -C "$target"
cd "$target"
umask 077
npm ci --ignore-scripts
npm run build
node scripts/setup.mjs
if [ "${2:-}" = --with-ai ]; then npm run setup:ai; fi
echo "Installed source build into $target. Configure .env, then run: cd '$target' && npm start"
echo 'Panel binds to 127.0.0.1:8080. Use an SSH tunnel or HTTPS reverse proxy.'
