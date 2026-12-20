#!/usr/bin/env bash
# Build-free end-to-end test of scripts/deploy.sh against a temp DEPLOY_ROOT. Releases are faked (a "complete"
# marker + dist/index.html) so no npm/vite runs; no sudo is ever reached (a tripwire `sudo` is first on PATH).
# Run: npm run test:deploy   (needs origin/main and >= 8 first-parent commits; not part of `npm test` for that reason)
set -euo pipefail

REPO_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEPLOY="$REPO_DIR/scripts/deploy.sh"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/mm-deploy-selftest.XXXXXX")"
PASS=0
FAIL=0

cleanup() {
  if [ -n "${SRV_PID:-}" ]; then kill "$SRV_PID" 2>/dev/null || true; fi
  chmod -R u+w "$TMP" 2>/dev/null || true
  rm -rf -- "$TMP"
}
trap cleanup EXIT

ok() { PASS=$((PASS + 1)); printf 'PASS  %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf 'FAIL  %s\n' "$1"; }
check() { # check <name> <command...>
  local n="$1"
  shift
  if "$@"; then ok "$n"; else bad "$n"; fi
}

git -C "$REPO_DIR" rev-parse --verify --quiet origin/main >/dev/null || {
  echo "selftest needs origin/main" >&2
  exit 2
}

# Tripwire: any sudo call from the code under test is a failure.
mkdir -p "$TMP/bin"
printf '#!/bin/sh\necho called >> "%s/sudo-called"\nexit 1\n' "$TMP" >"$TMP/bin/sudo"
chmod +x "$TMP/bin/sudo"
export PATH="$TMP/bin:$PATH"

mapfile -t SHAS < <(git -C "$REPO_DIR" rev-list --first-parent -n 8 origin/main)
[ "${#SHAS[@]}" -ge 8 ] || {
  echo "need >= 8 first-parent commits" >&2
  exit 2
}
M0="${SHAS[0]}"
M1="${SHAS[1]}"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
# A dangling commit that is not an ancestor of origin/main (no ref is moved).
OFF="$(git -C "$REPO_DIR" commit-tree "origin/main^{tree}" -p origin/main -m selftest-off-main)"

fake_release() { # fake_release <root> <sha> <mtime-epoch>
  local d="$1/releases/$2"
  mkdir -p "$d/dist" "$d/server/db/migrations"
  : >"$d/dist/index.html"
  git -C "$REPO_DIR" ls-tree --name-only "$2" server/db/migrations/ 2>/dev/null | while read -r f; do
    : >"$d/server/db/migrations/$(basename "$f")"
  done
  printf '%s\n%s\n' "$2" "fake" >"$d/.mm-release-complete"
  touch -d "@$3" "$d/.mm-release-complete"
  chmod -R a-w "$d"
}
new_root() { local r="$TMP/root-$1"; mkdir -p "$r/releases"; printf '%s' "$r"; }
dep() { # dep <root> args...  (env DEPLOY_* passes through)
  local r="$1"
  shift
  DEPLOY_ROOT="$r" "$DEPLOY" "$@"
}
cur() { basename "$(readlink "$1/current" 2>/dev/null || echo none)"; }
prev() { head -n 1 "$1/previous" 2>/dev/null || echo none; }
listing() { find "$1" -printf '%p %y %l %m %s %T@\n' | sort; }

# --- switch / previous / reuse -------------------------------------------------------------------------------
R="$(new_root a)"
fake_release "$R" "$M0" 2000
fake_release "$R" "$M1" 2001
dep "$R" "$M0" --no-fetch --no-restart 2>"$TMP/e1" || true
check "deploy origin/main sha switches current" test "$(cur "$R")" = "$M0"
check "first deploy leaves previous absent" test "$(prev "$R")" = none
dep "$R" "$M1" --no-fetch --no-restart 2>"$TMP/e2" || true
check "second deploy switches current" test "$(cur "$R")" = "$M1"
check "previous records the release left" test "$(prev "$R")" = "$M0"
dep "$R" "$M1" --no-fetch --no-restart 2>"$TMP/e3" || true
check "redeploy of current says already current" grep -q 'already current' "$TMP/e3"
dep "$R" "$M0" --no-fetch --no-restart 2>"$TMP/e4" || true
check "existing complete release is reused" grep -q 'reusing' "$TMP/e4"
check "reuse switches current" test "$(cur "$R")" = "$M0"
check "symlink is relative-safe absolute target" test "$(readlink "$R/current")" = "$R/releases/$M0"

# --- ancestor / ref validation ---------------------------------------------------------------------------------
fake_release "$R" "$OFF" 2002
if dep "$R" "$OFF" --no-fetch --no-restart 2>"$TMP/e5"; then bad "off-main commit refused"; else ok "off-main commit refused"; fi
check "refused deploy leaves current unchanged" test "$(cur "$R")" = "$M0"
dep "$R" "$OFF" --no-fetch --no-restart --allow-non-main 2>"$TMP/e6" || true
check "--allow-non-main accepts off-main commit" test "$(cur "$R")" = "$OFF"
check "previous = release before allow-non-main" test "$(prev "$R")" = "$M0"
if dep "$R" -x --no-fetch --no-restart 2>"$TMP/e7"; then bad "ref starting with - refused"; else ok "ref starting with - refused"; fi
if dep "$R" no-such-ref-zzz --no-fetch --no-restart 2>"$TMP/e8"; then bad "unresolvable ref refused"; else ok "unresolvable ref refused"; fi
check "bad refs leave current unchanged" test "$(cur "$R")" = "$OFF"

# --- rollback ----------------------------------------------------------------------------------------------------
dep "$R" --rollback --no-restart 2>"$TMP/e9" || true
check "--rollback switches to previous" test "$(cur "$R")" = "$M0"
check "--rollback records the release left" test "$(prev "$R")" = "$OFF"
R2="$(new_root b)"
fake_release "$R2" "$M0" 2000
dep "$R2" "$M0" --no-fetch --no-restart 2>/dev/null || true
if dep "$R2" --rollback --no-restart 2>"$TMP/e10"; then bad "--rollback without previous fails"; else ok "--rollback without previous fails"; fi
check "failed rollback changes nothing" test "$(cur "$R2")" = "$M0"

# --- health: auto-rollback and success ----------------------------------------------------------------------------
# State here: current=M0, previous=OFF.
if DEPLOY_HEALTH_URL=http://127.0.0.1:1/api/health DEPLOY_HEALTH_TIMEOUT=3 dep "$R" "$M1" --no-fetch --no-restart 2>"$TMP/e11"; then
  bad "failed health check exits non-zero"
else ok "failed health check exits non-zero"; fi
check "failed health check switches back" test "$(cur "$R")" = "$M0"
check "failed health check restores previous" test "$(prev "$R")" = "$OFF"

PORT="$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")"
node -e "require('http').createServer((q,r)=>{r.statusCode=q.url==='/api/health'?200:404;r.end('ok')}).listen(${PORT},'127.0.0.1')" &
SRV_PID=$!
sleep 1
if DEPLOY_HEALTH_URL="http://127.0.0.1:${PORT}/api/health" DEPLOY_HEALTH_TIMEOUT=6 dep "$R" "$M1" --no-fetch --no-restart 2>"$TMP/e12"; then
  ok "healthy deploy exits 0"
