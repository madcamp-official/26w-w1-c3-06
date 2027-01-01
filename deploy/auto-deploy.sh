#!/usr/bin/env bash
# Parse the entire script before execution so self-updating via git merge stays safe.
{
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
FORCE_RETRY=0
APPLY_ENV=0

usage() {
  echo "Usage: $0 [--retry | --apply-env]" >&2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --retry)
      FORCE_RETRY=1
      shift
      ;;
    --apply-env)
      APPLY_ENV=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown option: $1" >&2
      usage
      exit 2
      ;;
  esac
done

if [ "${FORCE_RETRY}" -eq 1 ] && [ "${APPLY_ENV}" -eq 1 ]; then
  echo "Error: --retry and --apply-env cannot be used together." >&2
  usage
  exit 2
fi

log_info() {
  printf '%s [auto-deploy] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

log_err() {
  printf '%s [auto-deploy] ERROR: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

canonical_dir() {
  (cd "$1" 2>/dev/null && pwd -P)
}

canonical_file() {
  local dir base
  dir="$(canonical_dir "$(dirname "$1")")" || return 1
  base="$(basename "$1")"
  printf '%s/%s\n' "${dir}" "${base}"
}

hash_stdin() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 | awk '{print $1}'
  else
    log_err "neither sha256sum nor shasum is available."
    return 1
  fi
}

read_env_var() {
  local file="$1"
  local key="$2"
  local value=""
  local line raw

  [ -r "${file}" ] || return 0

  while IFS= read -r line || [ -n "${line}" ]; do
    line="${line%$'\r'}"
    case "${line}" in
      ''|'#'*) continue ;;
    esac
    if [[ "${line}" == "${key}="* ]]; then
      raw="${line#"${key}="}"
      if [[ "${raw}" == \"*\" ]] && [ "${#raw}" -ge 2 ]; then
        raw="${raw#\"}"
        raw="${raw%\"}"
      elif [[ "${raw}" == \'*\' ]] && [ "${#raw}" -ge 2 ]; then
        raw="${raw#\'}"
        raw="${raw%\'}"
      fi
      value="${raw}"
    fi
  done < "${file}"

  printf '%s\n' "${value}"
}

update_env_tags_atomic() {
  local env_file="$1"
  local web_tag="$2"
  local api_tag="$3"
  local env_dir tmp_file line
  local found_web=0 found_api=0

  env_dir="$(dirname "${env_file}")"
  tmp_file="$(mktemp "${env_dir}/.env-update.XXXXXX.tmp")"

  {
    while IFS= read -r line || [ -n "${line}" ]; do
      line="${line%$'\r'}"
      if [[ "${line}" == "WEB_IMAGE_TAG="* ]]; then
        found_web=1
        if [ -n "${web_tag}" ]; then
          printf 'WEB_IMAGE_TAG=%s\n' "${web_tag}"
        fi
      elif [[ "${line}" == "API_IMAGE_TAG="* ]]; then
        found_api=1
        if [ -n "${api_tag}" ]; then
          printf 'API_IMAGE_TAG=%s\n' "${api_tag}"
        fi
      else
        printf '%s\n' "${line}"
      fi
    done < "${env_file}"

    if [ "${found_web}" -eq 0 ] && [ -n "${web_tag}" ]; then
      printf 'WEB_IMAGE_TAG=%s\n' "${web_tag}"
    fi
    if [ "${found_api}" -eq 0 ] && [ -n "${api_tag}" ]; then
      printf 'API_IMAGE_TAG=%s\n' "${api_tag}"
    fi
  } > "${tmp_file}"

  chmod 600 "${tmp_file}"
  mv "${tmp_file}" "${env_file}"
}

copy_file_atomic() {
  local src="$1"
  local dst="$2"
  local mode="$3"
  local dst_dir tmp_file

  dst_dir="$(dirname "${dst}")"
  tmp_file="$(mktemp "${dst_dir}/.copy.XXXXXX.tmp")"
  cp "${src}" "${tmp_file}"
  chmod "${mode}" "${tmp_file}"
  mv "${tmp_file}" "${dst}"
}

write_kv_atomic() {
  local target="$1"
  shift
  local target_dir tmp_file pair

  target_dir="$(dirname "${target}")"
  tmp_file="$(mktemp "${target_dir}/.state.XXXXXX.tmp")"
  {
    for pair in "$@"; do
      printf '%s\n' "${pair}"
    done
  } > "${tmp_file}"
  chmod 600 "${tmp_file}"
  mv "${tmp_file}" "${target}"
}

json_string_or_null() {
  local val="$1"
  if [ -z "${val}" ]; then
    printf 'null'
  else
    printf '"%s"' "${val}"
  fi
}

write_public_status() {
  local status="$1"
  local deployed_commit="$2"
  local attempted_commit="$3"
  local last_deployed_at="$4"
  local updated_at tmp_file status_file

  case "${status}" in
    building|deploying|deployed|failed|degraded) ;;
    *)
      log_err "invalid status value: ${status}"
      return 1
      ;;
  esac

  updated_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  mkdir -p "${DEPLOY_STATUS_DIR}"
  chmod 755 "${DEPLOY_STATUS_DIR}" 2>/dev/null || true

  status_file="${DEPLOY_STATUS_DIR}/deploy-status.json"
  tmp_file="$(mktemp "${DEPLOY_STATUS_DIR}/.deploy-status.XXXXXX.tmp")"
  {
    printf '{\n'
    printf '  "status": %s,\n' "$(json_string_or_null "${status}")"
    printf '  "deployedCommit": %s,\n' "$(json_string_or_null "${deployed_commit}")"
    printf '  "lastAttemptedCommit": %s,\n' "$(json_string_or_null "${attempted_commit}")"
    printf '  "updatedAt": %s,\n' "$(json_string_or_null "${updated_at}")"
    printf '  "lastDeployedAt": %s\n' "$(json_string_or_null "${last_deployed_at}")"
    printf '}\n'
  } > "${tmp_file}"
  chmod 644 "${tmp_file}"
  mv "${tmp_file}" "${status_file}"
}

# Validate required commands at the boundary.
for cmd in git curl docker; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    log_err "required command not found: ${cmd}"
    exit 1
  fi
done

if docker info >/dev/null 2>&1; then
  DOCKER_CMD=(docker)
elif command -v sudo >/dev/null 2>&1 && sudo -n docker info >/dev/null 2>&1; then
  DOCKER_CMD=(sudo -n docker)
else
  log_err "cannot access Docker via direct 'docker' or passwordless 'sudo -n docker'."
  exit 1
fi

# Resolve and validate repository, compose, and environment paths.
RAW_REPO_DIR="${REPO_DIR:-$(cd "${SCRIPT_DIR}/.." && pwd -P)}"
if [ ! -d "${RAW_REPO_DIR}" ]; then
  log_err "REPO_DIR does not exist: ${RAW_REPO_DIR}"
  exit 1
fi
REPO_DIR="$(canonical_dir "${RAW_REPO_DIR}")"

GIT_TOPLEVEL="$(git -C "${REPO_DIR}" rev-parse --show-toplevel 2>/dev/null || true)"
if [ -z "${GIT_TOPLEVEL}" ]; then
  log_err "REPO_DIR is not a git repository: ${REPO_DIR}"
  exit 1
fi
GIT_TOPLEVEL="$(canonical_dir "${GIT_TOPLEVEL}")"
if [ "${GIT_TOPLEVEL}" != "${REPO_DIR}" ]; then
  log_err "REPO_DIR must be the git repository root: ${REPO_DIR}"
  exit 1
fi

RAW_COMPOSE_FILE="${COMPOSE_FILE:-${REPO_DIR}/deploy/compose.yaml}"
if [ ! -r "${RAW_COMPOSE_FILE}" ] || [ ! -f "${RAW_COMPOSE_FILE}" ]; then
  log_err "COMPOSE_FILE is not readable: ${RAW_COMPOSE_FILE}"
  exit 1
fi
COMPOSE_FILE="$(canonical_file "${RAW_COMPOSE_FILE}")"
COMPOSE_DIR="$(dirname "${COMPOSE_FILE}")"
case "${COMPOSE_FILE}" in
  "${REPO_DIR}/"*)
    COMPOSE_REL_PATH="${COMPOSE_FILE#"${REPO_DIR}/"}"
    ;;
  *)
    log_err "COMPOSE_FILE must reside inside REPO_DIR."
    exit 1
    ;;
esac

RAW_ENV_FILE="${ENV_FILE:-${REPO_DIR}/deploy/.env}"
if [ ! -r "${RAW_ENV_FILE}" ] || [ ! -f "${RAW_ENV_FILE}" ]; then
  log_err "ENV_FILE is not readable: ${RAW_ENV_FILE}"
  exit 1
fi
ENV_FILE="$(canonical_file "${RAW_ENV_FILE}")"

PROJECT_NAME="$(read_env_var "${ENV_FILE}" "COMPOSE_PROJECT_NAME")"
PROJECT_NAME="${PROJECT_NAME:-actor-challenge}"
if [[ ! "${PROJECT_NAME}" =~ ^[a-z0-9][a-z0-9_-]*$ ]]; then
  log_err "invalid COMPOSE_PROJECT_NAME: ${PROJECT_NAME}"
  exit 1
fi

if [ -n "${EXPECTED_PROJECT_NAME:-}" ] && [ "${PROJECT_NAME}" != "${EXPECTED_PROJECT_NAME}" ]; then
  log_err "COMPOSE_PROJECT_NAME (${PROJECT_NAME}) does not match EXPECTED_PROJECT_NAME (${EXPECTED_PROJECT_NAME})."
  exit 1
fi

WEB_PORT="$(read_env_var "${ENV_FILE}" "WEB_PORT")"
WEB_PORT="${WEB_PORT:-8080}"
if [ "${APPLY_ENV}" -eq 0 ]; then
  if [[ ! "${WEB_PORT}" =~ ^[0-9]+$ ]] || [ "${WEB_PORT}" -lt 1 ] || [ "${WEB_PORT}" -gt 65535 ]; then
    log_err "invalid WEB_PORT: ${WEB_PORT}"
    exit 1
  fi
fi

DEPLOY_REMOTE="${DEPLOY_REMOTE:-origin}"
DEPLOY_BRANCH="${DEPLOY_BRANCH:-main}"
MAX_ATTEMPTS="${MAX_ATTEMPTS:-3}"
RETRY_BACKOFF_SECONDS="${RETRY_BACKOFF_SECONDS:-300,900}"
HEALTH_CHECK_RETRIES="${HEALTH_CHECK_RETRIES:-10}"
HEALTH_CHECK_INTERVAL_SECONDS="${HEALTH_CHECK_INTERVAL_SECONDS:-2}"
HEALTH_CHECK_TIMEOUT_SECONDS="${HEALTH_CHECK_TIMEOUT_SECONDS:-5}"
BUILD_CACHE_MAX_SPACE="${BUILD_CACHE_MAX_SPACE:-2GB}"
BACKUP_DIR="${BACKUP_DIR:-${HOME}/backups/${PROJECT_NAME}}"
BACKUP_SCRIPT="${BACKUP_SCRIPT:-${REPO_DIR}/deploy/backup.sh}"

if [[ ! "${MAX_ATTEMPTS}" =~ ^[0-9]+$ ]] || [ "${MAX_ATTEMPTS}" -lt 1 ]; then
  log_err "MAX_ATTEMPTS must be a positive integer."
  exit 1
fi
if [[ ! "${HEALTH_CHECK_RETRIES}" =~ ^[0-9]+$ ]] || [ "${HEALTH_CHECK_RETRIES}" -lt 1 ]; then
  log_err "HEALTH_CHECK_RETRIES must be a positive integer."
  exit 1
fi
if [[ ! "${HEALTH_CHECK_INTERVAL_SECONDS}" =~ ^[0-9]+$ ]]; then
  log_err "HEALTH_CHECK_INTERVAL_SECONDS must be a non-negative integer."
  exit 1
fi
if [[ ! "${HEALTH_CHECK_TIMEOUT_SECONDS}" =~ ^[0-9]+$ ]] || [ "${HEALTH_CHECK_TIMEOUT_SECONDS}" -lt 1 ]; then
  log_err "HEALTH_CHECK_TIMEOUT_SECONDS must be a positive integer."
  exit 1
fi

if [ -z "${DEPLOY_STATUS_DIR:-}" ]; then
  env_status_dir="$(read_env_var "${ENV_FILE}" "DEPLOY_STATUS_DIR")"
  if [ -n "${env_status_dir}" ]; then
    case "${env_status_dir}" in
      /*) DEPLOY_STATUS_DIR="${env_status_dir}" ;;
      *) DEPLOY_STATUS_DIR="${COMPOSE_DIR}/${env_status_dir}" ;;
    esac
  else
    DEPLOY_STATUS_DIR="${COMPOSE_DIR}/status"
  fi
fi

STATE_DIR="${STATE_DIR:-${HOME}/.local/state/actor-challenge-deploy/${PROJECT_NAME}}"
mkdir -p "${STATE_DIR}"
chmod 700 "${STATE_DIR}"
STATE_DIR="$(canonical_dir "${STATE_DIR}")"

LOCK_FILE="${STATE_DIR}/auto-deploy.lock"
LOCK_DIR=""
WORKTREE_DIR="${STATE_DIR}/worktree"
BUILD_ENV_FILE=""
BINDING_FILE="${STATE_DIR}/binding.env"
STATE_FILE="${STATE_DIR}/state.env"
TX_FILE="${STATE_DIR}/tx.env"
ROLLBACK_ENV_FILE="${STATE_DIR}/rollback.env"
LAST_GOOD_ENV_FILE="${STATE_DIR}/last-good.env"

cleanup_worktree() {
  if [ -e "${WORKTREE_DIR}" ]; then
    git -C "${REPO_DIR}" worktree remove --force "${WORKTREE_DIR}" >/dev/null 2>&1 || rm -rf "${WORKTREE_DIR}"
  fi
  git -C "${REPO_DIR}" worktree prune >/dev/null 2>&1 || true
}

# shellcheck disable=SC2329
cleanup_on_exit() {
  if [ -n "${BUILD_ENV_FILE}" ] && [ -e "${BUILD_ENV_FILE}" ]; then
    rm -f "${BUILD_ENV_FILE}"
  fi
  cleanup_worktree
  if [ -n "${LOCK_DIR}" ] && [ -d "${LOCK_DIR}" ]; then
    rm -rf "${LOCK_DIR}"
  fi
}

lock_busy_exit() {
  if [ "${APPLY_ENV}" -eq 1 ]; then
    log_err "another auto-deploy run is in progress; wait for it to finish and re-run --apply-env."
    exit 1
  fi
  exit 0
}

acquire_lock() {
  if command -v flock >/dev/null 2>&1; then
    exec 9>"${LOCK_FILE}"
    if ! flock -n 9; then
      lock_busy_exit
    fi
  else
    local fallback_dir="${LOCK_FILE}.d"
    local existing_pid=""
    if mkdir "${fallback_dir}" 2>/dev/null; then
      printf '%s\n' "$$" > "${fallback_dir}/pid"
      LOCK_DIR="${fallback_dir}"
    else
      if [ -r "${fallback_dir}/pid" ]; then
        existing_pid="$(cat "${fallback_dir}/pid" 2>/dev/null || true)"
      fi
      if [ -n "${existing_pid}" ] && kill -0 "${existing_pid}" 2>/dev/null; then
        lock_busy_exit
      fi
      rm -rf "${fallback_dir}"
      if mkdir "${fallback_dir}" 2>/dev/null; then
        printf '%s\n' "$$" > "${fallback_dir}/pid"
        LOCK_DIR="${fallback_dir}"
      else
        lock_busy_exit
      fi
    fi
  fi
}

acquire_lock
trap cleanup_on_exit EXIT

# Prevent misconfigured paths or project names from touching another deployment.
verify_project_isolation() {
  if [ -f "${BINDING_FILE}" ]; then
    local bound_project bound_repo bound_env
    bound_project="$(read_env_var "${BINDING_FILE}" "BOUND_PROJECT_NAME")"
    bound_repo="$(read_env_var "${BINDING_FILE}" "BOUND_REPO_DIR")"
    bound_env="$(read_env_var "${BINDING_FILE}" "BOUND_ENV_FILE")"

    if [ "${bound_project}" != "${PROJECT_NAME}" ] || [ "${bound_repo}" != "${REPO_DIR}" ] || [ "${bound_env}" != "${ENV_FILE}" ]; then
      log_err "STATE_DIR is bound to another deployment (project/repo/env mismatch); refusing to continue."
      exit 1
    fi
  fi

  local wd wd_real
  while IFS= read -r wd; do
    [ -n "${wd}" ] || continue
    if [ -d "${wd}" ]; then
      wd_real="$(canonical_dir "${wd}")"
    else
      wd_real="${wd}"
    fi
    if [ "${wd_real}" != "${COMPOSE_DIR}" ]; then
      log_err "Docker project '${PROJECT_NAME}' already has containers owned by a different checkout; refusing to touch it."
      exit 1
    fi
  done < <("${DOCKER_CMD[@]}" ps -a --filter "label=com.docker.compose.project=${PROJECT_NAME}" --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null || true)

  if [ ! -f "${BINDING_FILE}" ]; then
    write_kv_atomic "${BINDING_FILE}" \
      "BOUND_PROJECT_NAME=${PROJECT_NAME}" \
      "BOUND_REPO_DIR=${REPO_DIR}" \
      "BOUND_ENV_FILE=${ENV_FILE}"
  fi
}

verify_project_isolation

# Clean up any leftover worktree or temporary build env files from prior interrupted runs.
cleanup_worktree
rm -f "${STATE_DIR}"/.build-env.*.tmp "${STATE_DIR}"/.state.*.tmp "${STATE_DIR}"/.copy.*.tmp

# State variables loaded from STATE_FILE.
DEPLOYED_COMMIT=""
DEPLOYED_WEB_TAG=""
DEPLOYED_API_TAG=""
DEPLOYED_COMPOSE_HASH=""
PREV_DEPLOYED_COMMIT=""
PREV_WEB_TAG=""
PREV_API_TAG=""
PREV_WEB_IMAGE_ID=""
PREV_API_IMAGE_ID=""
LAST_DEPLOYED_AT=""
FAILED_COMMIT=""
FAIL_COUNT="0"
LAST_ATTEMPT_EPOCH="0"

load_state() {
  if [ ! -f "${STATE_FILE}" ]; then
    return 0
  fi
  DEPLOYED_COMMIT="$(read_env_var "${STATE_FILE}" "DEPLOYED_COMMIT")"
  DEPLOYED_WEB_TAG="$(read_env_var "${STATE_FILE}" "DEPLOYED_WEB_TAG")"
  DEPLOYED_API_TAG="$(read_env_var "${STATE_FILE}" "DEPLOYED_API_TAG")"
  DEPLOYED_COMPOSE_HASH="$(read_env_var "${STATE_FILE}" "DEPLOYED_COMPOSE_HASH")"
  PREV_DEPLOYED_COMMIT="$(read_env_var "${STATE_FILE}" "PREV_DEPLOYED_COMMIT")"
  PREV_WEB_TAG="$(read_env_var "${STATE_FILE}" "PREV_WEB_TAG")"
  PREV_API_TAG="$(read_env_var "${STATE_FILE}" "PREV_API_TAG")"
  PREV_WEB_IMAGE_ID="$(read_env_var "${STATE_FILE}" "PREV_WEB_IMAGE_ID")"
  PREV_API_IMAGE_ID="$(read_env_var "${STATE_FILE}" "PREV_API_IMAGE_ID")"
  LAST_DEPLOYED_AT="$(read_env_var "${STATE_FILE}" "LAST_DEPLOYED_AT")"
  FAILED_COMMIT="$(read_env_var "${STATE_FILE}" "FAILED_COMMIT")"
  FAIL_COUNT="$(read_env_var "${STATE_FILE}" "FAIL_COUNT")"
  FAIL_COUNT="${FAIL_COUNT:-0}"
  LAST_ATTEMPT_EPOCH="$(read_env_var "${STATE_FILE}" "LAST_ATTEMPT_EPOCH")"
  LAST_ATTEMPT_EPOCH="${LAST_ATTEMPT_EPOCH:-0}"
}

save_state() {
  write_kv_atomic "${STATE_FILE}" \
    "DEPLOYED_COMMIT=${DEPLOYED_COMMIT}" \
    "DEPLOYED_WEB_TAG=${DEPLOYED_WEB_TAG}" \
    "DEPLOYED_API_TAG=${DEPLOYED_API_TAG}" \
    "DEPLOYED_COMPOSE_HASH=${DEPLOYED_COMPOSE_HASH}" \
    "PREV_DEPLOYED_COMMIT=${PREV_DEPLOYED_COMMIT}" \
    "PREV_WEB_TAG=${PREV_WEB_TAG}" \
    "PREV_API_TAG=${PREV_API_TAG}" \
    "PREV_WEB_IMAGE_ID=${PREV_WEB_IMAGE_ID}" \
    "PREV_API_IMAGE_ID=${PREV_API_IMAGE_ID}" \
    "LAST_DEPLOYED_AT=${LAST_DEPLOYED_AT}" \
    "FAILED_COMMIT=${FAILED_COMMIT}" \
    "FAIL_COUNT=${FAIL_COUNT}" \
    "LAST_ATTEMPT_EPOCH=${LAST_ATTEMPT_EPOCH}"
}

record_commit_failure() {
  local commit="$1"
  local now_epoch
  now_epoch="$(date +%s)"
  if [ "${FAILED_COMMIT}" = "${commit}" ]; then
    FAIL_COUNT="$((FAIL_COUNT + 1))"
  else
    FAILED_COMMIT="${commit}"
    FAIL_COUNT="1"
  fi
  LAST_ATTEMPT_EPOCH="${now_epoch}"
  save_state
}

backoff_seconds_for_failures() {
  local failures="$1"
  local raw="${RETRY_BACKOFF_SECONDS//,/ }"
  local entry idx=0 last_val="0"
  for entry in ${raw}; do
    if [[ ! "${entry}" =~ ^[0-9]+$ ]]; then
      continue
    fi
    idx="$((idx + 1))"
    last_val="${entry}"
    if [ "${idx}" -eq "${failures}" ]; then
      printf '%s\n' "${entry}"
      return 0
    fi
  done
  printf '%s\n' "${last_val}"
}

compute_api_tag() {
  local commit="$1"
  local tree_listing
  tree_listing="$(git -C "${REPO_DIR}" ls-tree -r --full-tree "${commit}" -- backend)"
  if [ -z "${tree_listing}" ]; then
    log_err "backend/ tree is empty at commit ${commit}."
    return 1
  fi
  printf '%s\n' "${tree_listing}" | hash_stdin | cut -c1-16
}

compute_web_tag() {
  local commit="$1"
  local tree_listing
  tree_listing="$(git -C "${REPO_DIR}" ls-tree -r --full-tree "${commit}" -- \
    frontend \
    deploy/web.Dockerfile \
    deploy/web.Dockerfile.dockerignore \
    deploy/Caddyfile)"
  if [ -z "${tree_listing}" ]; then
    log_err "web build inputs are empty at commit ${commit}."
    return 1
  fi
  printf '%s\n' "${tree_listing}" | hash_stdin | cut -c1-16
}

compute_compose_hash() {
  local commit="$1"
  local tree_listing
  tree_listing="$(git -C "${REPO_DIR}" ls-tree -r --full-tree "${commit}" -- "${COMPOSE_REL_PATH}")"
  if [ -z "${tree_listing}" ]; then
    printf ''
    return 0
  fi
  printf '%s\n' "${tree_listing}" | hash_stdin | cut -c1-16
}

get_service_image_id() {
  local service="$1"
  local fallback_tag="$2"
  local cid="" img_id=""

  cid="$("${DOCKER_CMD[@]}" compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" ps -q "${service}" 2>/dev/null | head -n 1 || true)"
  if [ -n "${cid}" ]; then
    img_id="$("${DOCKER_CMD[@]}" inspect --format '{{.Image}}' "${cid}" 2>/dev/null || true)"
  fi
  if [ -z "${img_id}" ]; then
    local ref="${PROJECT_NAME}-${service}:${fallback_tag:-latest}"
    img_id="$("${DOCKER_CMD[@]}" image inspect --format '{{.Id}}' "${ref}" 2>/dev/null || true)"
  fi
  printf '%s\n' "${img_id}"
}

check_health() {
  local attempt=1
  local base_url="http://127.0.0.1:${WEB_PORT}"
  local health_body=""

  while [ "${attempt}" -le "${HEALTH_CHECK_RETRIES}" ]; do
    if curl -fsS --max-time "${HEALTH_CHECK_TIMEOUT_SECONDS}" "${base_url}/" >/dev/null 2>&1; then
      health_body="$(curl -fsS --max-time "${HEALTH_CHECK_TIMEOUT_SECONDS}" "${base_url}/api/health" 2>/dev/null || true)"
      if [[ "${health_body}" == *'"status":"ok"'* ]] || [[ "${health_body}" == *'"status": "ok"'* ]]; then
        if [[ "${health_body}" == *'"db":"ok"'* ]] || [[ "${health_body}" == *'"db": "ok"'* ]]; then
          return 0
        fi
      fi
    fi
    if [ "${attempt}" -lt "${HEALTH_CHECK_RETRIES}" ] && [ "${HEALTH_CHECK_INTERVAL_SECONDS}" -gt 0 ]; then
      sleep "${HEALTH_CHECK_INTERVAL_SECONDS}"
    fi
    attempt="$((attempt + 1))"
  done

  return 1
}

ensure_rollback_image_tag() {
  local service="$1"
  local prev_tag="$2"
  local prev_image_id="$3"
  local ref="${PROJECT_NAME}-${service}:${prev_tag:-latest}"
  local current_ref_id=""

  current_ref_id="$("${DOCKER_CMD[@]}" image inspect --format '{{.Id}}' "${ref}" 2>/dev/null || true)"
  if [ -n "${prev_image_id}" ] && [ "${current_ref_id}" = "${prev_image_id}" ]; then
    return 0
  fi
  if [ -n "${prev_image_id}" ] && "${DOCKER_CMD[@]}" image inspect "${prev_image_id}" >/dev/null 2>&1; then
    "${DOCKER_CMD[@]}" tag "${prev_image_id}" "${ref}" >/dev/null
    return 0
  fi
  if [ -n "${current_ref_id}" ]; then
    return 0
  fi
  return 1
}

rollback_from_tx() {
  local tx_prev_commit tx_prev_web_tag tx_prev_api_tag tx_prev_web_img tx_prev_api_img

  tx_prev_commit="$(read_env_var "${TX_FILE}" "TX_PREV_COMMIT")"
  tx_prev_web_tag="$(read_env_var "${TX_FILE}" "TX_PREV_WEB_TAG")"
  tx_prev_api_tag="$(read_env_var "${TX_FILE}" "TX_PREV_API_TAG")"
  tx_prev_web_img="$(read_env_var "${TX_FILE}" "TX_PREV_WEB_IMAGE_ID")"
  tx_prev_api_img="$(read_env_var "${TX_FILE}" "TX_PREV_API_IMAGE_ID")"

  if [ -z "${tx_prev_commit}" ]; then
    log_err "rollback metadata missing TX_PREV_COMMIT."
    return 1
  fi

  log_info "rolling back checkout to ${tx_prev_commit}"
  git -C "${REPO_DIR}" reset --hard "${tx_prev_commit}" >/dev/null

  if [ -f "${ROLLBACK_ENV_FILE}" ]; then
    copy_file_atomic "${ROLLBACK_ENV_FILE}" "${ENV_FILE}" 600
  fi

  if ! ensure_rollback_image_tag "web" "${tx_prev_web_tag}" "${tx_prev_web_img}"; then
    log_err "previous web image is unavailable for rollback."
    return 1
  fi
  if ! ensure_rollback_image_tag "api" "${tx_prev_api_tag}" "${tx_prev_api_img}"; then
    log_err "previous api image is unavailable for rollback."
    return 1
  fi

  log_info "starting previous containers via docker compose up -d --no-build --wait"
  if ! "${DOCKER_CMD[@]}" compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" up -d --no-build --wait; then
    log_err "docker compose up failed during rollback."
    return 1
  fi

  if ! check_health; then
    log_err "health check failed after rollback."
    return 1
  fi

  return 0
}

preserve_failed_env_file() {
  local ts dst
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  dst="${ENV_FILE}.failed.${ts}"
  if [ -e "${dst}" ]; then
    dst="$(mktemp "${ENV_FILE}.failed.${ts}.XXXXXX")"
  fi
  copy_file_atomic "${ENV_FILE}" "${dst}" 600
  printf '%s\n' "${dst}"
}

is_valid_port() {
  local port="$1"
  [[ "${port}" =~ ^[0-9]+$ ]] && [ "${port}" -ge 1 ] && [ "${port}" -le 65535 ]
}

rollback_apply_env() {
  local src_env="$1"
  local need_compose_up="$2"
  local preserved=""

  preserved="$(preserve_failed_env_file)"
  copy_file_atomic "${src_env}" "${ENV_FILE}" 600
  WEB_PORT="$(read_env_var "${ENV_FILE}" "WEB_PORT")"
  WEB_PORT="${WEB_PORT:-8080}"

  if [ "${need_compose_up}" -eq 1 ]; then
    if ! "${DOCKER_CMD[@]}" compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" up -d --no-build --wait; then
      log_err "rollback docker compose up failed; preserved your edited env at ${preserved} (mode 600)."
      return 1
    fi
    if ! check_health; then
      log_err "rollback health check failed; preserved your edited env at ${preserved} (mode 600)."
      return 1
    fi
  fi

  log_err "restored last known-good env and preserved your edited env at ${preserved} (mode 600)."
  return 0
}

apply_env_changes() {
  local env_port=""
  local env_valid=1
  local apply_ok=1

  chmod 600 "${ENV_FILE}" 2>/dev/null || true

  env_port="$(read_env_var "${ENV_FILE}" "WEB_PORT")"
  env_port="${env_port:-8080}"
  if ! is_valid_port "${env_port}"; then
    log_err "invalid WEB_PORT in ENV_FILE: ${env_port}"
    env_valid=0
  fi

  if [ "${env_valid}" -eq 1 ]; then
    if ! "${DOCKER_CMD[@]}" compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" config -q >/dev/null; then
      log_err "docker compose config validation failed for ENV_FILE."
      env_valid=0
    fi
  fi

  if [ "${env_valid}" -eq 0 ]; then
    if [ -f "${LAST_GOOD_ENV_FILE}" ]; then
      rollback_apply_env "${LAST_GOOD_ENV_FILE}" 0 || true
    else
      log_err "no previous known-good env snapshot exists; left ENV_FILE untouched."
    fi
    exit 1
  fi

  WEB_PORT="${env_port}"

  if [ -f "${LAST_GOOD_ENV_FILE}" ]; then
    copy_file_atomic "${LAST_GOOD_ENV_FILE}" "${ROLLBACK_ENV_FILE}" 600
    write_kv_atomic "${TX_FILE}" \
      "TX_MODE=apply-env" \
      "TX_HAS_ROLLBACK_ENV=1"
  else
    write_kv_atomic "${TX_FILE}" \
      "TX_MODE=apply-env" \
      "TX_HAS_ROLLBACK_ENV=0"
  fi

  log_info "applying ENV_FILE changes with current commit and images via docker compose up -d --no-build --wait"
  if ! "${DOCKER_CMD[@]}" compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" up -d --no-build --wait; then
    log_err "docker compose up failed while applying ENV_FILE."
    apply_ok=0
  fi

  if [ "${apply_ok}" -eq 1 ]; then
    if ! check_health; then
      log_err "health check failed after applying ENV_FILE."
      apply_ok=0
    fi
  fi

  if [ "${apply_ok}" -eq 1 ]; then
    copy_file_atomic "${ENV_FILE}" "${LAST_GOOD_ENV_FILE}" 600
    rm -f "${TX_FILE}" "${ROLLBACK_ENV_FILE}"
    log_info "ENV_FILE changes applied and verified."
    exit 0
  fi

  if [ -f "${LAST_GOOD_ENV_FILE}" ]; then
    if rollback_apply_env "${LAST_GOOD_ENV_FILE}" 1; then
      rm -f "${TX_FILE}" "${ROLLBACK_ENV_FILE}"
    else
      log_err "automatic env rollback failed; keeping transaction journal for recovery."
    fi
  else
    rm -f "${TX_FILE}" "${ROLLBACK_ENV_FILE}"
    log_err "no previous known-good env snapshot exists; left ENV_FILE untouched."
  fi
  exit 1
}

recover_interrupted_tx() {
  if [ ! -f "${TX_FILE}" ]; then
    return 0
  fi

  local tx_mode
  tx_mode="$(read_env_var "${TX_FILE}" "TX_MODE")"
  if [ "${tx_mode}" = "apply-env" ]; then
    log_info "detected interrupted --apply-env transaction; recovering..."
    local rec_port
    rec_port="$(read_env_var "${ENV_FILE}" "WEB_PORT")"
    rec_port="${rec_port:-8080}"
    if is_valid_port "${rec_port}" \
      && "${DOCKER_CMD[@]}" compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" config -q >/dev/null 2>&1; then
      WEB_PORT="${rec_port}"
      if check_health; then
        copy_file_atomic "${ENV_FILE}" "${LAST_GOOD_ENV_FILE}" 600
        rm -f "${TX_FILE}" "${ROLLBACK_ENV_FILE}"
        log_info "interrupted --apply-env was already healthy; finalized last-good env."
        return 0
      fi
    fi
    if [ -f "${ROLLBACK_ENV_FILE}" ]; then
      if rollback_apply_env "${ROLLBACK_ENV_FILE}" 1; then
        rm -f "${TX_FILE}" "${ROLLBACK_ENV_FILE}"
        log_info "recovered interrupted --apply-env by restoring last known-good env."
        return 0
      else
        log_err "recovery rollback for --apply-env failed; leaving transaction journal."
        exit 1
      fi
    else
      rm -f "${TX_FILE}"
      return 0
    fi
  fi

  log_info "detected interrupted deployment transaction; recovering..."

  local tx_target_commit tx_target_web_tag tx_target_api_tag tx_target_compose_hash
  local tx_target_web_img tx_target_api_img
  local tx_prev_commit tx_prev_web_tag tx_prev_api_tag tx_prev_compose_hash
  local tx_prev_web_img tx_prev_api_img tx_prev_deployed
  local head_now env_web_tag env_api_tag live_web_img live_api_img

  tx_target_commit="$(read_env_var "${TX_FILE}" "TX_TARGET_COMMIT")"
  tx_target_web_tag="$(read_env_var "${TX_FILE}" "TX_TARGET_WEB_TAG")"
  tx_target_api_tag="$(read_env_var "${TX_FILE}" "TX_TARGET_API_TAG")"
  tx_target_compose_hash="$(read_env_var "${TX_FILE}" "TX_TARGET_COMPOSE_HASH")"
  tx_target_web_img="$(read_env_var "${TX_FILE}" "TX_TARGET_WEB_IMAGE_ID")"
  tx_target_api_img="$(read_env_var "${TX_FILE}" "TX_TARGET_API_IMAGE_ID")"
  tx_prev_commit="$(read_env_var "${TX_FILE}" "TX_PREV_COMMIT")"
  tx_prev_web_tag="$(read_env_var "${TX_FILE}" "TX_PREV_WEB_TAG")"
  tx_prev_api_tag="$(read_env_var "${TX_FILE}" "TX_PREV_API_TAG")"
  tx_prev_compose_hash="$(read_env_var "${TX_FILE}" "TX_PREV_COMPOSE_HASH")"
  tx_prev_web_img="$(read_env_var "${TX_FILE}" "TX_PREV_WEB_IMAGE_ID")"
  tx_prev_api_img="$(read_env_var "${TX_FILE}" "TX_PREV_API_IMAGE_ID")"
  tx_prev_deployed="$(read_env_var "${TX_FILE}" "TX_PREV_DEPLOYED_COMMIT")"

  head_now="$(git -C "${REPO_DIR}" rev-parse HEAD 2>/dev/null || true)"
  env_web_tag="$(read_env_var "${ENV_FILE}" "WEB_IMAGE_TAG")"
  env_api_tag="$(read_env_var "${ENV_FILE}" "API_IMAGE_TAG")"
  live_web_img="$(get_service_image_id "web" "${env_web_tag}")"
  live_api_img="$(get_service_image_id "api" "${env_api_tag}")"

  if [ -n "${tx_target_commit}" ] \
    && [ "${head_now}" = "${tx_target_commit}" ] \
    && [ "${env_web_tag}" = "${tx_target_web_tag}" ] \
    && [ "${env_api_tag}" = "${tx_target_api_tag}" ] \
    && [ -n "${tx_target_web_img}" ] && [ "${live_web_img}" = "${tx_target_web_img}" ] \
    && [ -n "${tx_target_api_img}" ] && [ "${live_api_img}" = "${tx_target_api_img}" ] \
    && check_health; then
    local now_iso
    now_iso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    DEPLOYED_COMMIT="${tx_target_commit}"
    DEPLOYED_WEB_TAG="${tx_target_web_tag}"
    DEPLOYED_API_TAG="${tx_target_api_tag}"
    DEPLOYED_COMPOSE_HASH="${tx_target_compose_hash}"
    PREV_DEPLOYED_COMMIT="${tx_prev_deployed:-${tx_prev_commit}}"
    PREV_WEB_TAG="${tx_prev_web_tag}"
    PREV_API_TAG="${tx_prev_api_tag}"
    PREV_WEB_IMAGE_ID="${tx_prev_web_img}"
    PREV_API_IMAGE_ID="${tx_prev_api_img}"
    LAST_DEPLOYED_AT="${now_iso}"
    FAILED_COMMIT=""
    FAIL_COUNT="0"
    LAST_ATTEMPT_EPOCH="0"
    save_state
    copy_file_atomic "${ENV_FILE}" "${LAST_GOOD_ENV_FILE}" 600
    rm -f "${TX_FILE}" "${ROLLBACK_ENV_FILE}"
    write_public_status "deployed" "${DEPLOYED_COMMIT}" "${DEPLOYED_COMMIT}" "${LAST_DEPLOYED_AT}"
    log_info "interrupted deployment was already live and healthy; finalized state for ${DEPLOYED_COMMIT}."
    return 0
  fi

  if rollback_from_tx; then
    DEPLOYED_COMMIT="${tx_prev_deployed:-${tx_prev_commit}}"
    DEPLOYED_WEB_TAG="${tx_prev_web_tag}"
    DEPLOYED_API_TAG="${tx_prev_api_tag}"
    DEPLOYED_COMPOSE_HASH="${tx_prev_compose_hash}"
    save_state
    rm -f "${TX_FILE}" "${ROLLBACK_ENV_FILE}"
    write_public_status "deployed" "${DEPLOYED_COMMIT}" "${DEPLOYED_COMMIT}" "${LAST_DEPLOYED_AT}"
    log_info "recovered interrupted deployment by rolling back to ${DEPLOYED_COMMIT}."
    return 0
  else
    write_public_status "degraded" "${tx_prev_deployed:-${tx_prev_commit}}" "${tx_target_commit}" "${LAST_DEPLOYED_AT}"
    log_err "recovery rollback failed; leaving transaction journal for next retry."
    exit 1
  fi
}

cleanup_project_images_and_cache() {
  local keep_refs="" keep_ids=""
  local cid img_id repo_name entry ref id

  keep_refs=" ${PROJECT_NAME}-web:${DEPLOYED_WEB_TAG} ${PROJECT_NAME}-api:${DEPLOYED_API_TAG} "
  if [ -n "${PREV_WEB_TAG}" ]; then
    keep_refs="${keep_refs}${PROJECT_NAME}-web:${PREV_WEB_TAG} "
  else
    keep_refs="${keep_refs}${PROJECT_NAME}-web:latest "
  fi
  if [ -n "${PREV_API_TAG}" ]; then
    keep_refs="${keep_refs}${PROJECT_NAME}-api:${PREV_API_TAG} "
  else
    keep_refs="${keep_refs}${PROJECT_NAME}-api:latest "
  fi

  keep_ids=" "
  [ -n "${PREV_WEB_IMAGE_ID}" ] && keep_ids="${keep_ids}${PREV_WEB_IMAGE_ID} "
  [ -n "${PREV_API_IMAGE_ID}" ] && keep_ids="${keep_ids}${PREV_API_IMAGE_ID} "

  while IFS= read -r cid; do
    [ -n "${cid}" ] || continue
    img_id="$("${DOCKER_CMD[@]}" inspect --format '{{.Image}}' "${cid}" 2>/dev/null || true)"
    [ -n "${img_id}" ] && keep_ids="${keep_ids}${img_id} "
  done < <("${DOCKER_CMD[@]}" ps -q --filter "label=com.docker.compose.project=${PROJECT_NAME}" 2>/dev/null || true)

  for repo_name in "${PROJECT_NAME}-web" "${PROJECT_NAME}-api"; do
    while IFS=' ' read -r ref id; do
      [ -n "${ref}" ] || continue
      case "${ref}" in
        *":<none>") continue ;;
      esac
      case "${keep_refs}" in
        *" ${ref} "*) continue ;;
      esac
      if [ -n "${id}" ]; then
        case "${keep_ids}" in
          *" ${id} "*) continue ;;
        esac
      fi
      "${DOCKER_CMD[@]}" rmi "${ref}" >/dev/null 2>&1 || true
    done < <("${DOCKER_CMD[@]}" images --no-trunc --format '{{.Repository}}:{{.Tag}} {{.ID}}' "${repo_name}" 2>/dev/null || true)
  done

  "${DOCKER_CMD[@]}" builder prune -f --max-used-space "${BUILD_CACHE_MAX_SPACE}" >/dev/null 2>&1 \
    || "${DOCKER_CMD[@]}" builder prune -f --keep-storage "${BUILD_CACHE_MAX_SPACE}" >/dev/null 2>&1 \
    || true
}

load_state
recover_interrupted_tx

if [ "${APPLY_ENV}" -eq 1 ]; then
  apply_env_changes
fi

# Fetch remote branch; network failures do not count toward commit retry limit.
if ! git -C "${REPO_DIR}" fetch --prune --quiet "${DEPLOY_REMOTE}" "${DEPLOY_BRANCH}"; then
  log_err "git fetch failed for ${DEPLOY_REMOTE}/${DEPLOY_BRANCH}."
  exit 1
fi

TARGET_COMMIT="$(git -C "${REPO_DIR}" rev-parse --verify "${DEPLOY_REMOTE}/${DEPLOY_BRANCH}" 2>/dev/null || true)"
if [ -z "${TARGET_COMMIT}" ]; then
  log_err "cannot resolve ${DEPLOY_REMOTE}/${DEPLOY_BRANCH}."
  exit 1
fi

if [ "${FORCE_RETRY}" -eq 1 ] && [ "${FAILED_COMMIT}" = "${TARGET_COMMIT}" ]; then
  FAILED_COMMIT=""
  FAIL_COUNT="0"
  LAST_ATTEMPT_EPOCH="0"
  save_state
fi

if [ -n "${DEPLOYED_COMMIT}" ] && [ "${TARGET_COMMIT}" = "${DEPLOYED_COMMIT}" ]; then
  # Repair stale "building" status left by a crash prior to cutover.
  if [ -r "${DEPLOY_STATUS_DIR}/deploy-status.json" ] && grep -q '"status": "building"' "${DEPLOY_STATUS_DIR}/deploy-status.json" 2>/dev/null; then
    write_public_status "deployed" "${DEPLOYED_COMMIT}" "${DEPLOYED_COMMIT}" "${LAST_DEPLOYED_AT}"
  fi
  exit 0
fi

# Apply retry backoff and attempt limit for a repeatedly failing commit.
if [ "${FORCE_RETRY}" -eq 0 ] && [ "${FAILED_COMMIT}" = "${TARGET_COMMIT}" ] && [ "${FAIL_COUNT}" -gt 0 ]; then
  if [ "${FAIL_COUNT}" -ge "${MAX_ATTEMPTS}" ]; then
    exit 0
  fi
  required_backoff="$(backoff_seconds_for_failures "${FAIL_COUNT}")"
  now_epoch="$(date +%s)"
  elapsed="$((now_epoch - LAST_ATTEMPT_EPOCH))"
  if [ "${elapsed}" -lt "${required_backoff}" ]; then
    exit 0
  fi
fi

HEAD_COMMIT="$(git -C "${REPO_DIR}" rev-parse HEAD)"
DISPLAY_DEPLOYED_COMMIT="${DEPLOYED_COMMIT:-${HEAD_COMMIT}}"

# Guard against dirty tracked files, detached/wrong branch, or non-fast-forward history.
CURRENT_BRANCH="$(git -C "${REPO_DIR}" symbolic-ref --short -q HEAD || true)"
if [ "${CURRENT_BRANCH}" != "${DEPLOY_BRANCH}" ]; then
  log_err "checkout is on '${CURRENT_BRANCH:-detached HEAD}', expected branch '${DEPLOY_BRANCH}'."
  record_commit_failure "${TARGET_COMMIT}"
  write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  exit 1
fi

DIRTY_TRACKED="$(git -C "${REPO_DIR}" status --porcelain --untracked-files=no)"
if [ -n "${DIRTY_TRACKED}" ]; then
  log_err "tracked files have uncommitted modifications; refusing to deploy."
  record_commit_failure "${TARGET_COMMIT}"
  write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  exit 1
fi

if ! git -C "${REPO_DIR}" merge-base --is-ancestor "${HEAD_COMMIT}" "${TARGET_COMMIT}"; then
  log_err "target commit ${TARGET_COMMIT} is not a fast-forward from ${HEAD_COMMIT}; refusing to deploy."
  record_commit_failure "${TARGET_COMMIT}"
  write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  exit 1
fi

# Compute content-based tags and determine whether containers will change.
TARGET_WEB_TAG="$(compute_web_tag "${TARGET_COMMIT}")"
TARGET_API_TAG="$(compute_api_tag "${TARGET_COMMIT}")"
TARGET_COMPOSE_HASH="$(compute_compose_hash "${TARGET_COMMIT}")"

LIVE_WEB_TAG="$(read_env_var "${ENV_FILE}" "WEB_IMAGE_TAG")"
LIVE_API_TAG="$(read_env_var "${ENV_FILE}" "API_IMAGE_TAG")"
LIVE_COMPOSE_HASH="$(compute_compose_hash "${HEAD_COMMIT}")"

CONTAINERS_CHANGE=0
if [ "${LIVE_WEB_TAG}" != "${TARGET_WEB_TAG}" ] \
  || [ "${LIVE_API_TAG}" != "${TARGET_API_TAG}" ] \
  || [ "${LIVE_COMPOSE_HASH}" != "${TARGET_COMPOSE_HASH}" ]; then
  CONTAINERS_CHANGE=1
fi

log_info "starting deployment for ${TARGET_COMMIT} (web=${TARGET_WEB_TAG}, api=${TARGET_API_TAG}, containers_change=${CONTAINERS_CHANGE})"
write_public_status "building" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"

# Validate and build inside an isolated temporary git worktree.
if ! git -C "${REPO_DIR}" worktree add --detach --quiet "${WORKTREE_DIR}" "${TARGET_COMMIT}" >/dev/null; then
  log_err "failed to create temporary git worktree for ${TARGET_COMMIT}."
  record_commit_failure "${TARGET_COMMIT}"
  write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  exit 1
fi

WORKTREE_COMPOSE="${WORKTREE_DIR}/${COMPOSE_REL_PATH}"
if [ ! -f "${WORKTREE_COMPOSE}" ]; then
  log_err "compose file missing in target commit: ${COMPOSE_REL_PATH}"
  record_commit_failure "${TARGET_COMMIT}"
  write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  exit 1
fi

for sh_file in "${WORKTREE_DIR}/deploy/"*.sh; do
  [ -e "${sh_file}" ] || continue
  if ! bash -n "${sh_file}"; then
    log_err "bash syntax check failed for $(basename "${sh_file}")"
    record_commit_failure "${TARGET_COMMIT}"
    write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
    exit 1
  fi
done

BUILD_ENV_FILE="$(mktemp "${STATE_DIR}/.build-env.XXXXXX.tmp")"
cp "${ENV_FILE}" "${BUILD_ENV_FILE}"
chmod 600 "${BUILD_ENV_FILE}"
update_env_tags_atomic "${BUILD_ENV_FILE}" "${TARGET_WEB_TAG}" "${TARGET_API_TAG}"

# Discard stdout of compose config so interpolated secrets never enter logs.
if ! "${DOCKER_CMD[@]}" compose --env-file "${BUILD_ENV_FILE}" -f "${WORKTREE_COMPOSE}" config -q >/dev/null; then
  log_err "docker compose config validation failed for ${TARGET_COMMIT}."
  record_commit_failure "${TARGET_COMMIT}"
  write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  exit 1
fi

if [ "${CONTAINERS_CHANGE}" -eq 1 ]; then
  TARGET_WEB_REF="${PROJECT_NAME}-web:${TARGET_WEB_TAG}"
  TARGET_API_REF="${PROJECT_NAME}-api:${TARGET_API_TAG}"

  if ! "${DOCKER_CMD[@]}" image inspect "${TARGET_WEB_REF}" >/dev/null 2>&1; then
    log_info "building web image ${TARGET_WEB_REF}"
    if ! "${DOCKER_CMD[@]}" compose --env-file "${BUILD_ENV_FILE}" -f "${WORKTREE_COMPOSE}" build web; then
      log_err "web image build failed for ${TARGET_COMMIT}."
      record_commit_failure "${TARGET_COMMIT}"
      write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
      exit 1
    fi
  fi

  if ! "${DOCKER_CMD[@]}" image inspect "${TARGET_API_REF}" >/dev/null 2>&1; then
    log_info "building api image ${TARGET_API_REF}"
    if ! "${DOCKER_CMD[@]}" compose --env-file "${BUILD_ENV_FILE}" -f "${WORKTREE_COMPOSE}" build api; then
      log_err "api image build failed for ${TARGET_COMMIT}."
      record_commit_failure "${TARGET_COMMIT}"
      write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
      exit 1
    fi
  fi

  TARGET_WEB_IMAGE_ID="$("${DOCKER_CMD[@]}" image inspect --format '{{.Id}}' "${TARGET_WEB_REF}" 2>/dev/null || true)"
  TARGET_API_IMAGE_ID="$("${DOCKER_CMD[@]}" image inspect --format '{{.Id}}' "${TARGET_API_REF}" 2>/dev/null || true)"
  if [ -z "${TARGET_WEB_IMAGE_ID}" ] || [ -z "${TARGET_API_IMAGE_ID}" ]; then
    log_err "expected tagged images were not produced after build."
    record_commit_failure "${TARGET_COMMIT}"
    write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
    exit 1
  fi
fi

rm -f "${BUILD_ENV_FILE}"
BUILD_ENV_FILE=""
cleanup_worktree

# Fast path when no container inputs or compose file changed (e.g., docs-only commit).
if [ "${CONTAINERS_CHANGE}" -eq 0 ]; then
  git -C "${REPO_DIR}" merge --ff-only "${TARGET_COMMIT}" >/dev/null
  now_iso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  DEPLOYED_COMMIT="${TARGET_COMMIT}"
  DEPLOYED_WEB_TAG="${TARGET_WEB_TAG}"
  DEPLOYED_API_TAG="${TARGET_API_TAG}"
  DEPLOYED_COMPOSE_HASH="${TARGET_COMPOSE_HASH}"
  LAST_DEPLOYED_AT="${now_iso}"
  FAILED_COMMIT=""
  FAIL_COUNT="0"
  LAST_ATTEMPT_EPOCH="0"
  save_state
  write_public_status "deployed" "${DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  log_info "updated checkout to ${TARGET_COMMIT} without container changes."
  exit 0
fi

# Back up the database right before container cutover; abort if backup fails.
if [ ! -x "${BACKUP_SCRIPT}" ]; then
  log_err "backup script is not executable: ${BACKUP_SCRIPT}"
  record_commit_failure "${TARGET_COMMIT}"
  write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  exit 1
fi

log_info "running pre-deploy database backup"
if ! ENV_FILE="${ENV_FILE}" COMPOSE_FILE="${COMPOSE_FILE}" BACKUP_DIR="${BACKUP_DIR}" "${BACKUP_SCRIPT}" >/dev/null; then
  log_err "database backup failed; aborting deployment before cutover."
  record_commit_failure "${TARGET_COMMIT}"
  write_public_status "failed" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  exit 1
fi

# Snapshot rollback metadata and persist transaction journal before mutating live state.
CUR_WEB_IMAGE_ID="$(get_service_image_id "web" "${LIVE_WEB_TAG}")"
CUR_API_IMAGE_ID="$(get_service_image_id "api" "${LIVE_API_TAG}")"

copy_file_atomic "${ENV_FILE}" "${ROLLBACK_ENV_FILE}" 600
write_kv_atomic "${TX_FILE}" \
  "TX_TARGET_COMMIT=${TARGET_COMMIT}" \
  "TX_TARGET_WEB_TAG=${TARGET_WEB_TAG}" \
  "TX_TARGET_API_TAG=${TARGET_API_TAG}" \
  "TX_TARGET_COMPOSE_HASH=${TARGET_COMPOSE_HASH}" \
  "TX_TARGET_WEB_IMAGE_ID=${TARGET_WEB_IMAGE_ID}" \
  "TX_TARGET_API_IMAGE_ID=${TARGET_API_IMAGE_ID}" \
  "TX_PREV_COMMIT=${HEAD_COMMIT}" \
  "TX_PREV_WEB_TAG=${LIVE_WEB_TAG}" \
  "TX_PREV_API_TAG=${LIVE_API_TAG}" \
  "TX_PREV_COMPOSE_HASH=${LIVE_COMPOSE_HASH}" \
  "TX_PREV_WEB_IMAGE_ID=${CUR_WEB_IMAGE_ID}" \
  "TX_PREV_API_IMAGE_ID=${CUR_API_IMAGE_ID}" \
  "TX_PREV_DEPLOYED_COMMIT=${DEPLOYED_COMMIT}"

write_public_status "deploying" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"

# Ensure status directory exists and is owned by the regular user before compose up.
mkdir -p "${DEPLOY_STATUS_DIR}"
chmod 755 "${DEPLOY_STATUS_DIR}" 2>/dev/null || true

CUTOVER_OK=1
if ! git -C "${REPO_DIR}" merge --ff-only "${TARGET_COMMIT}" >/dev/null; then
  log_err "fast-forward merge failed for ${TARGET_COMMIT}."
  CUTOVER_OK=0
fi

if [ "${CUTOVER_OK}" -eq 1 ]; then
  if ! update_env_tags_atomic "${ENV_FILE}" "${TARGET_WEB_TAG}" "${TARGET_API_TAG}"; then
    log_err "failed to update image tags in ENV_FILE."
    CUTOVER_OK=0
  fi
fi

if [ "${CUTOVER_OK}" -eq 1 ]; then
  log_info "applying containers via docker compose up -d --no-build --wait"
  if ! "${DOCKER_CMD[@]}" compose --env-file "${ENV_FILE}" -f "${COMPOSE_FILE}" up -d --no-build --wait; then
    log_err "docker compose up failed for ${TARGET_COMMIT}."
    CUTOVER_OK=0
  fi
fi

if [ "${CUTOVER_OK}" -eq 1 ]; then
  if ! check_health; then
    log_err "post-deploy health check failed for ${TARGET_COMMIT}."
    CUTOVER_OK=0
  fi
fi

if [ "${CUTOVER_OK}" -eq 1 ]; then
  now_iso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  DEPLOYED_COMMIT="${TARGET_COMMIT}"
  DEPLOYED_WEB_TAG="${TARGET_WEB_TAG}"
  DEPLOYED_API_TAG="${TARGET_API_TAG}"
  DEPLOYED_COMPOSE_HASH="${TARGET_COMPOSE_HASH}"
  PREV_DEPLOYED_COMMIT="${DISPLAY_DEPLOYED_COMMIT}"
  PREV_WEB_TAG="${LIVE_WEB_TAG}"
  PREV_API_TAG="${LIVE_API_TAG}"
  PREV_WEB_IMAGE_ID="${CUR_WEB_IMAGE_ID}"
  PREV_API_IMAGE_ID="${CUR_API_IMAGE_ID}"
  LAST_DEPLOYED_AT="${now_iso}"
  FAILED_COMMIT=""
  FAIL_COUNT="0"
  LAST_ATTEMPT_EPOCH="0"
  save_state
  copy_file_atomic "${ENV_FILE}" "${LAST_GOOD_ENV_FILE}" 600
  rm -f "${TX_FILE}" "${ROLLBACK_ENV_FILE}"
  write_public_status "deployed" "${DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  cleanup_project_images_and_cache
  log_info "successfully deployed ${TARGET_COMMIT}."
  exit 0
fi

# Roll back on cutover or health-check failure. Database is never auto-restored.
log_err "cutover failed; initiating automatic rollback."
if rollback_from_tx; then
  DEPLOYED_COMMIT="${DISPLAY_DEPLOYED_COMMIT}"
  DEPLOYED_WEB_TAG="${LIVE_WEB_TAG}"
  DEPLOYED_API_TAG="${LIVE_API_TAG}"
  DEPLOYED_COMPOSE_HASH="${LIVE_COMPOSE_HASH}"
  record_commit_failure "${TARGET_COMMIT}"
  rm -f "${TX_FILE}" "${ROLLBACK_ENV_FILE}"
  write_public_status "failed" "${DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  log_err "rollback to ${DEPLOYED_COMMIT} succeeded and passed health checks."
  exit 1
else
  record_commit_failure "${TARGET_COMMIT}"
  write_public_status "degraded" "${DISPLAY_DEPLOYED_COMMIT}" "${TARGET_COMMIT}" "${LAST_DEPLOYED_AT}"
  log_err "automatic rollback failed; keeping transaction journal for recovery."
  exit 1
fi
}
