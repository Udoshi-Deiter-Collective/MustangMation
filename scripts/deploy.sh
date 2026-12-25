#!/usr/bin/env bash
# Production deploy from immutable release directories.
#
#   scripts/deploy.sh [<ref>] [--migrate] [--allow-non-main] [--no-fetch] [--no-restart] [--dry-run] [--build-only]
#   scripts/deploy.sh --rollback [--no-restart] [--dry-run]
#
# Env: DEPLOY_ROOT (/srv/mustangmation), DEPLOY_KEEP (5), DEPLOY_HEALTH_URL (http://127.0.0.1:3100/api/health),
#      DEPLOY_HEALTH_TIMEOUT (60 s).
# Releases are built from `git archive <sha>` (never the working tree, so no .env/.apikeys/dist/data), chmod a-w,
# and activated by an atomic `current` symlink switch. Run from the dev checkout as the service user.
set -euo pipefail
IFS=$'\n\t'
umask 022

SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -P "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=scripts/deploy-lib.sh
. "$SCRIPT_DIR/deploy-lib.sh"

REF=""
MIGRATE=0
ALLOW_NON_MAIN=0
NO_FETCH=0
BUILD_ONLY=0
ROLLBACK=0
DEPLOY_KEEP="${DEPLOY_KEEP:-5}"

while [ $# -gt 0 ]; do
  case "$1" in
    --migrate) MIGRATE=1 ;;
    --allow-non-main) ALLOW_NON_MAIN=1 ;;
    --no-fetch) NO_FETCH=1 ;;
    --no-restart) NO_RESTART=1 ;;
    --dry-run) DRY_RUN=1 ;;
    --build-only) BUILD_ONLY=1 ;;
    --rollback) ROLLBACK=1 ;;
    -h | --help) sed -n '2,11p' "${BASH_SOURCE[0]}"; exit 0 ;;
    -*) die "unknown or unsafe argument: $1" ;;
    *) [ -z "$REF" ] || die "only one ref allowed"; REF="$1" ;;
  esac
  shift
done
export DRY_RUN NO_RESTART
[[ "$DEPLOY_KEEP" =~ ^[0-9]+$ ]] || die "DEPLOY_KEEP must be a number"
validate_root

git -C "$REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 \
  || die "$REPO_DIR is not a git work tree; run deploy.sh from the dev checkout, not from a release"

TMP_BUILD=""
cleanup() {
  if [ -n "$TMP_BUILD" ] && [ -d "$TMP_BUILD" ]; then
    DRY_RUN=0 safe_remove_release "$TMP_BUILD" || true
  fi
}
trap cleanup EXIT

if [ "$DRY_RUN" = "1" ]; then
  log "DRY-RUN: nothing will be changed (root=$DEPLOY_ROOT)"
else
  [ -d "$DEPLOY_ROOT" ] || die "$DEPLOY_ROOT does not exist; run scripts/deploy-cutover.sh first"
  mkdir -p "$RELEASES"
  exec 9>"$DEPLOY_ROOT/.deploy.lock"
  flock -n 9 || die "another deploy is running (lock $DEPLOY_ROOT/.deploy.lock)"
fi