else bad "healthy deploy exits 0"; fi
check "healthy deploy keeps new release" test "$(cur "$R")" = "$M1"
kill "$SRV_PID" 2>/dev/null || true
SRV_PID=

# --- prune --------------------------------------------------------------------------------------------------------
R3="$(new_root c)"
for i in 0 1 2 3 4 5 6; do fake_release "$R3" "${SHAS[$i]}" $((9000 - i * 100)); done # idx0 newest
mkdir -p "$TMP/root-c/other" "$R3/releases/notasha"
: >"$R3/other/keep.txt"
ln -sfn "$R3/releases/${SHAS[4]}" "$R3/current"
printf '%s\n' "${SHAS[5]}" >"$R3/previous"
STALE="$R3/releases/.tmp-${SHAS[2]}-123"
mkdir -p "$STALE/x"
chmod -R a-w "$STALE"
DEPLOY_KEEP=2 dep "$R3" "${SHAS[4]}" --no-fetch --no-restart 2>"$TMP/e13" || true
for i in 0 1 4 5; do check "prune keeps idx$i (newest2/current/previous)" test -d "$R3/releases/${SHAS[$i]}"; done
for i in 2 3 6; do check "prune removes idx$i" test ! -e "$R3/releases/${SHAS[$i]}"; done
check "prune leaves sibling dir outside releases" test -f "$R3/other/keep.txt"
check "prune leaves non-sha dir inside releases" test -d "$R3/releases/notasha"
check "stale .tmp dir removed" test ! -e "$STALE"
check "current untouched by prune" test "$(cur "$R3")" = "${SHAS[4]}"

# --- dry-run --------------------------------------------------------------------------------------------------------
R4="$(new_root d)"
fake_release "$R4" "$M0" 2000
fake_release "$R4" "$M1" 2001
dep "$R4" "$M0" --no-fetch --no-restart 2>/dev/null || true
before="$(listing "$R4")"
dep "$R4" "${SHAS[3]}" --dry-run --no-fetch --migrate 2>"$TMP/e14" || true
dep "$R4" "$M1" --dry-run --no-fetch 2>>"$TMP/e14" || true
dep "$R4" --rollback --dry-run 2>>"$TMP/e14" || true
after="$(listing "$R4")"
check "dry-run leaves tree identical" test "$before" = "$after"
check "dry-run prints DRY-RUN lines" grep -q 'DRY-RUN' "$TMP/e14"
if DEPLOY_ROOT="$TMP/never-created" "$DEPLOY" --dry-run --no-fetch 2>"$TMP/e15"; then ok "dry-run on missing root exits 0"; else bad "dry-run on missing root exits 0"; fi
check "dry-run on missing root creates nothing" test ! -e "$TMP/never-created"
check "no sudo reached anywhere" test ! -e "$TMP/sudo-called"

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
