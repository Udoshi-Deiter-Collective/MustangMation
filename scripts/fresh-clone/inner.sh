#!/usr/bin/env bash
# Second-machine script (runs as root inside the throwaway container). Every step carries either
# "# DOC: <file>:<line> "<quoted text>"" (it follows that documented sentence) or "# HARNESS: <why>"
# (test-harness-only). Output goes to /out/run.log; secrets are held in variables and never echoed.
set -euo pipefail
exec > >(tee -a /out/run.log) 2>&1

RESULT=FAIL
finish() {
  chown -R "${HOST_UID:-0}:${HOST_UID:-0}" /out 2>/dev/null || true
  echo "FRESH CLONE RESULT: $RESULT"
}
trap finish EXIT

BASE=http://localhost:3000
STEP_START=$(date +%s)
step() { echo; echo "=== STEP $* ($(( $(date +%s) - STEP_START )) s elapsed) ==="; }

step 1 engine
# HARNESS: a bare Ubuntu 24.04 machine needs a Docker engine and Compose plugin before README step "docker compose" can run.
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates git curl openssl xz-utils docker.io docker-compose-v2 >/dev/null
# HARNESS: start the container's own Docker daemon (no host socket is mounted).
env -u GH_TOKEN dockerd >/var/log/dockerd.log 2>&1 &
for _ in $(seq 1 60); do docker info >/dev/null 2>&1 && break; sleep 1; done
docker info >/dev/null
docker --version
docker compose version

step 2 clone
mkdir -p /work
if [ "$FRESH_SOURCE" = bundle ]; then
  # HARNESS: clone from a git bundle of the committed branch HEAD (same objects as a GitHub clone, no push needed).
  git clone /out/repo.bundle /work/MustangMation
else
  GH_TOKEN="$(cat /run/gh-token)"; export GH_TOKEN
  # HARNESS: the repository is private; the token goes through an inline credential helper and is unset afterwards.
  git -c credential.helper='!f() { printf "username=x-access-token\npassword=%s\n" "$GH_TOKEN"; }; f' \
    clone --branch "$FRESH_REF" https://github.com/Udoshi-Deiter-Collective/MustangMation.git /work/MustangMation
  unset GH_TOKEN
fi
cd /work/MustangMation
git log --oneline -1

step 3 install
# DOC: README.md:20 "set `POSTGRES_PASSWORD` in `.env` (URL-safe characters; copy `.env.example` first)"
cp .env.example .env
POSTGRES_PASSWORD_VALUE="$(openssl rand -hex 24)"
# DOC: README.md:20 "also set `STUDIO_SETTINGS_KEY` (`openssl rand -hex 32`)"
SETTINGS_KEY_VALUE="$(openssl rand -hex 32)"
sed -i -E "s|^#? ?POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${POSTGRES_PASSWORD_VALUE}|; s|^#? ?STUDIO_SETTINGS_KEY=.*|STUDIO_SETTINGS_KEY=${SETTINGS_KEY_VALUE}|" .env
grep -q '^POSTGRES_PASSWORD=.' .env && grep -q '^STUDIO_SETTINGS_KEY=.' .env

# DOC: docker-compose.yml:49 "docker compose run --rm studio sh -c "node --import tsx scripts/db-migrate.ts && node --import tsx scripts/user-admin.ts create --admin you@example.com --name 'Your Name' --origin http://localhost:3000""
ADMIN_EMAIL=fresh-admin@example.test
INVITE_OUT="$(docker compose run --rm studio sh -c "node --import tsx scripts/db-migrate.ts && node --import tsx scripts/user-admin.ts create --admin ${ADMIN_EMAIL} --name 'Fresh Admin' --origin ${BASE}" 2>&1)" \
  || { echo "first-admin command failed"; printf '%s\n' "$INVITE_OUT" | sed -E 's|(http://localhost:3000/[a-z-]+/)[A-Za-z0-9_-]+|\1<token>|g' | tail -20; exit 1; }
printf '%s\n' "$INVITE_OUT" | grep -q "One-time setup link" && echo "setup link printed (token withheld from the log)"
TOKEN="$(printf '%s\n' "$INVITE_OUT" | grep -Eo "${BASE}/[a-z-]+/[A-Za-z0-9_-]+" | head -1 | awk -F/ '{print $NF}')"
unset INVITE_OUT
[ -n "$TOKEN" ]