# Remove stale build dirs (we hold the lock), keep newest DEPLOY_KEEP complete releases + current + previous.
prune() {
  [ -d "$RELEASES" ] || return 0
  local d cur prv keep_list line sha n=0
  cur="$(current_sha)"
  prv="$(previous_sha)"
  for d in "$RELEASES"/.tmp-*; do
    [ -e "$d" ] || continue
    safe_remove_release "$d"
  done
  keep_list=""
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    sha="${line#* }"
    n=$((n + 1))
    if [ "$n" -le "$DEPLOY_KEEP" ] || [ "$sha" = "$cur" ] || [ "$sha" = "$prv" ]; then
      keep_list+="$sha "
    else
      log "pruning old release $sha"
      safe_remove_release "$RELEASES/$sha"
    fi
  done < <(
    for d in "$RELEASES"/*; do
      [ -d "$d" ] || continue
      sha="$(basename "$d")"
      is_sha "$sha" || continue
      release_complete "$sha" || continue
      printf '%s %s\n' "$(stat -c %Y "$d/.mm-release-complete")" "$sha"
    done | sort -k1,1nr -k2,2
  )
  log "releases kept: ${keep_list:-none}"
}

# After a switch: restart + health. Returns non-zero on unhealthy.
activate_and_check() {
  restart_service
  if [ "$NO_RESTART" = "1" ] && [ -z "${DEPLOY_HEALTH_URL:-}" ]; then
    log "health check skipped (--no-restart and no DEPLOY_HEALTH_URL)"
    return 0
  fi
  health_check
}

if [ "$ROLLBACK" = "1" ]; then
  prv="$(previous_sha)"
  [ -n "$prv" ] || die "no previous release recorded in $DEPLOY_ROOT/previous"
  release_complete "$prv" || die "previous release $prv is missing or incomplete"
  cur="$(current_sha)"
  log "rollback: ${cur:-none} -> $prv"
  switch_current "$prv"
  [ -z "$cur" ] || write_previous "$cur"
  activate_and_check || die "rolled-back release is unhealthy; manual intervention needed (no further switching)"
  prune
  log "rollback complete: current=$prv"
  exit 0
fi

# 1. Resolve ref
REF="${REF:-origin/main}"
case "$REF" in -*) die "ref must not start with -" ;; esac
if [ "$NO_FETCH" = "0" ] && [ "$DRY_RUN" = "0" ]; then
  log "fetching origin"
  git -C "$REPO_DIR" fetch --quiet origin
fi
SHA="$(git -C "$REPO_DIR" rev-parse --verify --quiet "${REF}^{commit}" || true)"
is_sha "$SHA" || die "cannot resolve ref '$REF' to a commit"
if [ "$ALLOW_NON_MAIN" = "0" ]; then
  MAIN_SHA="$(git -C "$REPO_DIR" rev-parse --verify --quiet 'origin/main^{commit}' || true)"
  is_sha "$MAIN_SHA" || die "origin/main not found (needed for the ancestor check; use --allow-non-main to bypass)"
  git -C "$REPO_DIR" merge-base --is-ancestor "$SHA" "$MAIN_SHA" \
    || die "$SHA is not an ancestor of origin/main (use --allow-non-main to override)"
fi
log "ref $REF -> $SHA"

# 2. Build (or reuse)
if release_complete "$SHA"; then
  log "reusing release $SHA"
else
  TMP_BUILD="$RELEASES/.tmp-$SHA-$$"
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY-RUN: would build $RELEASES/$SHA:"
    log "DRY-RUN:   git archive $SHA | tar -x -C $TMP_BUILD"
    log "DRY-RUN:   (cd tmp) env -u NODE_ENV npm ci --include=dev --no-audit --no-fund"
    log "DRY-RUN:   (cd tmp) npx --no-install vite build"
    log "DRY-RUN:   (cd tmp) npx --no-install tsx scripts/build-video.ts"
    log "DRY-RUN:   write .mm-release-complete, chmod -R a-w, mv -T into $RELEASES/$SHA"
    TMP_BUILD=""
  else
    log "building release $SHA"
    mkdir -p "$TMP_BUILD"
    git -C "$REPO_DIR" archive --format=tar "$SHA" | tar -x -C "$TMP_BUILD"
    (
      cd "$TMP_BUILD"
      env -u NODE_ENV npm ci --include=dev --no-audit --no-fund
      npx --no-install vite build
      # A ref from before the video bundle has no build script and must still build. The bundle is required here, not
      # in release_complete, so that older releases stay valid rollback targets.
      if [ -f scripts/build-video.ts ]; then
        npx --no-install tsx scripts/build-video.ts
        [ -f build/video-bundle/index.html ] || die "video bundle missing from the built release"
      fi
    )
    printf '%s\n%s\n' "$SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$TMP_BUILD/.mm-release-complete"
    chmod -R a-w "$TMP_BUILD"
    mv -T "$TMP_BUILD" "$RELEASES/$SHA"
    TMP_BUILD=""
    log "release $SHA built"
  fi
fi
if [ "$BUILD_ONLY" = "1" ]; then
  log "--build-only: release ready, not switching"
  exit 0
fi

PREV="$(current_sha)"

# 3. Migrations (forward-only; run BEFORE the switch)
new_migrations=""
if [ -n "$PREV" ] && [ -d "$RELEASES/$PREV/server/db/migrations" ] && [ -d "$RELEASES/$SHA/server/db/migrations" ]; then
  new_migrations="$(LC_ALL=C comm -13 <(ls -1 "$RELEASES/$PREV/server/db/migrations" | LC_ALL=C sort) <(ls -1 "$RELEASES/$SHA/server/db/migrations" | LC_ALL=C sort) || true)"
fi
if [ "$MIGRATE" = "1" ]; then
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY-RUN: would read owner password via sudo -A (value not shown) and run npm run db:migrate in $RELEASES/$SHA"
  else
    set +x
    log "running migrations from $SHA"
    pw="$(sudo -A cat /root/mm_owner.pw)"
    [ -n "$pw" ] || die "owner password file was empty"
    (
      cd "$RELEASES/$SHA"
      env "DATABASE_MIGRATION_URL=postgres://mustangmation_owner:${pw}@localhost:5432/mustangmation" npm run db:migrate
    ) || { unset pw; die "migration failed; current release unchanged"; }
    unset pw
  fi
elif [ -n "$new_migrations" ]; then
  warn "release $SHA has migrations not in the current release; re-run with --migrate if the DB needs them:"
  printf '%s\n' "$new_migrations" | sed 's/^/[deploy]   /' >&2
fi

# 4. Switch
if [ "$PREV" = "$SHA" ]; then
  log "already current ($SHA); nothing to switch"
  prune
  exit 0
fi
OLD_PREVIOUS="$(previous_sha)"
switch_current "$SHA"
if [ -n "$PREV" ]; then write_previous "$PREV"; fi

# 5. Restart + health, auto-rollback on failure
if ! activate_and_check; then
  if [ -n "$PREV" ]; then
    warn "new release unhealthy; switching back to $PREV"
    switch_current "$PREV"
    if [ -n "$OLD_PREVIOUS" ]; then write_previous "$OLD_PREVIOUS"; fi
    restart_service
    health_check || warn "previous release also failed its health check"
    die "deploy of $SHA failed health check; rolled back to $PREV"
  fi
  die "deploy of $SHA failed health check and there is no previous release"
fi

# 6. Prune
prune
if [ "$DRY_RUN" = "1" ]; then log "dry-run complete (nothing changed)"; else log "deploy complete: current=$SHA"; fi
