#!/usr/bin/env bash
# Proves a custom host bind mount works for UID 1000 and UID 1001 and that a wrongly owned mount fails at startup
# with the clear message. Recreates the compose stack and its volumes, so it runs only inside an isolated Docker
# daemon (the fresh-clone container). Run from a checkout that already has .env with POSTGRES_PASSWORD and
# STUDIO_SETTINGS_KEY.
set -euo pipefail

# The env var alone is spoofable; also require positive evidence of the throwaway container that run.sh creates
# (a Docker container whose hostname run.sh sets to "second-machine").
if [ "${MM_ISOLATED_DOCKER:-}" != "1" ] || [ ! -f /.dockerenv ] || [ "$(hostname)" != "second-machine" ]; then
  echo "bind-mount-check runs only inside the isolated fresh-clone container (/.dockerenv present, hostname second-machine); it recreates the compose stack and its volumes" >&2
  exit 2
fi

OUT="${BIND_CHECK_OUT:-/tmp}/bind-mount-check.log"
: > "$OUT"
BASE=http://localhost:3000

set_env() { # key value: replace or append in .env
  local key="$1" value="$2"
  touch .env
  if grep -q "^${key}=" .env; then sed -i "s|^${key}=.*|${key}=${value}|" .env; else echo "${key}=${value}" >> .env; fi
}

wait_health() {
  for _ in $(seq 1 60); do
    curl -fsS "$BASE/api/health" >/dev/null 2>&1 && return 0
    sleep 2
  done
  echo "studio did not become healthy" >&2
  docker compose logs studio | tail -30 >&2
  return 1
}

for UID_N in 1000 1001; do
  docker compose down -v --remove-orphans
  dir="/srv/mm-data-$UID_N"
  rm -rf "$dir"
  install -d -o "$UID_N" -g "$UID_N" -m 0750 "$dir"
  set_env MUSTANGMATION_DATA_MOUNT "$dir"
  set_env MUSTANGMATION_UID "$UID_N"
  set_env MUSTANGMATION_GID "$UID_N"
  set_env WORKSPACE_BACKUP_INTERVAL_SECONDS 10

  email="bind${UID_N}@example.test"
  invite=$(docker compose run --rm studio sh -c "node --import tsx scripts/db-migrate.ts && node --import tsx scripts/user-admin.ts create --admin ${email} --name 'Bind ${UID_N}' --origin ${BASE}")
  TOKEN=$(printf '%s\n' "$invite" | grep -Eo "${BASE}/[a-z-]+/[A-Za-z0-9_-]+" | head -1 | awk -F/ '{print $NF}')
  [ -n "$TOKEN" ] || { echo "no setup link in user-admin output" >&2; exit 1; }
  docker compose up -d
  wait_health

  PW=$(openssl rand -hex 16)
  curl -fsS -X POST "$BASE/api/auth/links/accept" -H 'Content-Type: application/json' -H "Origin: $BASE" \
    -H 'X-Studio-Request: 1' --data "{\"token\":\"$TOKEN\",\"password\":\"$PW\"}" >/dev/null

  E2E_BASE_URL="$BASE" E2E_ADMIN_EMAIL="$email" E2E_ADMIN_PASSWORD="$PW" npx playwright test e2e/acceptance.spec.ts
  sleep 15 # a scheduled backup (interval 10 s) needs a changed workspace to have run

  wrong=$(find "$dir" \( ! -uid "$UID_N" -o ! -gid "$UID_N" \) -print | head -5)
  [ -z "$wrong" ] || { echo "wrongly owned files under $dir: $wrong" >&2; exit 1; }
  ls "$dir"/renders/*/*.mp4 >/dev/null
  ls "$dir"/backups/workspace-*.json >/dev/null
  echo "PASS uid=$UID_N" | tee -a "$OUT"
done

docker compose down -v --remove-orphans
bad=/srv/mm-data-bad
rm -rf "$bad"
install -d -o 0 -g 0 -m 0755 "$bad"
set_env MUSTANGMATION_DATA_MOUNT "$bad"
set_env MUSTANGMATION_UID 1001
set_env MUSTANGMATION_GID 1001
docker compose up -d || true

exited=0
for _ in $(seq 1 30); do
  if docker compose ps -a --format json | grep -q '"State":"exited"'; then exited=1; break; fi
  if docker compose logs studio 2>/dev/null | grep -q "refused to start"; then exited=1; break; fi
  sleep 2
done
[ "$exited" = 1 ] || { echo "studio did not exit on a wrongly owned mount" >&2; exit 1; }
logs=$(docker compose logs studio 2>&1)
printf '%s\n' "$logs" | grep -q "refused to start: DATA_DIR /app/data is not writable by this process (uid 1001" \
  || { echo "expected refusal message missing" >&2; exit 1; }
if printf '%s\n' "$logs" | grep -Eq '^\s+at '; then echo "refusal printed a stack trace" >&2; exit 1; fi
echo "PASS negative" | tee -a "$OUT"
docker compose down -v
