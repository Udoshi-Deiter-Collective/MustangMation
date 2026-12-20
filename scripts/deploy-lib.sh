#!/usr/bin/env bash
# Shared functions for scripts/deploy.sh and scripts/deploy-cutover.sh. Sourced; no side effects at source time.
# Conventions: argv arrays only (no eval, no `bash -c "$var"`), DEPLOY_ROOT validated before any use, and a single
# deletion primitive (safe_remove_release) that can only ever remove a directory directly under $DEPLOY_ROOT/releases.

DEPLOY_ROOT="${DEPLOY_ROOT:-/srv/mustangmation}"
DEPLOY_HEALTH_URL_DEFAULT="http://127.0.0.1:3100/api/health"
DRY_RUN="${DRY_RUN:-0}"
NO_RESTART="${NO_RESTART:-0}"

_ts() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { printf '[deploy] %s %s\n' "$(_ts)" "$*" >&2; }
warn() { printf '[deploy] %s WARN: %s\n' "$(_ts)" "$*" >&2; }
die() {
  printf '[deploy] %s ERROR: %s\n' "$(_ts)" "$*" >&2
  exit 1
}

# Execute argv, or print it in dry-run mode.
run() {
  if [ "$DRY_RUN" = "1" ]; then
    local out="DRY-RUN:" a
    for a in "$@"; do out+=" $(printf '%q' "$a")"; done
    printf '%s\n' "$out" >&2
    return 0
  fi
  "$@"
}

validate_root() {
  case "$DEPLOY_ROOT" in
    /*) ;;
    *) die "DEPLOY_ROOT must be an absolute path" ;;
  esac
  [ "$DEPLOY_ROOT" != "/" ] || die "DEPLOY_ROOT must not be /"
  case "$DEPLOY_ROOT" in
    *$'\n'*) die "DEPLOY_ROOT must not contain a newline" ;;
    */../* | */.. | */./* | */.) die "DEPLOY_ROOT must not contain . or .. segments" ;;
  esac
  DEPLOY_ROOT="${DEPLOY_ROOT%/}"
  RELEASES="$DEPLOY_ROOT/releases"
}

is_sha() { [[ "${1:-}" =~ ^[0-9a-f]{40}$ ]]; }

release_complete() {
  local sha="$1" m="$RELEASES/$1/.mm-release-complete"
  [ -f "$m" ] || return 1
  [ "$(head -n 1 "$m")" = "$sha" ] || return 1
  [ -f "$RELEASES/$sha/dist/index.html" ]
}

# Atomic switch: build the symlink under a temp name, then rename over `current`.
switch_current() {
  local sha="$1"
  is_sha "$sha" || die "switch_current: bad sha"
  local tmp="$DEPLOY_ROOT/.current.tmp.$$"
  run ln -sfn "$RELEASES/$sha" "$tmp"
  run mv -T "$tmp" "$DEPLOY_ROOT/current"
}

current_sha() {
  local t b
  t="$(readlink "$DEPLOY_ROOT/current" 2>/dev/null || true)"
  [ -n "$t" ] || return 0
  b="$(basename "$t")"
  if is_sha "$b"; then printf '%s\n' "$b"; fi
}

previous_sha() {
  local p
  [ -f "$DEPLOY_ROOT/previous" ] || return 0
  p="$(head -n 1 "$DEPLOY_ROOT/previous")"
  if is_sha "$p"; then printf '%s\n' "$p"; fi
}

write_previous() {
  local sha="$1"
  is_sha "$sha" || die "write_previous: bad sha"
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY-RUN: would record previous=$sha"
    return 0
  fi
  local tmp="$DEPLOY_ROOT/.previous.tmp.$$"
  printf '%s\n' "$sha" >"$tmp"
  mv -T "$tmp" "$DEPLOY_ROOT/previous"
}

health_check() {
  local url="${DEPLOY_HEALTH_URL:-$DEPLOY_HEALTH_URL_DEFAULT}"
  local timeout="${DEPLOY_HEALTH_TIMEOUT:-60}"
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY-RUN: would poll $url for up to ${timeout}s"
    return 0
  fi
  local waited=0
  while :; do
    if curl -fsS -o /dev/null --max-time 3 "$url" 2>/dev/null; then
      log "health OK ($url)"
      return 0
    fi
    if [ "$waited" -ge "$timeout" ]; then
      warn "health check failed after ${timeout}s ($url)"
      return 1
    fi
    sleep 2
    waited=$((waited + 2))
  done
}

# The ONLY deletion primitive. Direct child of $RELEASES, sha-named or .tmp-<sha>-<pid>-named.
safe_remove_release() {
  local path="$1" base dir
  base="$(basename -- "$path")"
  dir="$(dirname -- "$path")"
  [ "$dir" = "$RELEASES" ] || die "refusing to remove $path (not directly under $RELEASES)"
  if ! [[ "$base" =~ ^[0-9a-f]{40}$ ]] && ! [[ "$base" =~ ^\.tmp-[0-9a-f]{40}-[0-9]+$ ]]; then
    die "refusing to remove $path (unexpected name)"
  fi
  [ ! -L "$path" ] || die "refusing to remove symlink $path"
  [ -d "$path" ] || return 0
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY-RUN: would remove $path"
    return 0
  fi
  chmod -R u+w -- "$path"
  rm -rf -- "$path"
}

restart_service() {
  if [ "$NO_RESTART" = "1" ]; then
    log "restart skipped (--no-restart)"
    return 0
  fi
  run sudo -A systemctl restart mustangmation
}
