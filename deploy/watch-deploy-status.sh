#!/usr/bin/env bash
set -euo pipefail

PHASE=""

usage() {
  echo "Usage: $0 --phase <wait-pickup|wait-build|wait-deploy|summary>" >&2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --phase)
      PHASE="${2:-}"
      shift 2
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

case "${PHASE}" in
  wait-pickup|wait-build|wait-deploy|summary) ;;
  *)
    echo "Error: --phase must be one of wait-pickup, wait-build, wait-deploy, summary." >&2
    usage
    exit 2
    ;;
esac

for cmd in curl jq git; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "Error: required command not found: ${cmd}" >&2
    exit 1
  fi
done

STATUS_URL="${STATUS_URL:-https://actor-challenge.madcamp-kaist.org/deploy-status.json}"
APP_URL="${APP_URL:-https://actor-challenge.madcamp-kaist.org}"
TARGET_COMMIT="${TARGET_COMMIT:-}"
REPO_DIR="${REPO_DIR:-.}"
GIT_REMOTE="${GIT_REMOTE:-origin}"
GIT_BRANCH="${GIT_BRANCH:-main}"
POLL_INTERVAL_SECONDS="${POLL_INTERVAL_SECONDS:-10}"
TIMEOUT_SECONDS="${TIMEOUT_SECONDS:-1500}"
CURL_TIMEOUT_SECONDS="${CURL_TIMEOUT_SECONDS:-10}"
STATE_FILE="${STATE_FILE:-}"

