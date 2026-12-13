#!/bin/bash
# Sets up Hermes for DairySathi's agents on this Mac, then starts its API. Run it by double-clicking.
#
#  - A separate Hermes profile, "dairysathi", so the app never shares your own Hermes's memory or tools.
#  - Signed in with your ChatGPT / Codex plan (openai-codex), model gpt-5.6-luna, low reasoning effort.
#  - No tools for its API (no terminal, files, web), and Hermes's own memory off: DairySathi keeps its
#    own memory per dairy. The app checks the tools again itself and uses Sarvam if any are on.
#  - Its API: this Mac runs one Hermes gateway for every profile, so the API listener is switched on
#    once (localhost only, port 8642) with profile multiplexing (gateway.multiplex_profiles), and this
#    profile answers under /p/dairysathi/v1 with its own random key. The address and key go to this
#    project's .env (AGENT_PROVIDER=hermes). Keys are never printed. Hermes will not open its API
#    without a key, so the default profile gets a random one too; it is never given to the app, so
#    your default profile's full agent stays unreachable from DairySathi.
cd "$(dirname "$0")/.."
P=dairysathi; PORT=8642; MODEL=${HERMES_DAIRY_MODEL:-gpt-5.6-luna}
LOG=data/hermes-setup.log; mkdir -p data; : > "$LOG"
say() { echo "$@" | tee -a "$LOG"; }
run() { echo "\$ $*" >> "$LOG"; "$@" >> "$LOG" 2>&1 < /dev/null; echo "  -> exit $?" >> "$LOG"; }
command -v hermes >/dev/null || { say "Hermes is not installed."; read -n1; exit 1; }
say "Hermes: $(hermes --version 2>&1 | head -1)"

# 1. The profile
if hermes profile list 2>/dev/null | grep -qE "^[[:space:][:punct:]◆]*$P[[:space:]]"; then say "Profile $P: already there"
else say "Creating profile $P"; run hermes profile create "$P"; fi
H=$(hermes -p "$P" config path 2>/dev/null | xargs dirname 2>/dev/null); [ -d "$H" ] || H="$HOME/.hermes/profiles/$P"
say "Profile folder: $H"

# 2. Model, memory, tools
run hermes -p "$P" config set model.provider openai-codex
run hermes -p "$P" config set model.default "$MODEL"
run hermes -p "$P" config set agent.reasoning_effort low
run hermes -p "$P" config set memory.memory_enabled false
run hermes -p "$P" config set memory.user_profile_enabled false
run hermes -p "$P" config set platform_toolsets.api_server "[]"
printf '%s\n' "You are one part of DairySathi, a dairy app. Follow the system message exactly and reply only with what it asks for: no greetings, no tools, no extra words." > "$H/SOUL.md"

# 3. Sign-in (opens your browser once if this profile has no ChatGPT sign-in yet)
if ! hermes -p "$P" auth list 2>/dev/null | grep -qi codex; then
  say "Sign in with ChatGPT for the $P profile (a browser window opens):"
  hermes -p "$P" auth add openai-codex
fi

