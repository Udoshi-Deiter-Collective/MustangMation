#!/usr/bin/env bash
# Host-side launcher of the isolated "second machine": a throwaway privileged ubuntu:24.04 container with its own
# Docker daemon (Docker-in-Docker). The host Docker socket, host network and host ports are not mounted into it,
# but --privileged is root-equivalent on the host: treat this as a convenience boundary, not a security one.
# Usage: scripts/fresh-clone/run.sh [--source bundle|github] [--ref <ref>]
set -euo pipefail

SOURCE=bundle
REF=""
while [ $# -gt 0 ]; do
  case "$1" in
    --source) SOURCE="${2:?--source needs bundle or github}"; shift 2 ;;
    --ref) REF="${2:?--ref needs a value}"; shift 2 ;;
    *) echo "usage: $0 [--source bundle|github] [--ref <ref>]" >&2; exit 2 ;;
  esac
done
case "$SOURCE" in bundle | github) ;; *) echo "--source must be bundle or github" >&2; exit 2 ;; esac

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
cd "$REPO"

OUT="$(mktemp -d /tmp/mm-freshclone-XXXXXX)"
NAME="mm-freshclone-$(date +%s)"
if docker ps -a --format '{{.Names}}' | grep -qx "$NAME"; then
  echo "container $NAME already exists" >&2
  exit 1
fi

ENV_FILE=""
if [ "$SOURCE" = bundle ]; then
  # The run tests committed code only; uncommitted tracked changes would silently not be exercised.
  dirty="$(git status --porcelain --untracked-files=no)"
  if [ -n "$dirty" ]; then
    echo "modified tracked files; commit them first (the run tests committed code):" >&2
    printf '%s\n' "$dirty" >&2
    exit 1
  fi
  git bundle create "$OUT/repo.bundle" HEAD
  FRESH_REF="${REF:-HEAD}"
  echo "bundle of $(git rev-parse --short HEAD)" > "$OUT/source.txt"
else
  # The token is bind-mounted as a 0600 read-only file, not passed as an environment variable: --env-file and -e both
  # land in the container Config.Env and show up in `docker inspect`.
  umask 077
  ENV_FILE="$(mktemp /tmp/mm-freshclone-env-XXXXXX)"
  printf '%s' "$(gh auth token)" > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  umask 022
  FRESH_REF="${REF:-main}"
fi
export FRESH_SOURCE="$SOURCE" FRESH_REF

cleanup() { [ -z "$ENV_FILE" ] || rm -f "$ENV_FILE"; docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "run log: $OUT/run.log"
status=0
ENV_ARGS=()
[ -z "$ENV_FILE" ] || ENV_ARGS=(-v "$ENV_FILE:/run/gh-token:ro")
docker run --rm --privileged --name "$NAME" --hostname second-machine \
  --mount type=volume,dst=/var/lib/docker \
  "${ENV_ARGS[@]}" \
  -e FRESH_SOURCE -e FRESH_REF -e HOST_UID="$(id -u)" \
  -v "$HERE/inner.sh:/inner.sh:ro" -v "$OUT:/out" \
  ubuntu:24.04 bash /inner.sh || status=$?
echo "exit status: $status (artifacts in $OUT)"
exit "$status"