# DOC: README.md:20 "then `docker compose up --build -d`"
docker compose up --build -d

step 4 health
# HARNESS: wait for the studio to answer before using it.
healthy=0
for _ in $(seq 1 90); do
  if curl -fsS "$BASE/api/health" >/dev/null 2>&1; then healthy=1; break; fi
  sleep 2
done
if [ "$healthy" != 1 ]; then docker compose ps; docker compose logs --tail 40 studio; exit 1; fi
echo "health ok"
# HARNESS: accept the one-time invite through the API (the browser flow does the same request).
ADMIN_PASSWORD="$(openssl rand -hex 16)"
curl -fsS -X POST "$BASE/api/auth/links/accept" -H 'Content-Type: application/json' -H "Origin: $BASE" \
  -H 'X-Studio-Request: 1' --data "{\"token\":\"$TOKEN\",\"password\":\"$ADMIN_PASSWORD\"}" >/dev/null
unset TOKEN
# HARNESS: record the stack state.
docker compose ps | tee /out/compose-ps.txt

step 5 acceptance
# HARNESS: Node 22 only for the Playwright test runner; the studio itself runs from the Docker image.
cd /tmp
curl -fsSLO https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt
NODE_TARBALL="$(grep -Eo 'node-v22\.[0-9.]+-linux-x64\.tar\.xz' SHASUMS256.txt | head -1)"
curl -fsSLO "https://nodejs.org/dist/latest-v22.x/$NODE_TARBALL"
grep " $NODE_TARBALL\$" SHASUMS256.txt | sha256sum -c -
mkdir -p /opt/node && tar -xJf "$NODE_TARBALL" -C /opt/node --strip-components=1
export PATH=/opt/node/bin:$PATH
node --version
cd /work/MustangMation
# HARNESS: test-runner dependencies and browser.
npm ci --no-audit --no-fund >/dev/null
npx playwright install --with-deps chromium >/dev/null
# HARNESS: run the acceptance spec against the compose stack (external-target mode).
set +e
E2E_BASE_URL=http://localhost:3000 E2E_ADMIN_EMAIL="$ADMIN_EMAIL" E2E_ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  npx playwright test e2e/acceptance.spec.ts --reporter=list 2>&1 | tee /out/acceptance.log
ACCEPT_STATUS=${PIPESTATUS[0]}
set -e
ACCEPT_OK=0
[ "$ACCEPT_STATUS" = 0 ] && grep -qE "[0-9]+ passed" /out/acceptance.log && ACCEPT_OK=1
unset ADMIN_PASSWORD
if [ "$ACCEPT_OK" != 1 ]; then
  # HARNESS: failure evidence for the run record (studio logs hold no secrets; Playwright context shows the UI error).
  docker compose logs --no-color studio 2>&1 | tail -120 > /out/studio-logs.txt || true
  docker compose exec -T studio sh -c 'ffmpeg -version | head -1; f=$(ls /app/data/renders/*/*.mp4 | head -1); echo "$f"; ffmpeg -nostats -hide_banner -i "$f" -vn -af ebur128=peak=true:framelog=-8 -f null - 2>&1 | tail -25' > /out/ffmpeg-diag.txt 2>&1 || true
  cp -r test-results /out/test-results 2>/dev/null || true
  grep -h -A12 -i "export-notice" test-results/*/error-context.md 2>/dev/null | head -40 || true
fi
[ "$ACCEPT_OK" = 1 ] || { echo "acceptance spec failed"; exit 1; }

step 6 bind-mount
# DOC: README.md:20 "To keep data in a host folder, set `MUSTANGMATION_DATA_MOUNT=./data` and, if the folder is not owned by UID 1000, `MUSTANGMATION_UID`/`MUSTANGMATION_GID` to its owner"
docker compose down
# HARNESS: the check recreates the stack for UID 1000, UID 1001 and a wrongly owned mount.
BIND_CHECK_OUT=/out MM_ISOLATED_DOCKER=1 bash scripts/bind-mount-check.sh

RESULT=PASS