if [[ ! "${TARGET_COMMIT}" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Error: TARGET_COMMIT must be a 40-character lowercase hex SHA." >&2
  exit 2
fi

if [[ ! "${POLL_INTERVAL_SECONDS}" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
  echo "Error: POLL_INTERVAL_SECONDS must be a non-negative number." >&2
  exit 2
fi

if [[ ! "${TIMEOUT_SECONDS}" =~ ^[0-9]+$ ]] || [ "${TIMEOUT_SECONDS}" -lt 1 ]; then
  echo "Error: TIMEOUT_SECONDS must be a positive integer." >&2
  exit 2
fi

if [[ ! "${CURL_TIMEOUT_SECONDS}" =~ ^[0-9]+$ ]] || [ "${CURL_TIMEOUT_SECONDS}" -lt 1 ]; then
  echo "Error: CURL_TIMEOUT_SECONDS must be a positive integer." >&2
  exit 2
fi

NOW_EPOCH="$(date +%s)"
if [ -n "${DEADLINE_EPOCH:-}" ]; then
  if [[ ! "${DEADLINE_EPOCH}" =~ ^[0-9]+$ ]]; then
    echo "Error: DEADLINE_EPOCH must be an integer epoch timestamp." >&2
    exit 2
  fi
else
  DEADLINE_EPOCH="$((NOW_EPOCH + TIMEOUT_SECONDS))"
fi

log_info() {
  printf '%s [deploy-status] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

log_err() {
  printf '%s [deploy-status] ERROR: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

short_sha() {
  local sha="$1"
  if [ -z "${sha}" ]; then
    printf 'none'
  else
    printf '%s' "${sha:0:7}"
  fi
}

read_state_var() {
  local key="$1"
  local line val=""
  [ -n "${STATE_FILE}" ] && [ -r "${STATE_FILE}" ] || return 0
  while IFS= read -r line || [ -n "${line}" ]; do
    line="${line%$'\r'}"
    if [[ "${line}" == "${key}="* ]]; then
      val="${line#"${key}="}"
    fi
  done < "${STATE_FILE}"
  printf '%s\n' "${val}"
}

OUTCOME=""
LAST_STATUS=""
LAST_DEPLOYED_COMMIT=""
LAST_ATTEMPTED_COMMIT=""
LAST_UPDATED_AT=""
LAST_DEPLOYED_AT=""
LAST_ERROR=""

load_state() {
  [ -n "${STATE_FILE}" ] && [ -f "${STATE_FILE}" ] || return 0
  OUTCOME="$(read_state_var "OUTCOME")"
  LAST_STATUS="$(read_state_var "LAST_STATUS")"
  LAST_DEPLOYED_COMMIT="$(read_state_var "LAST_DEPLOYED_COMMIT")"
  LAST_ATTEMPTED_COMMIT="$(read_state_var "LAST_ATTEMPTED_COMMIT")"
  LAST_UPDATED_AT="$(read_state_var "LAST_UPDATED_AT")"
  LAST_DEPLOYED_AT="$(read_state_var "LAST_DEPLOYED_AT")"
  LAST_ERROR="$(read_state_var "LAST_ERROR")"
}

save_state() {
  [ -n "${STATE_FILE}" ] || return 0
  local state_dir tmp_file
  state_dir="$(dirname "${STATE_FILE}")"
  mkdir -p "${state_dir}"
  tmp_file="$(mktemp "${state_dir}/.watch-state.XXXXXX.tmp")"
  {
    printf 'OUTCOME=%s\n' "${OUTCOME}"
    printf 'LAST_STATUS=%s\n' "${LAST_STATUS}"
    printf 'LAST_DEPLOYED_COMMIT=%s\n' "${LAST_DEPLOYED_COMMIT}"
    printf 'LAST_ATTEMPTED_COMMIT=%s\n' "${LAST_ATTEMPTED_COMMIT}"
    printf 'LAST_UPDATED_AT=%s\n' "${LAST_UPDATED_AT}"
    printf 'LAST_DEPLOYED_AT=%s\n' "${LAST_DEPLOYED_AT}"
    printf 'LAST_ERROR=%s\n' "${LAST_ERROR}"
  } > "${tmp_file}"
  mv "${tmp_file}" "${STATE_FILE}"
}

format_commit_cell() {
  local sha="$1"
  if [ -z "${sha}" ]; then
    printf '없음'
  else
    printf "\`%s\` (\`%s\`)" "${sha:0:7}" "${sha}"
  fi
}

write_summary() {
  load_state
  local status_label="" note="" observed_time=""
  local out_target="${GITHUB_STEP_SUMMARY:-}"

  case "${OUTCOME}" in
    deployed)
      status_label="\`deployed\` (배포 완료)"
      note="이번 커밋이 VM에 정상 배포되었습니다."
      ;;
    deployed_descendant)
      status_label="\`deployed\` (후손 커밋으로 배포 완료)"
      note="더 새로운 후손 커밋(\`${LAST_DEPLOYED_COMMIT:0:7}\`)이 배포되어 이번 커밋의 변경 사항이 함께 반영되었습니다."
      ;;
    superseded)
      status_label="\`superseded\` (새 커밋으로 건너뜀)"
      note="더 새로운 커밋(\`${LAST_ATTEMPTED_COMMIT:0:7}\`)이 먼저 시도되어 이번 커밋은 건너뛰었습니다. 실패로 처리하지 않았으며 해당 커밋의 워크플로 실행 결과를 확인하세요."
      ;;
    failed)
      status_label="\`failed\` (배포 실패, 기존 버전 유지)"
      note="이번 커밋 배포에 실패했고 기존 버전($(format_commit_cell "${LAST_DEPLOYED_COMMIT}"))이 계속 서비스 중입니다. VM은 같은 커밋을 최대 3회까지 자동 재시도하므로, 재시도에서 성공하면 이 워크플로를 Re-run해 표시를 갱신할 수 있습니다."
      ;;
    degraded)
      status_label="\`degraded\` (배포 및 되돌리기 실패, 즉시 점검 필요)"
      note="이번 커밋의 배포와 자동 되돌리기가 모두 실패했습니다. 서비스가 비정상일 수 있으므로 VM 컨테이너 상태와 \`journalctl -u actor-challenge-deploy.service\` 로그를 즉시 점검하세요."
      ;;
    timeout)
      status_label="\`timeout\` (제한 시간 초과)"
      note="제한 시간 안에 배포 완료를 확인하지 못했습니다. 마지막으로 확인한 상태는 \`${LAST_STATUS:-none}\`이며, VM의 \`actor-challenge-deploy.timer\`와 \`actor-challenge-deploy.service\` 로그를 확인하세요."
      ;;
    *)
      status_label="\`cancelled\` (중단됨)"
      note="배포 상태 추적이 완료 전에 중단되었습니다."
      ;;
  esac

  observed_time="${LAST_DEPLOYED_AT:-${LAST_UPDATED_AT}}"
  if [ -z "${observed_time}" ]; then
    observed_time="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  fi

  render_summary() {
    printf '### 배포 현황\n\n'
    printf '| 항목 | 값 |\n'
    printf '| --- | --- |\n'
    printf '| 상태 | %s |\n' "${status_label}"
    printf '| 이번 커밋 | %s |\n' "$(format_commit_cell "${TARGET_COMMIT}")"
    printf '| 배포된 커밋 | %s |\n' "$(format_commit_cell "${LAST_DEPLOYED_COMMIT}")"
    printf "| 시각 | \`%s\` |\n" "${observed_time}"
    printf '| 게임 주소 | %s |\n' "${APP_URL}"
    printf '\n%s\n' "${note}"
  }

  if [ -n "${out_target}" ]; then
    render_summary >> "${out_target}"
  else
    render_summary
  fi
}

if [ "${PHASE}" = "summary" ]; then
  write_summary
  exit 0
fi

