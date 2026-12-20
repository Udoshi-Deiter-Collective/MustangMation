#!/usr/bin/env bash
# One-time cutover: production moves from the dev checkout to release directories.
#
#   scripts/deploy-cutover.sh [--ref <ref>]            dry-run (default): prints the plan, read-only checks, NO sudo
#   scripts/deploy-cutover.sh --apply [--ref <ref>]    performs it (needs sudo -A; restarts the service)
#
# Re-runnable: every apply step checks whether it is already done. data/production, .apikeys and .env in the dev
# checkout are never modified or deleted. Secret values are never printed (key names only).
# Overrides (mostly for tests): DEPLOY_ROOT, DATA_DEST (/var/lib/mustangmation), UNIT_PATH, DEV_CHECKOUT,
# SECRETS_DIR (where .apikeys/.env are read; default DEV_CHECKOUT), DATA_SRC (default DEV_CHECKOUT/data/production).
set -euo pipefail
IFS=$'\n\t'
umask 022

SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -P "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=scripts/deploy-lib.sh
. "$SCRIPT_DIR/deploy-lib.sh"

APPLY=0
REF="origin/main"
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --ref) shift; [ $# -gt 0 ] || die "--ref needs a value"; REF="$1" ;;
    -h | --help) sed -n '2,10p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done
case "$REF" in -*) die "ref must not start with -" ;; esac
[ "$APPLY" = "1" ] && DRY_RUN=0 || DRY_RUN=1
export DRY_RUN
validate_root

DATA_DEST="${DATA_DEST:-/var/lib/mustangmation}"
UNIT_PATH="${UNIT_PATH:-/etc/systemd/system/mustangmation.service}"
APP_ENV="/etc/mustangmation/app.env"
NEW_UNIT="$REPO_DIR/deploy/systemd/mustangmation.service"
[ -f "$NEW_UNIT" ] || die "missing $NEW_UNIT"

# Never print values: this file contains no `set -x` and only key NAMES are ever logged.
DENY_APIKEYS=" ZERNIO_API_KEY STUDIO_ADMIN_USERNAME STUDIO_ADMIN_PASSWORD DATABASE_URL DATABASE_MIGRATION_URL STUDIO_SETTINGS_KEY DATA_DIR PORT NODE_ENV STUDIO_BIND_HOST "
ALLOW_DOTENV=" STUDIO_ORIGIN STUDIO_SECURE_COOKIES STUDIO_DEV_GATE_PASSWORD STUDIO_DEV_PROXY_AUTH MCP_API_TOKEN "

# --- dev checkout discovery ---------------------------------------------------------------------------------------
installed_wd=""
if [ -r "$UNIT_PATH" ]; then
  installed_wd="$(grep -E '^WorkingDirectory=' "$UNIT_PATH" | head -n 1 | cut -d= -f2- || true)"
