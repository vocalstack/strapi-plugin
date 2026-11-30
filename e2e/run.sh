#!/usr/bin/env bash
# The plugin end to end in a basic Strapi 5 project: the package as npm ships it (`npm pack`)
# installed into e2e/app, a real Strapi (`strapi build` + `strapi start`, sqlite), a first
# admin and an API token made at boot, and Chromium driven by Playwright (e2e/strapi.spec.mjs).
#
#   e2e/run.sh                         # against the fake VocalStack (e2e/fake-vocalstack.mjs): no key, no network
#   VOCALSTACK_API_URL=https://api.vocalstack.com VS_API_KEY=vs_key_… e2e/run.sh    # against a real one
#
# Optional: STEPS (default settings,transcribe,stop), AUTO=0 (skip the autoTranscribe pass, a
# restart of Strapi), AUDIO_FILE (default e2e/fixtures/episode.mp3), STRAPI_PORT (4620),
# FAKE_PORT (4621), HEADED=1, CHROMIUM_PATH. Logs and screenshots land in e2e/.tmp. See e2e/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD

STRAPI_PORT="${STRAPI_PORT:-4620}"
FAKE_PORT="${FAKE_PORT:-4621}"
STEPS="${STEPS:-settings,transcribe,stop}"
AUDIO_FILE="${AUDIO_FILE:-$ROOT/e2e/fixtures/episode.mp3}"
AUDIO_FILE="$(cd "$(dirname "$AUDIO_FILE")" && pwd)/$(basename "$AUDIO_FILE")"

TMP=$ROOT/e2e/.tmp
APP=$TMP/app
LOGS=$TMP/logs
SHOTS=$TMP/shots
rm -rf "$LOGS" "$SHOTS"
mkdir -p "$APP" "$LOGS" "$SHOTS"

if [ -n "${VOCALSTACK_API_URL:-}" ] || [ -n "${VS_API_KEY:-}" ]; then
  : "${VOCALSTACK_API_URL:?Set VOCALSTACK_API_URL with VS_API_KEY (or neither, for the fake VocalStack)}"
  : "${VS_API_KEY:?Set VS_API_KEY with VOCALSTACK_API_URL (or neither, for the fake VocalStack)}"
  FAKE=0
  echo "VocalStack: $VOCALSTACK_API_URL"
else
  FAKE=1
  VOCALSTACK_API_URL="http://127.0.0.1:$FAKE_PORT"
  VS_API_KEY=vs_key_e2e_fake
  export JOB_TIMEOUT_MS="${JOB_TIMEOUT_MS:-90000}"
  echo "VocalStack: the fake, on $VOCALSTACK_API_URL"
fi
export VOCALSTACK_API_URL

listening() { node -e 'const s=require("net").connect(+process.argv[1],"127.0.0.1");s.on("connect",()=>process.exit(0));s.on("error",()=>process.exit(1))' "$1"; }
PORTS="$STRAPI_PORT"
[ "$FAKE" = 1 ] && PORTS="$PORTS $FAKE_PORT"
for p in $PORTS; do
  if listening "$p"; then echo "Port $p is in use; stop whatever runs there first (or set STRAPI_PORT / FAKE_PORT)." >&2; exit 1; fi
done

PIDS=""
stop() {
  for pid in $PIDS; do kill "$pid" 2>/dev/null || true; done
  for pid in $PIDS; do wait "$pid" 2>/dev/null || true; done
  PIDS=""
}
trap stop EXIT
trap 'exit 130' INT TERM

