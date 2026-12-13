#!/bin/bash
# Starts DairySathi on this Mac at http://localhost:3000 (demo customers, your .env keys).
cd "$(dirname "$0")"
echo "Node $(node -v)"
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then echo "Node 22 or newer is needed (node:sqlite)."; read -n1; exit 1; fi
[ -d node_modules ] || npm install
npm run build || { echo "Build failed"; read -n1; exit 1; }
lsof -ti tcp:3000 | xargs kill 2>/dev/null
SEED_DEMO=true DEMO_TOOLS=true node --env-file-if-exists=.env server/index.js