fi
if [ -z "${DEV_CHECKOUT:-}" ]; then
  case "$installed_wd" in
    "$DEPLOY_ROOT"/*) DEV_CHECKOUT="$REPO_DIR" ;;
    /*) DEV_CHECKOUT="$installed_wd" ;;
    *) DEV_CHECKOUT="$REPO_DIR" ;;
  esac
fi
SECRETS_DIR="${SECRETS_DIR:-$DEV_CHECKOUT}"
DATA_SRC="${DATA_SRC:-$DEV_CHECKOUT/data/production}"

# --- strict env-file parser (never `source`) ---------------------------------------------------------------------
declare -A VAL_API=() VAL_ENV=()
KEYS_API=()
KEYS_ENV=()
parse_env() { # parse_env <file> <api|env>
  local f="$1" kind="$2" line k v bad=0
  local re='^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$'
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in '' | \#* | [[:space:]]*\#*) continue ;; esac
    [[ "$line" =~ [^[:space:]] ]] || continue
    if [[ "$line" =~ $re ]]; then
      k="${BASH_REMATCH[2]}"
      v="${BASH_REMATCH[3]}"
      if [ "$kind" = "api" ]; then
        [ -n "${VAL_API[$k]+x}" ] || KEYS_API+=("$k")
        VAL_API[$k]="$v"
      else
        [ -n "${VAL_ENV[$k]+x}" ] || KEYS_ENV+=("$k")
        VAL_ENV[$k]="$v"
      fi
    else
      bad=$((bad + 1))
    fi
  done <"$f"
  [ "$bad" -eq 0 ] || warn "$f: $bad line(s) not in KEY=value form were ignored"
}

SEL_KEYS=()
declare -A SEL_VAL=() SEL_SRC=()
select_keys() {
  local k
  for k in "${KEYS_API[@]:-}"; do
    [ -n "$k" ] || continue
    case "$DENY_APIKEYS" in *" $k "*) continue ;; esac
    SEL_KEYS+=("$k")
    SEL_VAL[$k]="${VAL_API[$k]}"
    SEL_SRC[$k]=".apikeys"
  done
  for k in "${KEYS_ENV[@]:-}"; do
    [ -n "$k" ] || continue
    case "$ALLOW_DOTENV" in *" $k "*) ;; *) continue ;; esac
    if [ -n "${SEL_VAL[$k]+x}" ]; then
      SEL_SRC[$k]=".apikeys (also in .env; .apikeys wins, matching today's load order)"
      continue
    fi
    SEL_KEYS+=("$k")
    SEL_VAL[$k]="${VAL_ENV[$k]}"
    SEL_SRC[$k]=".env"
    # dotenv strips quotes/inline comments, systemd does not: flag values whose meaning could differ.
    if [[ "${VAL_ENV[$k]}" =~ ^[^\"\'].*([[:space:]]\#|[[:space:]]) ]]; then
      warn "$k (.env) value contains whitespace or an inline comment; systemd and dotenv parse that differently - review"
    fi
  done
}

tree_stats() { # <dir> -> "<files> <bytes>"
  find "$1" -type f -printf '%s\n' 2>/dev/null | awk '{n++; s+=$1} END{print n+0, s+0}'
}

# --- preflight (read-only, no sudo) -------------------------------------------------------------------------------
PRE_SHA=""
preflight() {
  log "== read-only checks =="
  PRE_SHA="$(git -C "$REPO_DIR" rev-parse --verify --quiet "${REF}^{commit}" || true)"
  is_sha "$PRE_SHA" || die "cannot resolve ref '$REF' (run git fetch, or pass --ref)"
  if release_complete "$PRE_SHA"; then
    log "release for $REF ($PRE_SHA): already built at $RELEASES/$PRE_SHA"
  else
    log "release for $REF ($PRE_SHA): not built yet (step 2 will build it)"
  fi
  [ -x /usr/bin/node ] && log "/usr/bin/node present" || warn "/usr/bin/node missing (the unit's ExecStart needs it)"

  if [ -r "$UNIT_PATH" ]; then
    log "installed unit $UNIT_PATH:"
    grep -E '^(WorkingDirectory=|EnvironmentFile=|Environment=DATA_DIR=)' "$UNIT_PATH" | sed 's/^/[deploy]     /' >&2 || true
    if grep -qx 'Environment=DATA_DIR=/var/lib/mustangmation' "$UNIT_PATH" && cmp -s "$UNIT_PATH" "$NEW_UNIT"; then
      log "installed unit already equals the committed unit"
    fi
  else
    warn "installed unit $UNIT_PATH not readable"
  fi
  if [ -d "$DEV_CHECKOUT/.git" ] || [ -f "$DEV_CHECKOUT/.git" ]; then
    log "dev checkout: $DEV_CHECKOUT (branch $(git -C "$DEV_CHECKOUT" branch --show-current 2>/dev/null || echo '?'), HEAD $(git -C "$DEV_CHECKOUT" rev-parse --short HEAD 2>/dev/null || echo '?'))"
  else
    log "dev checkout: $DEV_CHECKOUT"
  fi

  [ -f "$SECRETS_DIR/.apikeys" ] || die "$SECRETS_DIR/.apikeys not found"
  parse_env "$SECRETS_DIR/.apikeys" api
  if [ -f "$SECRETS_DIR/.env" ]; then
    parse_env "$SECRETS_DIR/.env" env
  else
    warn "$SECRETS_DIR/.env not found; only .apikeys keys will be carried over"
  fi
  select_keys
  log "app.env would contain ${#SEL_KEYS[@]} key(s) (names only):"
  local k
  for k in "${SEL_KEYS[@]:-}"; do [ -n "$k" ] && printf '[deploy]     %s  <- %s\n' "$k" "${SEL_SRC[$k]}" >&2; done
  for k in "${KEYS_API[@]:-}"; do
    [ -n "$k" ] || continue
    case "$DENY_APIKEYS" in *" $k "*) printf '[deploy]     EXCLUDED %s (.apikeys): not carried over (denylist; ZERNIO_API_KEY would flip the default transport)\n' "$k" >&2 ;; esac
  done
  for k in "${KEYS_ENV[@]:-}"; do
    [ -n "$k" ] || continue
    case "$ALLOW_DOTENV" in
      *" $k "*) ;;
      *) case "$k" in
        ZERNIO_API_KEY) printf '[deploy]     EXCLUDED ZERNIO_API_KEY (.env): no Zernio accounts connected yet; adding it flips the default transport\n' >&2 ;;
        STUDIO_TRUST_PROXY) printf '[deploy]     EXCLUDED STUDIO_TRUST_PROXY (.env): already set by drop-in 30-settings-key.conf\n' >&2 ;;
        *) warn ".env key $k is not on the allow-list and will NOT be carried over" ;;
        esac ;;
    esac
  done

  if [ -d "$DATA_SRC" ]; then
    IFS=" " read -r n b < <(tree_stats "$DATA_SRC")
    log "data source $DATA_SRC: $n files, $b bytes"
    if [ -e "$DATA_SRC/admin-settings.key" ]; then
      warn "$DATA_SRC/admin-settings.key EXISTS: the server refuses to start with it in DATA_DIR; resolve (rotate/retire it per HANDOFF.md) before --apply"
    fi
  else
    warn "data source $DATA_SRC not found"
    n=0
    b=0
  fi
  local need_mb=$(((b / 1048576) + 400)) fs mb
  for fs in "$(dirname "$DEPLOY_ROOT")" "$(dirname "$DATA_DEST")"; do
    mb="$(df -Pm "$fs" 2>/dev/null | awk 'NR==2{print $4}')"
    log "free space on $fs: ${mb:-?} MB (need about ${need_mb} MB)"
    if [ -n "$mb" ] && [ "$mb" -lt "$need_mb" ]; then warn "low free space on $fs"; fi
  done
  log "/etc/mustangmation and the unit drop-in directory are root-only: contents verified at --apply (database.env, settings.env, 20-database.conf, 30-settings-key.conf must exist)"
}

print_plan() {
  cat >&2 <<EOF
[deploy] == cutover plan (ref $REF) ==
[deploy]  1. create $DEPLOY_ROOT/releases (owner smudoshi) and $DATA_DEST (mode 700)               [sudo]
[deploy]  2. build release <sha> from git archive via scripts/deploy.sh --build-only (no switch)
[deploy]  3. write /etc/mustangmation/app.env (0600 root) from .apikeys + allow-listed .env keys   [sudo]
[deploy]  4. stop service; rsync data/production -> $DATA_DEST; verify count, bytes, checksum   [sudo: stop]
[deploy]  5. back up + replace the unit with deploy/systemd/mustangmation.service; daemon-reload   [sudo]
[deploy]  6. point current at the release, restart, health-check; on failure restore old unit      [sudo]
EOF
}

# --- apply steps ----------------------------------------------------------------------------------------------------
BACKUP_UNIT=""
step1() {
  log "step 1: directories"
  if [ -d "$RELEASES" ] && [ -d "$DATA_DEST" ]; then log "skip: already done"; return 0; fi
  sudo -A install -d -m 0755 -o smudoshi -g smudoshi "$DEPLOY_ROOT" "$RELEASES"
  sudo -A install -d -m 0700 -o smudoshi -g smudoshi "$DATA_DEST"
}

step2() {
  log "step 2: build release $PRE_SHA"
  if release_complete "$PRE_SHA"; then log "skip: already done"; return 0; fi
  DEPLOY_ROOT="$DEPLOY_ROOT" "$SCRIPT_DIR/deploy.sh" "$REF" --build-only
}

step3() {
  log "step 3: $APP_ENV"
  if sudo -A test -e "$APP_ENV"; then
    log "skip: already exists (not overwritten); key names present:"
    sudo -A cut -d= -f1 "$APP_ENV" | grep -E '^[A-Za-z_][A-Za-z0-9_]*$' | sed 's/^/[deploy]     /' >&2 || true
    return 0
  fi
  sudo -A install -d -m 0700 -o root -g root /etc/mustangmation
  sudo -A install -m 0600 -o root -g root /dev/null "$APP_ENV.new"
  local k content=""
  for k in "${SEL_KEYS[@]}"; do content+="$k=${SEL_VAL[$k]}"$'\n'; done
  printf '%s' "$content" | sudo -A tee "$APP_ENV.new" >/dev/null
  content=""
  sudo -A mv -f -T "$APP_ENV.new" "$APP_ENV"
  log "wrote $APP_ENV; key names:"
  sudo -A cut -d= -f1 "$APP_ENV" | sed 's/^/[deploy]     /' >&2
}

unit_installed_is_new() {
  # root-owned 0644 unit is world-readable; fall back to sudo if it is not
  cmp -s "$UNIT_PATH" "$NEW_UNIT"
}

step4() {
  log "step 4: data move $DATA_SRC -> $DATA_DEST"
  if grep -qx "Environment=DATA_DIR=$DATA_DEST" "$UNIT_PATH" 2>/dev/null; then log "skip: unit already uses $DATA_DEST"; return 0; fi
  [ -d "$DATA_SRC" ] || die "data source $DATA_SRC missing"
  [ ! -e "$DATA_SRC/admin-settings.key" ] || die "$DATA_SRC/admin-settings.key exists; the server would refuse to start. Resolve first (HANDOFF.md)"
  local extra
  # Byte-order collation on both sides: sort and comm (uutils vs GNU) disagree under a UTF-8 locale.
  extra="$(LC_ALL=C comm -13 <(cd "$DATA_SRC" && find . -type f | LC_ALL=C sort) <(cd "$DATA_DEST" && find . -type f | LC_ALL=C sort) || true)"
  [ -z "$extra" ] || die "$DATA_DEST already holds files that are not in $DATA_SRC (data written after an earlier cutover?); refusing to merge"
  sudo -A systemctl stop mustangmation
  rsync -a -- "$DATA_SRC/" "$DATA_DEST/"
  local sn sb dn db diff
  IFS=" " read -r sn sb < <(tree_stats "$DATA_SRC")
  IFS=" " read -r dn db < <(tree_stats "$DATA_DEST")
  diff="$(rsync -a -n --checksum --itemize-changes -- "$DATA_SRC/" "$DATA_DEST/" || true)"
  if [ "$sn" != "$dn" ] || [ "$sb" != "$db" ] || [ -n "$diff" ]; then
    warn "verification failed (src $sn files/$sb bytes, dest $dn files/$db bytes, diff lines: $(printf '%s' "$diff" | grep -c . || true)); restarting old service"
    sudo -A systemctl start mustangmation || true
    die "data copy did not verify; old unit and data are untouched"
  fi
  log "data verified: $dn files, $db bytes, checksum diff empty (original left in place)"
}

step5() {
  log "step 5: unit"
  if unit_installed_is_new; then log "skip: installed unit already equals the committed unit"; return 0; fi
  BACKUP_UNIT="/etc/mustangmation/mustangmation.service.bak-$(date -u +%Y%m%dT%H%M%SZ)"
  sudo -A cp -a "$UNIT_PATH" "$BACKUP_UNIT"
  sudo -A install -m 0644 -o root -g root "$NEW_UNIT" "$UNIT_PATH"
  sudo -A systemctl daemon-reload
  log "unit installed; previous unit saved as $BACKUP_UNIT"
}

restore_old() {
  if [ -n "$BACKUP_UNIT" ]; then
    warn "restoring previous unit from $BACKUP_UNIT"
    sudo -A cp -a "$BACKUP_UNIT" "$UNIT_PATH" || true
    sudo -A systemctl daemon-reload || true
    sudo -A systemctl restart mustangmation || true
  else
    warn "no unit backup was made in this run; inspect with: systemctl status mustangmation"
  fi
}

step6() {
  log "step 6: activate"
  if [ -f "$DEPLOY_ROOT/.cutover-complete" ] && [ "$(current_sha)" = "$PRE_SHA" ]; then
    log "skip: cutover already complete"
    return 0
  fi
  switch_current "$PRE_SHA"
  sudo -A systemctl restart mustangmation
  if ! health_check; then
    restore_old
    die "new layout failed its health check; old unit restored (dev checkout + old data). Investigate before retrying."
  fi
  printf '%s\n%s\n' "$PRE_SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$DEPLOY_ROOT/.cutover-complete"
  log "cutover complete: current=$PRE_SHA"
  cat >&2 <<EOF
[deploy] Next: spot-check the site in a browser (login, a render download). Left in place for manual retirement later:
[deploy]   $DATA_SRC, $SECRETS_DIR/.apikeys and .env. Revert = restore the unit backup in /etc/mustangmation, daemon-reload, restart.
EOF
}

print_plan
preflight
if [ "$APPLY" = "0" ]; then
  log "DRY-RUN complete: nothing created, no sudo used. Re-run with --apply after reviewing the above."
  exit 0
fi
log "== APPLYING =="
step1
step2
step3
step4
step5
step6