# Fetch and strictly validate untrusted JSON using jq.
PARSED_STATUS=""
PARSED_DEPLOYED=""
PARSED_ATTEMPTED=""
PARSED_UPDATED_AT=""
PARSED_DEPLOYED_AT=""

fetch_and_parse_status() {
  local raw_body parsed_lines
  local jq_filter='
    def valid_sha_or_null:
      . == null or (type == "string" and test("^[0-9a-f]{40}$"));
    def valid_ts_or_null:
      . == null or (type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$"));
    if (type == "object")
      and (.status | type == "string" and (. == "building" or . == "deploying" or . == "deployed" or . == "failed" or . == "degraded"))
      and (.deployedCommit | valid_sha_or_null)
      and (.lastAttemptedCommit | valid_sha_or_null)
      and (.updatedAt | valid_ts_or_null)
      and (.lastDeployedAt | valid_ts_or_null)
    then
      [
        .status,
        (.deployedCommit // ""),
        (.lastAttemptedCommit // ""),
        (.updatedAt // ""),
        (.lastDeployedAt // "")
      ] | join("\u001f")
    else
      error("invalid status payload")
    end
  '

  if ! raw_body="$(curl -fsS --max-time "${CURL_TIMEOUT_SECONDS}" -H 'Cache-Control: no-cache' "${STATUS_URL}" 2>/dev/null)"; then
    LAST_ERROR="http-or-network-error"
    return 1
  fi

  if ! parsed_lines="$(printf '%s' "${raw_body}" | jq -er "${jq_filter}" 2>/dev/null)"; then
    LAST_ERROR="invalid-json-payload"
    return 1
  fi

  IFS=$'\x1f' read -r PARSED_STATUS PARSED_DEPLOYED PARSED_ATTEMPTED PARSED_UPDATED_AT PARSED_DEPLOYED_AT <<EOF
${parsed_lines}
EOF

  LAST_STATUS="${PARSED_STATUS}"
  LAST_DEPLOYED_COMMIT="${PARSED_DEPLOYED}"
  LAST_ATTEMPTED_COMMIT="${PARSED_ATTEMPTED}"
  LAST_UPDATED_AT="${PARSED_UPDATED_AT}"
  LAST_DEPLOYED_AT="${PARSED_DEPLOYED_AT}"
  LAST_ERROR=""
  return 0
}

commit_relation() {
  local commit="$1"
  local target="$2"

  if [ -z "${commit}" ]; then
    printf 'unknown\n'
    return 0
  fi

  if [ "${commit}" = "${target}" ]; then
    printf 'same\n'
    return 0
  fi

  if git -C "${REPO_DIR}" cat-file -e "${commit}^{commit}" 2>/dev/null; then
    if git -C "${REPO_DIR}" merge-base --is-ancestor "${commit}" "${target}" 2>/dev/null; then
      printf 'ancestor\n'
      return 0
    fi
  fi

  # Re-fetch remote main before deciding whether commit is a newer descendant.
  git -C "${REPO_DIR}" fetch --quiet "${GIT_REMOTE}" "${GIT_BRANCH}" 2>/dev/null || true

  if git -C "${REPO_DIR}" cat-file -e "${commit}^{commit}" 2>/dev/null; then
    if git -C "${REPO_DIR}" merge-base --is-ancestor "${target}" "${commit}" 2>/dev/null; then
      printf 'descendant\n'
      return 0
    fi
    if git -C "${REPO_DIR}" merge-base --is-ancestor "${commit}" "${target}" 2>/dev/null; then
      printf 'ancestor\n'
      return 0
    fi
    printf 'unrelated\n'
    return 0
  fi

  printf 'unknown\n'
}

load_state

# Fast-pass if an earlier workflow step already recorded a terminal success.
case "${OUTCOME}" in
  deployed|deployed_descendant|superseded)
    log_info "phase ${PHASE} skipped: already finished with outcome=${OUTCOME} (deployed=$(short_sha "${LAST_DEPLOYED_COMMIT}"))."
    exit 0
    ;;
esac

log_info "starting phase=${PHASE} for target=$(short_sha "${TARGET_COMMIT}")"

while true; do
  if fetch_and_parse_status; then
    save_state
    dep_rel="$(commit_relation "${PARSED_DEPLOYED}" "${TARGET_COMMIT}")"
    att_rel="$(commit_relation "${PARSED_ATTEMPTED}" "${TARGET_COMMIT}")"

    # 1. Exact or descendant commit is deployed.
    if [ "${PARSED_STATUS}" = "deployed" ] && [ "${dep_rel}" = "same" ]; then
      OUTCOME="deployed"
      save_state
      log_info "deployment succeeded for target $(short_sha "${TARGET_COMMIT}") at ${PARSED_DEPLOYED_AT:-${PARSED_UPDATED_AT}}."
      exit 0
    fi

    if [ "${PARSED_STATUS}" = "deployed" ] && [ "${dep_rel}" = "descendant" ]; then
      OUTCOME="deployed_descendant"
      save_state
      log_info "target $(short_sha "${TARGET_COMMIT}") is live via newer descendant commit $(short_sha "${PARSED_DEPLOYED}")."
      exit 0
    fi

    # 2. Target commit itself failed or degraded.
    if [ "${att_rel}" = "same" ] && [ "${PARSED_STATUS}" = "failed" ]; then
      OUTCOME="failed"
      save_state
      log_err "deployment failed for $(short_sha "${TARGET_COMMIT}"); previous commit $(short_sha "${PARSED_DEPLOYED}") is still serving. VM auto-retries up to 3 times; Re-run this workflow if a retry succeeds."
      exit 1
    fi

    if [ "${att_rel}" = "same" ] && [ "${PARSED_STATUS}" = "degraded" ]; then
      OUTCOME="degraded"
      save_state
      log_err "deployment AND automatic rollback failed (degraded) for $(short_sha "${TARGET_COMMIT}"). Inspect VM containers and journalctl -u actor-challenge-deploy.service immediately."
      exit 1
    fi

    # 3. Target is already deployed while a newer descendant is being built or failed.
    if { [ "${dep_rel}" = "same" ] || [ "${dep_rel}" = "descendant" ]; } \
      && [ "${att_rel}" = "descendant" ] \
      && [ "${PARSED_STATUS}" != "degraded" ]; then
      if [ "${dep_rel}" = "same" ]; then
        OUTCOME="deployed"
      else
        OUTCOME="deployed_descendant"
      fi
      save_state
      log_info "target $(short_sha "${TARGET_COMMIT}") is already live in deployedCommit $(short_sha "${PARSED_DEPLOYED}") while VM works on newer commit $(short_sha "${PARSED_ATTEMPTED}")."
      exit 0
    fi

    # 4. Newer descendant commit was attempted first (skipping target) and failed/degraded.
    if [ "${att_rel}" = "descendant" ] && { [ "${PARSED_STATUS}" = "failed" ] || [ "${PARSED_STATUS}" = "degraded" ]; }; then
      OUTCOME="superseded"
      save_state
      log_info "target $(short_sha "${TARGET_COMMIT}") was skipped because newer commit $(short_sha "${PARSED_ATTEMPTED}") was attempted first (status=${PARSED_STATUS}). Check that commit's workflow run."
      exit 0
    fi

    # 5. In-progress transitions for target (or newer descendant).
    if [ "${att_rel}" = "same" ] || [ "${att_rel}" = "descendant" ]; then
      if [ "${PARSED_STATUS}" = "building" ] && [ "${PHASE}" = "wait-pickup" ]; then
        log_info "VM picked up commit $(short_sha "${PARSED_ATTEMPTED}") (status=building)."
        exit 0
      fi
      if [ "${PARSED_STATUS}" = "deploying" ] && { [ "${PHASE}" = "wait-pickup" ] || [ "${PHASE}" = "wait-build" ]; }; then
        log_info "VM reached status=deploying for commit $(short_sha "${PARSED_ATTEMPTED}")."
        exit 0
      fi
      log_info "phase=${PHASE} waiting: status=${PARSED_STATUS} attempted=$(short_sha "${PARSED_ATTEMPTED}") deployed=$(short_sha "${PARSED_DEPLOYED}")"
    else
      log_info "phase=${PHASE} waiting for VM pickup: observed older status=${PARSED_STATUS} attempted=$(short_sha "${PARSED_ATTEMPTED}") deployed=$(short_sha "${PARSED_DEPLOYED}")"
    fi
  else
    save_state
    log_info "phase=${PHASE} transient error (${LAST_ERROR}); retrying..."
  fi

  now_epoch="$(date +%s)"
  if [ "${now_epoch}" -ge "${DEADLINE_EPOCH}" ]; then
    OUTCOME="timeout"
    save_state
    if [ -n "${LAST_STATUS}" ]; then
      log_err "timed out waiting in phase=${PHASE}. Last observed status=${LAST_STATUS} deployed=$(short_sha "${LAST_DEPLOYED_COMMIT}") attempted=$(short_sha "${LAST_ATTEMPTED_COMMIT}") updatedAt=${LAST_UPDATED_AT:-none}. Check VM timer actor-challenge-deploy.timer and journalctl -u actor-challenge-deploy.service."
    else
      log_err "timed out waiting in phase=${PHASE} without a valid status response (last_error=${LAST_ERROR:-unknown}). Check VM timer actor-challenge-deploy.timer and journalctl -u actor-challenge-deploy.service."
    fi
    exit 1
  fi

  sleep "${POLL_INTERVAL_SECONDS}"
done
