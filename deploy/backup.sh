#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-${SCRIPT_DIR}/compose.yaml}"
ENV_FILE="${ENV_FILE:-${SCRIPT_DIR}/.env}"
BACKUP_DIR="${BACKUP_DIR:-${HOME}/backups/actor-challenge}"
RETENTION_DAYS="${RETENTION_DAYS:-7}"

if [ ! -r "${COMPOSE_FILE}" ]; then
  echo "Error: compose file is not readable: ${COMPOSE_FILE}" >&2
  exit 1
fi

if [ ! -r "${ENV_FILE}" ]; then
  echo "Error: env file is not readable: ${ENV_FILE}" >&2
  exit 1
fi

if [[ ! "${RETENTION_DAYS}" =~ ^[0-9]+$ ]]; then
  echo "Error: RETENTION_DAYS must be a non-negative integer: ${RETENTION_DAYS}" >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker command not found." >&2
  exit 1
fi

if ! command -v gzip >/dev/null 2>&1; then
  echo "Error: gzip command not found." >&2
  exit 1
fi

if docker info >/dev/null 2>&1; then
  DOCKER_CMD=(docker)
elif command -v sudo >/dev/null 2>&1 && sudo -n docker info >/dev/null 2>&1; then
  DOCKER_CMD=(sudo -n docker)
else
  echo "Error: cannot access Docker via direct 'docker' or passwordless 'sudo -n docker'." >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

tmp_file="$(mktemp "${BACKUP_DIR}/.db-backup.XXXXXX.tmp")"
cleanup() {
  if [ -n "${tmp_file:-}" ] && [ -e "${tmp_file}" ]; then
    rm -f "${tmp_file}"
  fi
}
trap cleanup EXIT

# shellcheck disable=SC2016
"${DOCKER_CMD[@]}" compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" exec -T db \
  sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges' \
  | gzip -9 > "${tmp_file}"

gzip -t "${tmp_file}"

uncompressed_bytes="$(gzip -dc "${tmp_file}" | wc -c | tr -d '[:space:]')"
if [ "${uncompressed_bytes}" -eq 0 ]; then
  echo "Error: backup dump is empty." >&2
  exit 1
fi

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
final_file="${BACKUP_DIR}/db-${timestamp}.sql.gz"
chmod 600 "${tmp_file}"
mv "${tmp_file}" "${final_file}"

find "${BACKUP_DIR}" -maxdepth 1 -type f -name 'db-*.sql.gz' -mmin +"$((RETENTION_DAYS * 1440))" -delete

printf '%s\n' "${final_file}"