# 4. The API. The listener is the host gateway's (default profile .env); the key is this profile's.
ENVF="$H/.env"; touch "$ENVF"
setenv() { local f=$1 k=$2 v=$3; touch "$f"; grep -v "^$k=" "$f" > "$f.tmp"; echo "$k=$v" >> "$f.tmp"; mv "$f.tmp" "$f"; }
unsetenv() { local f=$1 k=$2; [ -f "$f" ] && { grep -v "^$k=" "$f" > "$f.tmp"; mv "$f.tmp" "$f"; }; }
for k in API_SERVER_ENABLED API_SERVER_PORT API_SERVER_HOST; do unsetenv "$ENVF" $k; done # a served profile must not open its own port
KEY=$(grep -E '^API_SERVER_KEY=' "$ENVF" | cut -d= -f2-); [ -n "$KEY" ] || KEY=$(openssl rand -hex 24)
setenv "$ENVF" API_SERVER_KEY "$KEY"; setenv "$ENVF" API_SERVER_MODEL_NAME $P
DEF="$HOME/.hermes/.env"
setenv "$DEF" API_SERVER_ENABLED true
grep -q '^API_SERVER_HOST=' "$DEF" 2>/dev/null || setenv "$DEF" API_SERVER_HOST 127.0.0.1
# The API does not start without a key. The default profile's own key stays here and is never shown.
grep -qE '^API_SERVER_KEY=.+' "$DEF" 2>/dev/null || setenv "$DEF" API_SERVER_KEY "$(openssl rand -hex 32)"
# /p/<profile>/v1 exists only with multiplexing on.
run hermes -p default config set gateway.multiplex_profiles true
PORT=$(grep -E '^API_SERVER_PORT=' "$DEF" | cut -d= -f2-); PORT=${PORT:-8642}
URL="http://127.0.0.1:$PORT/p/$P/v1"
setenv .env AGENT_PROVIDER hermes; setenv .env AGENT_PIPELINE agents; setenv .env HERMES_API_URL "$URL"; setenv .env HERMES_API_KEY "$KEY"; setenv .env HERMES_MODEL $P
chmod 600 "$ENVF" "$DEF" .env
say "API address: $URL (key written to the profile and to .env, not shown)."

# 5. Start it and check it. One Hermes gateway serves every profile on this Mac, so it is restarted to
#    pick up this profile's API settings (your own Hermes chats carry on after a few seconds).
say "Restarting the Hermes gateway so it opens its API on port $PORT"
run hermes -p default gateway restart
for i in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$PORT/health" && break; sleep 1; done
run hermes gateway list
curl -s -o /dev/null -w "API on $PORT: HTTP %{http_code}\n" "http://127.0.0.1:$PORT/health" | tee -a "$LOG"
if ! curl -s -o /dev/null "http://127.0.0.1:$PORT/health"; then
  say "Hermes's API did not open on port $PORT. To see why, open Terminal and run:  hermes -p default gateway stop; hermes gateway"
  say "and look for the line '[API Server] API server listening on http://127.0.0.1:$PORT' or an error just before it."
  read -n1; exit 1
fi
say "Profile reachable: $(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $KEY" "$URL/models") (200 is right; 404 means multiplexing is off)"
AUTH="Authorization: Bearer $KEY"
# The toolsets switched on for this profile's API, by name (a plugin's switch themselves on everywhere).
toolsets_on() { curl -s -H "$AUTH" "$URL/toolsets" | tee -a "$LOG" | python3 -c 'import json,sys
d=json.load(sys.stdin); sets=d.get("data") or d.get("toolsets") or []
print(" ".join(s.get("name","?") for s in sets if s.get("enabled") is not False and s.get("tools")))' 2>/dev/null; }
ON=$(toolsets_on)
if [ -n "$ON" ]; then
  say "Switching off for DairySathi's API only (your own Hermes keeps them): $ON"
  for t in $ON; do
    run hermes -p "$P" tools disable "$t" --platform api_server
    run hermes -p "$P" plugins disable "$t"
  done
  run hermes -p default gateway restart
  for i in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$PORT/health" && break; sleep 1; done
  ON=$(toolsets_on)
fi
say "Tools switched on for its API (must be none): ${ON:-none (good)}"
[ -n "$ON" ] && say "  DairySathi will not use Hermes while these are on. Run:  hermes -p $P tools   and switch them off for the API server."
START=$(python3 -c 'import time;print(time.time())')
REPLY=$(curl -s -m 60 -H "$AUTH" -H 'content-type: application/json' "$URL/chat/completions" \
  -d '{"model":"dairysathi","stream":false,"max_tokens":20,"messages":[{"role":"system","content":"Reply with the single word: ready"},{"role":"user","content":"ready?"}]}')
END=$(python3 -c 'import time;print(time.time())')
say "Test reply: $(echo "$REPLY" | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d["choices"][0]["message"]["content"])' 2>/dev/null || echo "$REPLY" | head -c 300)"
say "Took $(python3 -c "print(round($END-$START,2))") s"
say "== done. Keep this Mac awake while the app uses Hermes. Restart DairySathi (start-private.command) to pick up .env."
