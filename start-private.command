#!/bin/bash
# DairySathi with sign-in, family and the Bazaar, on this Mac only: http://localhost:3000
# SMS codes are pretend (MOCK_SMS): each one shows up in the app and in this window. Data: data/mock-private.
cd "$(dirname "$0")"
echo "Node $(node -v)"
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then echo "Node 22 or newer is needed (node:sqlite)."; read -n1; exit 1; fi
[ -d node_modules ] || npm install
npm run build || { echo "Build failed"; read -n1; exit 1; }
lsof -ti tcp:3000 | xargs kill 2>/dev/null
PRIVATE_MODE=true MOCK_SMS=true PRIVATE_DATA_DIR=./data/mock-private node --env-file-if-exists=.env server/index.js