echo "== the plugin, built and packed as npm ships it"
npm run build >"$LOGS/plugin-build.log" 2>&1 || { tail -30 "$LOGS/plugin-build.log" >&2; exit 1; }
rm -f "$TMP"/*.tgz
TARBALL="$TMP/$(npm pack --silent --pack-destination "$TMP" | tail -1)"

echo "== the basic Strapi project (e2e/app) in $APP"
rm -rf "$APP/config" "$APP/src" "$APP/.tmp" "$APP/public" "$APP/dist" "$APP/node_modules/@vocalstack/strapi"
cp -R e2e/app/. "$APP/"
mkdir -p "$APP/public/uploads" "$APP/.tmp"
cd "$APP"
STAMP="$(node -e 'const c=require("crypto").createHash("sha256");c.update(require("fs").readFileSync("package-lock.json"));c.update(process.version+process.platform+process.arch);console.log(c.digest("hex"))')"
if [ "$(cat node_modules/.e2e-stamp 2>/dev/null)" != "$STAMP" ]; then
  npm ci --no-audit --no-fund >"$LOGS/app-install.log" 2>&1 || { tail -30 "$LOGS/app-install.log" >&2; exit 1; }
  echo "$STAMP" >node_modules/.e2e-stamp
fi
# As a person installs it: `npm install @vocalstack/strapi`, here from the packed file.
npm install --no-audit --no-fund "$TARBALL" >>"$LOGS/app-install.log" 2>&1 || { tail -30 "$LOGS/app-install.log" >&2; exit 1; }

# This run's own keys, admin and token: nothing is kept between runs.
random() { node -e 'console.log(require("crypto").randomBytes(24).toString("base64url"))'; }
export NODE_ENV=production HOST=127.0.0.1 PORT="$STRAPI_PORT" STRAPI_TELEMETRY_DISABLED=true STRAPI_DISABLE_UPDATE_NOTIFICATION=true
export APP_KEYS="$(random),$(random)" ADMIN_JWT_SECRET="$(random)" API_TOKEN_SALT="$(random)" TRANSFER_TOKEN_SALT="$(random)" ENCRYPTION_KEY="$(random)" JWT_SECRET="$(random)"
export E2E_ADMIN_EMAIL=e2e@example.com E2E_ADMIN_PASSWORD="E2e-$(random)" E2E_TOKEN_FILE="$APP/.tmp/api-token"
STRAPI="node node_modules/@strapi/strapi/bin/strapi.js"

echo "== strapi build"
$STRAPI build >"$LOGS/strapi-build.log" 2>&1 || { tail -40 "$LOGS/strapi-build.log" >&2; exit 1; }

wait_for() {
  # Up when it answers 200.
  for _ in $(seq 1 240); do [ "$(curl -s -o /dev/null -w '%{http_code}' "$1" || true)" = 200 ] && return 0; sleep 0.5; done
  echo "$2 did not start; see $LOGS/" >&2
  tail -40 "$3" >&2
  exit 1
}
start_strapi() {
  VOCALSTACK_AUTO_TRANSCRIBE="$1" $STRAPI start >>"$LOGS/strapi.log" 2>&1 &
  PIDS="$PIDS $!"
  wait_for "http://127.0.0.1:$STRAPI_PORT/admin" Strapi "$LOGS/strapi.log"
}
spec() {
  (
    cd "$ROOT"
    STEPS="$1" STRAPI_URL="http://127.0.0.1:$STRAPI_PORT" ADMIN_EMAIL="$E2E_ADMIN_EMAIL" ADMIN_PASSWORD="$E2E_ADMIN_PASSWORD" \
      STRAPI_API_TOKEN="$(cat "$E2E_TOKEN_FILE")" AUDIO_FILE="$AUDIO_FILE" VS_API_KEY="$VS_API_KEY" VS_API_URL="$VOCALSTACK_API_URL" \
      SHOTS_DIR="$SHOTS" node e2e/strapi.spec.mjs
  )
}

if [ "$FAKE" = 1 ]; then
  PORT="$FAKE_PORT" FAKE_KEY="$VS_API_KEY" node "$ROOT/e2e/fake-vocalstack.mjs" >"$LOGS/fake-vocalstack.log" 2>&1 &
  PIDS="$PIDS $!"
  wait_for "$VOCALSTACK_API_URL/health" "The fake VocalStack" "$LOGS/fake-vocalstack.log"
fi

echo "== strapi start, then $STEPS"
start_strapi false
spec "$STEPS"

if [ "${AUTO:-1}" != 0 ]; then
  echo "== strapi restarted with autoTranscribe on, then auto"
  STRAPI_PID="${PIDS##* }"
  kill "$STRAPI_PID" && wait "$STRAPI_PID" 2>/dev/null || true
  PIDS="${PIDS% *}"
  start_strapi true
  spec auto
fi
echo "== passed"
