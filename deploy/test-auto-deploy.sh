#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
AUTO_DEPLOY="${SCRIPT_DIR}/auto-deploy.sh"
BACKUP_SCRIPT="${SCRIPT_DIR}/backup.sh"

hash_stdin() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | awk '{print $1}'
  else
    shasum -a 256 | awk '{print $1}'
  fi
}

TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/auto-deploy-test.XXXXXX")"
cleanup() {
  rm -rf "${TEST_ROOT}"
}
trap cleanup EXIT

PASS_COUNT=0
FAIL_COUNT=0

pass() {
  PASS_COUNT="$((PASS_COUNT + 1))"
  printf 'PASS: %s\n' "$1"
}

fail() {
  FAIL_COUNT="$((FAIL_COUNT + 1))"
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

assert_eq() {
  local expected="$1"
  local actual="$2"
  local msg="$3"
  if [ "${expected}" != "${actual}" ]; then
    fail "${msg} (expected='${expected}', actual='${actual}')"
  fi
}

assert_file_contains() {
  local file="$1"
  local needle="$2"
  local msg="$3"
  if ! grep -Fq "${needle}" "${file}"; then
    fail "${msg} (missing '${needle}' in ${file})"
  fi
}

assert_file_not_contains() {
  local file="$1"
  local needle="$2"
  local msg="$3"
  if grep -Fq "${needle}" "${file}" 2>/dev/null; then
    fail "${msg} (unexpected '${needle}' in ${file})"
  fi
}

assert_file_not_matches() {
  local file="$1"
  local regex="$2"
  local msg="$3"
  if grep -Eq "${regex}" "${file}" 2>/dev/null; then
    fail "${msg} (unexpected pattern '${regex}' in ${file})"
  fi
}

file_mode() {
  local path="$1"
  if stat -c '%a' "${path}" >/dev/null 2>&1; then
    stat -c '%a' "${path}"
  else
    stat -f '%Lp' "${path}"
  fi
}

find_python3() {
  if [ -x /usr/bin/python3 ] && /usr/bin/python3 -c 'import fcntl' >/dev/null 2>&1; then
    printf '/usr/bin/python3\n'
  elif command -v python3 >/dev/null 2>&1 && python3 -c 'import fcntl' >/dev/null 2>&1; then
    command -v python3
  else
    printf ''
  fi
}

# Build mock toolchain directory (mock docker, mock sudo, mock curl, and macOS flock shim).
MOCK_BIN="${TEST_ROOT}/mock-bin"
mkdir -p "${MOCK_BIN}"

if ! command -v flock >/dev/null 2>&1; then
  PY3_BIN="$(find_python3)"
  if [ -n "${PY3_BIN}" ]; then
    cat > "${MOCK_BIN}/flock" <<EOF
#!${PY3_BIN}
import fcntl, sys
nonblock = False
fd = None
for arg in sys.argv[1:]:
    if arg == "-n":
        nonblock = True
    elif arg.isdigit():
        fd = int(arg)
if fd is None:
    sys.exit(2)
flags = fcntl.LOCK_EX | (fcntl.LOCK_NB if nonblock else 0)
try:
    fcntl.flock(fd, flags)
except BlockingIOError:
    sys.exit(1)
EOF
    chmod +x "${MOCK_BIN}/flock"
  fi
fi

cat > "${MOCK_BIN}/sudo" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [ "${1:-}" = "-n" ]; then
  shift
fi
MOCK_VIA_SUDO=1 exec "$@"
EOF
chmod +x "${MOCK_BIN}/sudo"

cat > "${MOCK_BIN}/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

STATE="${MOCK_DOCKER_STATE:?MOCK_DOCKER_STATE is required}"
mkdir -p "${STATE}"
touch "${STATE}/images.tsv" "${STATE}/containers.tsv" "${STATE}/commands.log"
[ -f "${STATE}/seq" ] || printf '100\n' > "${STATE}/seq"

next_seq() {
  local n
  n="$(cat "${STATE}/seq")"
  n="$((n + 1))"
  printf '%s\n' "${n}" > "${STATE}/seq"
  printf '%s\n' "${n}"
}

read_env() {
  local file="$1"
  local key="$2"
  local line val=""
  [ -r "${file}" ] || return 0
  while IFS= read -r line || [ -n "${line}" ]; do
    line="${line%$'\r'}"
    if [[ "${line}" == "${key}="* ]]; then
      val="${line#"${key}="}"
    fi
  done < "${file}"
  printf '%s\n' "${val}"
}

lookup_image_id() {
  local target="$1"
  local ref id
  while IFS=$'\t' read -r ref id; do
    [ -n "${ref}" ] || continue
    if [ "${ref}" = "${target}" ] || [ "${id}" = "${target}" ]; then
      printf '%s\n' "${id}"
      return 0
    fi
  done < "${STATE}/images.tsv"
  return 1
}

set_image_ref() {
  local ref="$1"
  local id="$2"
  local tmp="${STATE}/images.tsv.tmp.$$"
  awk -F'\t' -v r="${ref}" '$1 != r { print }' "${STATE}/images.tsv" > "${tmp}"
  printf '%s\t%s\n' "${ref}" "${id}" >> "${tmp}"
  mv "${tmp}" "${STATE}/images.tsv"
}

remove_image_ref() {
  local ref="$1"
  local tmp="${STATE}/images.tsv.tmp.$$"
  awk -F'\t' -v r="${ref}" '$1 != r { print }' "${STATE}/images.tsv" > "${tmp}"
  mv "${tmp}" "${STATE}/images.tsv"
}

upsert_container() {
  local proj="$1"
  local svc="$2"
  local img_id="$3"
  local wdir="$4"
  local env_fp="${5:-}"
  local tmp="${STATE}/containers.tsv.tmp.$$"
  local existing_cid="" existing_img="" existing_wd="" existing_fp=""
  local cid p s i w f

  while IFS=$'\t' read -r cid p s i w f; do
    [ -n "${cid}" ] || continue
    if [ "${p}" = "${proj}" ] && [ "${s}" = "${svc}" ]; then
      existing_cid="${cid}"
      existing_img="${i}"
      existing_wd="${w}"
      existing_fp="${f}"
    fi
  done < "${STATE}/containers.tsv"

  if [ -n "${existing_cid}" ] && [ "${existing_img}" = "${img_id}" ] && [ "${existing_wd}" = "${wdir}" ] && [ "${existing_fp}" = "${env_fp}" ]; then
    return 0
  fi

  local new_cid="cid_$(next_seq)"
  awk -F'\t' -v p="${proj}" -v s="${svc}" '!($2 == p && $3 == s) { print }' "${STATE}/containers.tsv" > "${tmp}"
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "${new_cid}" "${proj}" "${svc}" "${img_id}" "${wdir}" "${env_fp}" >> "${tmp}"
  mv "${tmp}" "${STATE}/containers.tsv"
}

cmd="${1:-}"
shift || true

case "${cmd}" in
  info)
    if [ "${MOCK_DOCKER_DIRECT_FAIL:-0}" = "1" ] && [ "${MOCK_VIA_SUDO:-0}" != "1" ]; then
      echo "permission denied" >&2
      exit 1
    fi
    exit 0
    ;;
  volume)
    echo "FORBIDDEN_CMD volume $*" >> "${STATE}/commands.log"
    exit 99
    ;;
  builder)
    printf 'builder %s\n' "$*" >> "${STATE}/commands.log"
    exit 0
    ;;
  ps)
    quiet=0
    filter_proj=""
    fmt=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -a) shift ;;
        -q) quiet=1; shift ;;
        --filter)
          if [[ "${2:-}" == label=com.docker.compose.project=* ]]; then
            filter_proj="${2#label=com.docker.compose.project=}"
          fi
          shift 2
          ;;
        --format) fmt="${2:-}"; shift 2 ;;
        *) shift ;;
      esac
    done
    while IFS=$'\t' read -r cid p s i w _f; do
      [ -n "${cid}" ] || continue
      if [ -n "${filter_proj}" ] && [ "${p}" != "${filter_proj}" ]; then
        continue
      fi
      if [ "${quiet}" -eq 1 ]; then
        printf '%s\n' "${cid}"
      elif [[ "${fmt}" == *"working_dir"* ]]; then
        printf '%s\n' "${w}"
      else
        printf '%s\n' "${cid}"
      fi
    done < "${STATE}/containers.tsv"
    exit 0
    ;;
  inspect)
    fmt=""
    target=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --format) fmt="${2:-}"; shift 2 ;;
        *) target="$1"; shift ;;
      esac
    done
    while IFS=$'\t' read -r cid p s i w _f; do
      [ -n "${cid}" ] || continue
      if [ "${cid}" = "${target}" ]; then
        printf '%s\n' "${i}"
        exit 0
      fi
    done < "${STATE}/containers.tsv"
    exit 1
    ;;
  image)
    sub="${1:-}"
    shift || true
    if [ "${sub}" = "inspect" ]; then
      fmt=""
      target=""
      while [ "$#" -gt 0 ]; do
        case "$1" in
          --format) fmt="${2:-}"; shift 2 ;;
          *) target="$1"; shift ;;
        esac
      done
      if id="$(lookup_image_id "${target}")"; then
        if [ -n "${fmt}" ]; then
          printf '%s\n' "${id}"
        fi
        exit 0
      fi
      exit 1
    fi
    exit 1
    ;;
  tag)
    src="${1:-}"
    dst="${2:-}"
    id="$(lookup_image_id "${src}")" || exit 1
    set_image_ref "${dst}" "${id}"
    printf 'tag %s %s\n' "${src}" "${dst}" >> "${STATE}/commands.log"
    exit 0
    ;;
  images)
    repo=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --no-trunc) shift ;;
        --format) shift 2 ;;
        *) repo="$1"; shift ;;
      esac
    done
    while IFS=$'\t' read -r ref id; do
      [ -n "${ref}" ] || continue
      if [ -z "${repo}" ] || [[ "${ref}" == "${repo}:"* ]]; then
        printf '%s %s\n' "${ref}" "${id}"
      fi
    done < "${STATE}/images.tsv"
    exit 0
    ;;
  rmi)
    ref="${1:-}"
    remove_image_ref "${ref}"
    printf 'rmi %s\n' "${ref}" >> "${STATE}/commands.log"
    exit 0
    ;;
  compose)
    env_file=""
    compose_file=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --env-file) env_file="${2:-}"; shift 2 ;;
        -f) compose_file="${2:-}"; shift 2 ;;
        *) break ;;
      esac
    done
    sub="${1:-}"
    shift || true

    proj="$(read_env "${env_file}" "COMPOSE_PROJECT_NAME")"
    proj="${proj:-actor-challenge}"
    web_tag="$(read_env "${env_file}" "WEB_IMAGE_TAG")"
    api_tag="$(read_env "${env_file}" "API_IMAGE_TAG")"
    compose_dir="$(cd "$(dirname "${compose_file}")" && pwd -P)"

    case "${sub}" in
      down)
        for arg in "$@"; do
          if [ "${arg}" = "-v" ] || [ "${arg}" = "--volumes" ]; then
            echo "FORBIDDEN_CMD compose down -v" >> "${STATE}/commands.log"
            exit 99
          fi
        done
        exit 0
        ;;
      config)
        if grep -Fq "INVALID_YAML" "${compose_file}" 2>/dev/null; then
          echo "invalid compose file" >&2
          exit 1
        fi
        pw="$(read_env "${env_file}" "POSTGRES_PASSWORD")"
        sec="$(read_env "${env_file}" "MEDIA_URL_SECRET")"
        if [ -z "${pw}" ] || [ -z "${sec}" ] || grep -Fq "INVALID_ENV_VALUE" "${env_file}" 2>/dev/null; then
          echo "invalid env configuration" >&2
          exit 1
        fi
        # Emit secret values to stdout so tests verify auto-deploy discards config output.
        printf 'POSTGRES_PASSWORD=%s\nMEDIA_URL_SECRET=%s\n' "${pw}" "${sec}"
        exit 0
        ;;
      build)
        svc="${1:-}"
        printf 'build %s %s %s %s\n' "${proj}" "${svc}" "$([ "${svc}" = "web" ] && echo "${web_tag:-latest}" || echo "${api_tag:-latest}")" "${compose_file}" >> "${STATE}/commands.log"
        if [ -f "${STATE}/build_sleep" ]; then
          sleep "$(cat "${STATE}/build_sleep")"
        fi
        if [ -f "${STATE}/fail_build_svc" ] && [ "$(cat "${STATE}/fail_build_svc")" = "${svc}" ]; then
          echo "mock build failed for ${svc}" >&2
          exit 1
        fi
        tag_val="${web_tag:-latest}"
        [ "${svc}" = "api" ] && tag_val="${api_tag:-latest}"
        new_id="sha256:img_$(next_seq)_${svc}_${tag_val}"
        set_image_ref "${proj}-${svc}:${tag_val}" "${new_id}"
        exit 0
        ;;
      up)
        use_web_tag="latest"
        use_api_tag="latest"
        if grep -Fq 'WEB_IMAGE_TAG' "${compose_file}"; then
          use_web_tag="${web_tag:-latest}"
        fi
        if grep -Fq 'API_IMAGE_TAG' "${compose_file}"; then
          use_api_tag="${api_tag:-latest}"
        fi
        printf 'up %s web=%s api=%s compose=%s\n' "${proj}" "${use_web_tag}" "${use_api_tag}" "${compose_file}" >> "${STATE}/commands.log"
        if [ -f "${STATE}/fail_up_tag" ] && [ "$(cat "${STATE}/fail_up_tag")" = "${use_web_tag}" ]; then
          echo "mock compose up failed for ${use_web_tag}" >&2
          exit 1
        fi
        web_id="$(lookup_image_id "${proj}-web:${use_web_tag}")" || { echo "missing web image ${proj}-web:${use_web_tag}" >&2; exit 1; }
        api_id="$(lookup_image_id "${proj}-api:${use_api_tag}")" || { echo "missing api image ${proj}-api:${use_api_tag}" >&2; exit 1; }
        web_port_val="$(read_env "${env_file}" "WEB_PORT")"
        status_dir_val="$(read_env "${env_file}" "DEPLOY_STATUS_DIR")"
        limit_val="$(read_env "${env_file}" "DAILY_SCORING_LIMIT")"
        mock_lb_val="$(read_env "${env_file}" "PUBLIC_LEADERBOARD_INCLUDE_MOCK")"
        pw_val="$(read_env "${env_file}" "POSTGRES_PASSWORD")"
        sec_val="$(read_env "${env_file}" "MEDIA_URL_SECRET")"
        upsert_container "${proj}" "web" "${web_id}" "${compose_dir}" "port=${web_port_val}|sdir=${status_dir_val}"
        upsert_container "${proj}" "api" "${api_id}" "${compose_dir}" "limit=${limit_val}|lb=${mock_lb_val}|pw=${pw_val}|sec=${sec_val}"
        printf '%s\n' "${use_web_tag}" > "${STATE}/live_web_tag.${proj}"
        printf '%s\n' "${use_api_tag}" > "${STATE}/live_api_tag.${proj}"
        printf '%s\n' "${limit_val}" > "${STATE}/live_api_limit.${proj}"
        exit 0
        ;;
      ps)
        if [ "${1:-}" = "-q" ]; then
          svc="${2:-}"
          while IFS=$'\t' read -r cid p s i w _f; do
            [ -n "${cid}" ] || continue
            if [ "${p}" = "${proj}" ] && [ "${s}" = "${svc}" ]; then
              printf '%s\n' "${cid}"
            fi
          done < "${STATE}/containers.tsv"
        fi
        exit 0
        ;;
      exec)
        printf 'exec_backup %s\n' "${proj}" >> "${STATE}/commands.log"
        if [ -f "${STATE}/fail_backup" ]; then
          echo "mock pg_dump failed" >&2
          exit 1
        fi
        printf -- '-- mock pg_dump\nSELECT 1;\n'
        exit 0
        ;;
      *)
        echo "unsupported mock compose subcommand: ${sub}" >&2
        exit 1
        ;;
    esac
    ;;
  *)
    echo "unsupported mock docker command: ${cmd}" >&2
    exit 1
    ;;
esac
EOF
chmod +x "${MOCK_BIN}/docker"

cat > "${MOCK_BIN}/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

STATE="${MOCK_DOCKER_STATE:?MOCK_DOCKER_STATE is required}"
url=""
for arg in "$@"; do
  case "${arg}" in
    http://*|https://*) url="${arg}" ;;
  esac
done

proj="${MOCK_ACTIVE_PROJECT:-actor-challenge-test}"
live_web=""
[ -f "${STATE}/live_web_tag.${proj}" ] && live_web="$(cat "${STATE}/live_web_tag.${proj}")"
live_limit=""
[ -f "${STATE}/live_api_limit.${proj}" ] && live_limit="$(cat "${STATE}/live_api_limit.${proj}")"

if [ -f "${STATE}/fail_health_tag" ] && [ "$(cat "${STATE}/fail_health_tag")" = "${live_web}" ]; then
  exit 22
fi
if [ "${live_limit}" = "broken_runtime" ]; then
  exit 22
fi

if [[ "${url}" == *"/api/health" ]]; then
  printf '{"status":"ok","db":"ok"}\n'
else
  printf '<!doctype html><html><body>ok</body></html>\n'
fi
EOF
chmod +x "${MOCK_BIN}/curl"

export PATH="${MOCK_BIN}:${PATH}"

# Helper to create an isolated remote + local git repo fixture with a pre-running v1 stack.
setup_fixture() {
  local name="$1"
  local v1_untagged="${2:-0}"
  local base="${TEST_ROOT}/${name}"
  mkdir -p "${base}/remote.git" "${base}/work" "${base}/state" "${base}/docker-state" "${base}/backups" "${base}/status"

  git init --bare --quiet -b main "${base}/remote.git" 2>/dev/null || {
    git init --bare --quiet "${base}/remote.git"
    git --git-dir="${base}/remote.git" symbolic-ref HEAD refs/heads/main
  }

  git clone --quiet "${base}/remote.git" "${base}/work"
  git -C "${base}/work" config user.email "test@example.invalid"
  git -C "${base}/work" config user.name "Test Runner"
  git -C "${base}/work" checkout -B main >/dev/null 2>&1

  mkdir -p "${base}/work/backend/src" "${base}/work/frontend/src" "${base}/work/deploy/status" "${base}/work/docs"
  printf 'console.log("api v1");\n' > "${base}/work/backend/src/server.ts"
  printf 'export const app = "v1";\n' > "${base}/work/frontend/src/App.tsx"
  printf 'FROM caddy:2-alpine\n' > "${base}/work/deploy/web.Dockerfile"
  printf '*\n!frontend/**\n' > "${base}/work/deploy/web.Dockerfile.dockerignore"
  printf ':80 { file_server }\n' > "${base}/work/deploy/Caddyfile"
  printf '# docs v1\n' > "${base}/work/docs/deployment.md"
  printf '' > "${base}/work/deploy/status/.gitkeep"
  printf '/deploy/status/*\n!/deploy/status/.gitkeep\n.env\n.env.*\n!.env.example\n' > "${base}/work/.gitignore"
  cp "${BACKUP_SCRIPT}" "${base}/work/deploy/backup.sh"
  chmod +x "${base}/work/deploy/backup.sh"

  if [ "${v1_untagged}" = "1" ]; then
    cat > "${base}/work/deploy/compose.yaml" <<'YAML'
name: ${COMPOSE_PROJECT_NAME:-actor-challenge}
services:
  web:
    build:
      context: ..
      dockerfile: deploy/web.Dockerfile
    ports:
      - "127.0.0.1:${WEB_PORT:-8080}:80"
  api:
    build:
      context: ../backend
      dockerfile: Dockerfile
YAML
  else
    cp "${SCRIPT_DIR}/compose.yaml" "${base}/work/deploy/compose.yaml"
  fi

  git -C "${base}/work" add .
  git -C "${base}/work" commit --quiet -m "v1 initial"
  git -C "${base}/work" push --quiet -u origin main

  # Seed .env with mode 600 and dummy secrets to check preservation & redaction.
  cat > "${base}/work/deploy/.env" <<'ENV'
COMPOSE_PROJECT_NAME=actor-challenge-test
WEB_PORT=18080
POSTGRES_PASSWORD=SUPER_SECRET_PG_PASS_999
MEDIA_URL_SECRET=SUPER_SECRET_MEDIA_KEY_0123456789abcdef
DAILY_SCORING_LIMIT=420
ENV
  chmod 600 "${base}/work/deploy/.env"

  # Pre-populate mock docker with v1 running containers (:latest).
  local wdir
  wdir="$(cd "${base}/work/deploy" && pwd -P)"
  printf 'actor-challenge-test-web:latest\tsha256:v1_web_img\n' > "${base}/docker-state/images.tsv"
  printf 'actor-challenge-test-api:latest\tsha256:v1_api_img\n' >> "${base}/docker-state/images.tsv"
  printf 'cid_1\tactor-challenge-test\tweb\tsha256:v1_web_img\t%s\n' "${wdir}" > "${base}/docker-state/containers.tsv"
  printf 'cid_2\tactor-challenge-test\tapi\tsha256:v1_api_img\t%s\n' "${wdir}" >> "${base}/docker-state/containers.tsv"
  printf 'latest\n' > "${base}/docker-state/live_web_tag.actor-challenge-test"
  printf 'latest\n' > "${base}/docker-state/live_api_tag.actor-challenge-test"
}

push_remote_commit() {
  local base="$1"
  local msg="$2"
  local script_body="$3"
  local pusher="${base}/pusher"

  if [ ! -d "${pusher}" ]; then
    git clone --quiet "${base}/remote.git" "${pusher}"
    git -C "${pusher}" config user.email "dev@example.invalid"
    git -C "${pusher}" config user.name "Developer"
  else
    git -C "${pusher}" fetch --quiet origin main
    git -C "${pusher}" reset --hard --quiet origin/main
  fi

  (cd "${pusher}" && eval "${script_body}")
  git -C "${pusher}" add -A
  git -C "${pusher}" commit --quiet -m "${msg}"
  git -C "${pusher}" push --quiet origin main
  git -C "${pusher}" rev-parse HEAD
}

run_deploy() {
  local base="$1"
  shift || true
  MOCK_DOCKER_STATE="${base}/docker-state" \
  MOCK_ACTIVE_PROJECT="actor-challenge-test" \
  REPO_DIR="${base}/work" \
  ENV_FILE="${base}/work/deploy/.env" \
  STATE_DIR="${base}/state" \
  DEPLOY_STATUS_DIR="${base}/status" \
  BACKUP_DIR="${base}/backups" \
  HEALTH_CHECK_RETRIES="${HEALTH_CHECK_RETRIES:-2}" \
  HEALTH_CHECK_INTERVAL_SECONDS="${HEALTH_CHECK_INTERVAL_SECONDS:-0}" \
  RETRY_BACKOFF_SECONDS="${RETRY_BACKOFF_SECONDS:-1,2}" \
  "${AUTO_DEPLOY}" "$@"
}

# ---------------------------------------------------------------------------
# 1. Static checks: bash -n and shellcheck
# ---------------------------------------------------------------------------
bash -n "${AUTO_DEPLOY}"
bash -n "${BACKUP_SCRIPT}"
bash -n "${SCRIPT_DIR}/test-auto-deploy.sh"
if command -v shellcheck >/dev/null 2>&1; then
  shellcheck "${AUTO_DEPLOY}" "${BACKUP_SCRIPT}"
fi
pass "static syntax and shellcheck"

# ---------------------------------------------------------------------------
# 2. Success deploy + secret redaction + .env preservation + sudo fallback
# ---------------------------------------------------------------------------
setup_fixture "case_success"
v2="$(push_remote_commit "${TEST_ROOT}/case_success" "v2 update both" '
  echo "api v2" >> backend/src/server.ts
  echo "web v2" >> frontend/src/App.tsx
')"

out_file="${TEST_ROOT}/case_success/out.log"
err_file="${TEST_ROOT}/case_success/err.log"
MOCK_DOCKER_DIRECT_FAIL=1 run_deploy "${TEST_ROOT}/case_success" >"${out_file}" 2>"${err_file}"

assert_eq "${v2}" "$(git -C "${TEST_ROOT}/case_success/work" rev-parse HEAD)" "checkout fast-forwarded to v2"
assert_eq "600" "$(file_mode "${TEST_ROOT}/case_success/work/deploy/.env")" ".env keeps 600 mode"
assert_file_contains "${TEST_ROOT}/case_success/work/deploy/.env" "DAILY_SCORING_LIMIT=420" ".env preserves unrelated keys"
assert_file_contains "${TEST_ROOT}/case_success/work/deploy/.env" "WEB_IMAGE_TAG=" ".env has WEB_IMAGE_TAG"
assert_file_contains "${TEST_ROOT}/case_success/work/deploy/.env" "API_IMAGE_TAG=" ".env has API_IMAGE_TAG"
assert_file_contains "${TEST_ROOT}/case_success/docker-state/commands.log" "worktree/deploy/compose.yaml" "images built from temporary worktree"
assert_file_contains "${TEST_ROOT}/case_success/docker-state/commands.log" "exec_backup actor-challenge-test" "backup ran before cutover"
[ ! -e "${TEST_ROOT}/case_success/state/worktree" ] || fail "temporary worktree was not cleaned up"
assert_file_contains "${TEST_ROOT}/case_success/status/deploy-status.json" '"status": "deployed"' "status is deployed"
assert_file_contains "${TEST_ROOT}/case_success/status/deploy-status.json" "\"deployedCommit\": \"${v2}\"" "deployedCommit matches v2"
assert_file_not_contains "${out_file}" "SUPER_SECRET_PG_PASS_999" "stdout must not contain POSTGRES_PASSWORD"
assert_file_not_contains "${err_file}" "SUPER_SECRET_PG_PASS_999" "stderr must not contain POSTGRES_PASSWORD"
assert_file_not_contains "${out_file}" "SUPER_SECRET_MEDIA_KEY" "stdout must not contain MEDIA_URL_SECRET"
assert_file_not_contains "${err_file}" "SUPER_SECRET_MEDIA_KEY" "stderr must not contain MEDIA_URL_SECRET"
assert_file_not_contains "${TEST_ROOT}/case_success/status/deploy-status.json" "SUPER_SECRET" "status json must not contain secrets"
pass "successful deploy, sudo fallback, secret redaction, and worktree cleanup"

# ---------------------------------------------------------------------------
# 3. No-change silent exit
# ---------------------------------------------------------------------------
: > "${TEST_ROOT}/case_success/docker-state/commands.log"
noop_out="$(run_deploy "${TEST_ROOT}/case_success" 2>&1)"
assert_eq "" "${noop_out}" "no-op run produces zero output"
assert_eq "" "$(cat "${TEST_ROOT}/case_success/docker-state/commands.log")" "no-op run invokes no docker commands"
pass "no-change silent exit"

# ---------------------------------------------------------------------------
# 4. Docs-only change: no build, no backup, no container restart
# ---------------------------------------------------------------------------
prev_web_cid="$(awk -F'\t' '$3 == "web" { print $1 }' "${TEST_ROOT}/case_success/docker-state/containers.tsv")"
prev_api_cid="$(awk -F'\t' '$3 == "api" { print $1 }' "${TEST_ROOT}/case_success/docker-state/containers.tsv")"
v3_docs="$(push_remote_commit "${TEST_ROOT}/case_success" "v3 docs only" '
  echo "extra doc line" >> docs/deployment.md
')"
: > "${TEST_ROOT}/case_success/docker-state/commands.log"
run_deploy "${TEST_ROOT}/case_success" >/dev/null

assert_eq "${v3_docs}" "$(git -C "${TEST_ROOT}/case_success/work" rev-parse HEAD)" "docs-only commit fast-forwarded"
assert_file_not_matches "${TEST_ROOT}/case_success/docker-state/commands.log" '^build ' "docs-only must not build images"
assert_file_not_contains "${TEST_ROOT}/case_success/docker-state/commands.log" "exec_backup" "docs-only must not run backup"
assert_file_not_matches "${TEST_ROOT}/case_success/docker-state/commands.log" '^up ' "docs-only must not restart containers"
assert_eq "${prev_web_cid}" "$(awk -F'\t' '$3 == "web" { print $1 }' "${TEST_ROOT}/case_success/docker-state/containers.tsv")" "web container untouched on docs-only"
assert_eq "${prev_api_cid}" "$(awk -F'\t' '$3 == "api" { print $1 }' "${TEST_ROOT}/case_success/docker-state/containers.tsv")" "api container untouched on docs-only"
assert_file_contains "${TEST_ROOT}/case_success/status/deploy-status.json" "\"deployedCommit\": \"${v3_docs}\"" "status updated for docs-only commit"
pass "docs-only commit skips build, backup, and container restart"

# ---------------------------------------------------------------------------
# 5. Frontend-only change: rebuilds and restarts only web; api untouched
# ---------------------------------------------------------------------------
prev_api_tag="$(grep '^API_IMAGE_TAG=' "${TEST_ROOT}/case_success/work/deploy/.env" | cut -d= -f2)"
prev_web_cid="$(awk -F'\t' '$3 == "web" { print $1 }' "${TEST_ROOT}/case_success/docker-state/containers.tsv")"
prev_api_cid="$(awk -F'\t' '$3 == "api" { print $1 }' "${TEST_ROOT}/case_success/docker-state/containers.tsv")"
v4_fe="$(push_remote_commit "${TEST_ROOT}/case_success" "v4 frontend only" '
  echo "export const color = \"blue\";" >> frontend/src/App.tsx
')"
: > "${TEST_ROOT}/case_success/docker-state/commands.log"
run_deploy "${TEST_ROOT}/case_success" >/dev/null

assert_eq "${v4_fe}" "$(git -C "${TEST_ROOT}/case_success/work" rev-parse HEAD)" "frontend-only commit fast-forwarded"
assert_file_contains "${TEST_ROOT}/case_success/docker-state/commands.log" "build actor-challenge-test web " "web image rebuilt on frontend-only change"
assert_file_not_contains "${TEST_ROOT}/case_success/docker-state/commands.log" "build actor-challenge-test api " "api image NOT rebuilt on frontend-only change"
assert_eq "${prev_api_tag}" "$(grep '^API_IMAGE_TAG=' "${TEST_ROOT}/case_success/work/deploy/.env" | cut -d= -f2)" "API_IMAGE_TAG unchanged on frontend-only change"
new_web_cid="$(awk -F'\t' '$3 == "web" { print $1 }' "${TEST_ROOT}/case_success/docker-state/containers.tsv")"
new_api_cid="$(awk -F'\t' '$3 == "api" { print $1 }' "${TEST_ROOT}/case_success/docker-state/containers.tsv")"
[ "${new_web_cid}" != "${prev_web_cid}" ] || fail "web container should be recreated on frontend-only change"
assert_eq "${prev_api_cid}" "${new_api_cid}" "api container stays untouched on frontend-only change"
pass "frontend-only change rebuilds/restarts only web and leaves api untouched"

# ---------------------------------------------------------------------------
# 6. Build failure: live checkout, .env, containers untouched; worktree cleaned
# ---------------------------------------------------------------------------
prev_head="$(git -C "${TEST_ROOT}/case_success/work" rev-parse HEAD)"
prev_env_copy="${TEST_ROOT}/case_success/prev.env"
cp "${TEST_ROOT}/case_success/work/deploy/.env" "${prev_env_copy}"
v5_bad_build="$(push_remote_commit "${TEST_ROOT}/case_success" "v5 bad build" '
  echo "broken web" >> frontend/src/App.tsx
')"
printf 'web\n' > "${TEST_ROOT}/case_success/docker-state/fail_build_svc"
: > "${TEST_ROOT}/case_success/docker-state/commands.log"

if run_deploy "${TEST_ROOT}/case_success" >/dev/null 2>&1; then
  fail "expected build failure to exit non-zero"
fi
rm -f "${TEST_ROOT}/case_success/docker-state/fail_build_svc"

assert_eq "${prev_head}" "$(git -C "${TEST_ROOT}/case_success/work" rev-parse HEAD)" "checkout unchanged on build failure"
cmp -s "${prev_env_copy}" "${TEST_ROOT}/case_success/work/deploy/.env" || fail ".env changed on build failure"
assert_file_not_contains "${TEST_ROOT}/case_success/docker-state/commands.log" "exec_backup" "backup not run on build failure"
assert_file_not_matches "${TEST_ROOT}/case_success/docker-state/commands.log" '^up ' "compose up not run on build failure"
[ ! -e "${TEST_ROOT}/case_success/state/worktree" ] || fail "worktree left behind on build failure"
assert_file_contains "${TEST_ROOT}/case_success/status/deploy-status.json" '"status": "failed"' "status marked failed on build failure"
assert_file_contains "${TEST_ROOT}/case_success/status/deploy-status.json" "\"deployedCommit\": \"${prev_head}\"" "deployedCommit kept on build failure"
assert_file_contains "${TEST_ROOT}/case_success/status/deploy-status.json" "\"lastAttemptedCommit\": \"${v5_bad_build}\"" "lastAttemptedCommit set on build failure"
pass "build failure leaves live checkout, env, and containers untouched"

# ---------------------------------------------------------------------------
# 7. Backup failure: aborts before checkout/env/container changes
# ---------------------------------------------------------------------------
setup_fixture "case_backup_fail"
v1_head="$(git -C "${TEST_ROOT}/case_backup_fail/work" rev-parse HEAD)"
v2_bf="$(push_remote_commit "${TEST_ROOT}/case_backup_fail" "v2 for backup fail" '
  echo "api v2" >> backend/src/server.ts
')"
touch "${TEST_ROOT}/case_backup_fail/docker-state/fail_backup"
: > "${TEST_ROOT}/case_backup_fail/docker-state/commands.log"

if run_deploy "${TEST_ROOT}/case_backup_fail" >/dev/null 2>&1; then
  fail "expected backup failure to exit non-zero"
fi

assert_eq "${v1_head}" "$(git -C "${TEST_ROOT}/case_backup_fail/work" rev-parse HEAD)" "checkout untouched on backup failure"
assert_file_not_matches "${TEST_ROOT}/case_backup_fail/docker-state/commands.log" '^up ' "compose up not run when backup fails"
assert_file_contains "${TEST_ROOT}/case_backup_fail/status/deploy-status.json" '"status": "failed"' "status failed on backup failure"
assert_file_contains "${TEST_ROOT}/case_backup_fail/status/deploy-status.json" "\"lastAttemptedCommit\": \"${v2_bf}\"" "lastAttemptedCommit recorded on backup failure"
pass "backup failure aborts deploy before cutover"

# ---------------------------------------------------------------------------
# 8. Runtime/health failure -> automatic rollback (post-tagged deployment)
# ---------------------------------------------------------------------------
setup_fixture "case_rollback"
v2_good="$(push_remote_commit "${TEST_ROOT}/case_rollback" "v2 good" '
  echo "web v2" >> frontend/src/App.tsx
')"
run_deploy "${TEST_ROOT}/case_rollback" >/dev/null
v2_env_copy="${TEST_ROOT}/case_rollback/v2.env"
cp "${TEST_ROOT}/case_rollback/work/deploy/.env" "${v2_env_copy}"

v3_bad_health="$(push_remote_commit "${TEST_ROOT}/case_rollback" "v3 unhealthy" '
  echo "web v3 broken runtime" >> frontend/src/App.tsx
')"
# Compute expected v3 web tag so mock curl fails health ONLY for v3.
v3_web_tag="$(git -C "${TEST_ROOT}/case_rollback/pusher" ls-tree -r --full-tree "${v3_bad_health}" -- frontend deploy/web.Dockerfile deploy/web.Dockerfile.dockerignore deploy/Caddyfile | hash_stdin | cut -c1-16)"
printf '%s\n' "${v3_web_tag}" > "${TEST_ROOT}/case_rollback/docker-state/fail_health_tag"

if run_deploy "${TEST_ROOT}/case_rollback" >/dev/null 2>&1; then
  fail "expected unhealthy deploy to fail and roll back"
fi

assert_eq "${v2_good}" "$(git -C "${TEST_ROOT}/case_rollback/work" rev-parse HEAD)" "checkout rolled back to v2"
cmp -s "${v2_env_copy}" "${TEST_ROOT}/case_rollback/work/deploy/.env" || fail ".env not restored to v2 on rollback"
assert_eq "600" "$(file_mode "${TEST_ROOT}/case_rollback/work/deploy/.env")" ".env keeps 600 mode after rollback"
v2_web_tag="$(grep '^WEB_IMAGE_TAG=' "${v2_env_copy}" | cut -d= -f2)"
assert_eq "${v2_web_tag}" "$(cat "${TEST_ROOT}/case_rollback/docker-state/live_web_tag.actor-challenge-test")" "live web container rolled back to v2 tag"
assert_file_contains "${TEST_ROOT}/case_rollback/status/deploy-status.json" '"status": "failed"' "status is failed after rollback"
assert_file_contains "${TEST_ROOT}/case_rollback/status/deploy-status.json" "\"deployedCommit\": \"${v2_good}\"" "deployedCommit remains v2 after rollback"
assert_file_contains "${TEST_ROOT}/case_rollback/status/deploy-status.json" "\"lastAttemptedCommit\": \"${v3_bad_health}\"" "lastAttemptedCommit records v3"
pass "runtime health failure rolls back commit, .env, and images"

# ---------------------------------------------------------------------------
# 9. First deploy rollback (previous commit has untagged compose.yaml)
# ---------------------------------------------------------------------------
setup_fixture "case_first_rollback" 1
v1_untagged_head="$(git -C "${TEST_ROOT}/case_first_rollback/work" rev-parse HEAD)"
v1_env_copy="${TEST_ROOT}/case_first_rollback/v1.env"
cp "${TEST_ROOT}/case_first_rollback/work/deploy/.env" "${v1_env_copy}"

v2_first="$(push_remote_commit "${TEST_ROOT}/case_first_rollback" "v2 tagged compose but broken" "
  cp '${SCRIPT_DIR}/compose.yaml' deploy/compose.yaml
  echo 'web v2 broken' >> frontend/src/App.tsx
")"
v2_web_tag="$(git -C "${TEST_ROOT}/case_first_rollback/pusher" ls-tree -r --full-tree "${v2_first}" -- frontend deploy/web.Dockerfile deploy/web.Dockerfile.dockerignore deploy/Caddyfile | hash_stdin | cut -c1-16)"
printf '%s\n' "${v2_web_tag}" > "${TEST_ROOT}/case_first_rollback/docker-state/fail_health_tag"

if run_deploy "${TEST_ROOT}/case_first_rollback" >/dev/null 2>&1; then
  fail "expected broken first deploy to fail and roll back"
fi

assert_eq "${v1_untagged_head}" "$(git -C "${TEST_ROOT}/case_first_rollback/work" rev-parse HEAD)" "first deploy rolled back to untagged v1 commit"
cmp -s "${v1_env_copy}" "${TEST_ROOT}/case_first_rollback/work/deploy/.env" || fail "first deploy .env not restored verbatim"
assert_eq "latest" "$(cat "${TEST_ROOT}/case_first_rollback/docker-state/live_web_tag.actor-challenge-test")" "first deploy rolled back to :latest web image"
assert_eq "latest" "$(cat "${TEST_ROOT}/case_first_rollback/docker-state/live_api_tag.actor-challenge-test")" "first deploy rolled back to :latest api image"
assert_file_contains "${TEST_ROOT}/case_first_rollback/status/deploy-status.json" "\"deployedCommit\": \"${v1_untagged_head}\"" "first deploy status reports v1 deployedCommit"
pass "first deploy rollback restores untagged compose and :latest images"

# ---------------------------------------------------------------------------
# 10. Crash / reboot recovery (interrupted transaction mid-cutover)
# ---------------------------------------------------------------------------
setup_fixture "case_recovery"
v2_rec="$(push_remote_commit "${TEST_ROOT}/case_recovery" "v2 good" '
  echo "web v2" >> frontend/src/App.tsx
')"
run_deploy "${TEST_ROOT}/case_recovery" >/dev/null
v2_env_snap="${TEST_ROOT}/case_recovery/v2.env"
cp "${TEST_ROOT}/case_recovery/work/deploy/.env" "${v2_env_snap}"
v2_web_tag="$(grep '^WEB_IMAGE_TAG=' "${v2_env_snap}" | cut -d= -f2)"
v2_api_tag="$(grep '^API_IMAGE_TAG=' "${v2_env_snap}" | cut -d= -f2)"
v2_web_img="$(awk -F'\t' '$3 == "web" { print $4 }' "${TEST_ROOT}/case_recovery/docker-state/containers.tsv")"
v2_api_img="$(awk -F'\t' '$3 == "api" { print $4 }' "${TEST_ROOT}/case_recovery/docker-state/containers.tsv")"

v3_rec="$(push_remote_commit "${TEST_ROOT}/case_recovery" "v3 interrupted" '
  echo "web v3" >> frontend/src/App.tsx
')"
# Simulate a crash right after git merge and .env rewrite, BEFORE compose up ran.
git -C "${TEST_ROOT}/case_recovery/work" fetch --quiet origin main
git -C "${TEST_ROOT}/case_recovery/work" merge --ff-only --quiet "${v3_rec}"
cp "${v2_env_snap}" "${TEST_ROOT}/case_recovery/state/rollback.env"
chmod 600 "${TEST_ROOT}/case_recovery/state/rollback.env"
printf 'WEB_IMAGE_TAG=broken_half_written\n' >> "${TEST_ROOT}/case_recovery/work/deploy/.env"
mkdir -p "${TEST_ROOT}/case_recovery/state/worktree"
cat > "${TEST_ROOT}/case_recovery/state/tx.env" <<TX
TX_TARGET_COMMIT=${v3_rec}
TX_TARGET_WEB_TAG=broken_half_written
TX_TARGET_API_TAG=${v2_api_tag}
TX_TARGET_COMPOSE_HASH=dummy
TX_TARGET_WEB_IMAGE_ID=sha256:never_started
TX_TARGET_API_IMAGE_ID=${v2_api_img}
TX_PREV_COMMIT=${v2_rec}
TX_PREV_WEB_TAG=${v2_web_tag}
TX_PREV_API_TAG=${v2_api_tag}
TX_PREV_COMPOSE_HASH=dummy
TX_PREV_WEB_IMAGE_ID=${v2_web_img}
TX_PREV_API_IMAGE_ID=${v2_api_img}
TX_PREV_DEPLOYED_COMMIT=${v2_rec}
TX

# Next run recovers from the interrupted transaction, cleans stale worktree, and cleanly deploys v3.
run_deploy "${TEST_ROOT}/case_recovery" >/dev/null
[ ! -f "${TEST_ROOT}/case_recovery/state/tx.env" ] || fail "tx.env should be cleared after recovery"
[ ! -e "${TEST_ROOT}/case_recovery/state/worktree" ] || fail "stale worktree should be cleaned during recovery"
assert_eq "${v3_rec}" "$(git -C "${TEST_ROOT}/case_recovery/work" rev-parse HEAD)" "recovered and converged cleanly to v3"
assert_file_contains "${TEST_ROOT}/case_recovery/status/deploy-status.json" '"status": "deployed"' "status is deployed after recovery"
assert_file_contains "${TEST_ROOT}/case_recovery/status/deploy-status.json" "\"deployedCommit\": \"${v3_rec}\"" "deployedCommit is v3 after recovery"
pass "crash/reboot recovery heals interrupted transaction and converges cleanly"

# ---------------------------------------------------------------------------
# 11. Concurrent execution prevented by flock (exits 0 silently)
# ---------------------------------------------------------------------------
setup_fixture "case_flock"
v2_flock="$(push_remote_commit "${TEST_ROOT}/case_flock" "v2 slow build" '
  echo "web v2" >> frontend/src/App.tsx
')"
printf '2\n' > "${TEST_ROOT}/case_flock/docker-state/build_sleep"

run_deploy "${TEST_ROOT}/case_flock" >/dev/null &
pid1=$!
sleep 0.5
second_out="$(run_deploy "${TEST_ROOT}/case_flock" 2>&1)"
second_rc=$?
wait "${pid1}"

assert_eq "0" "${second_rc}" "second concurrent run exits 0"
assert_eq "" "${second_out}" "second concurrent run produces zero output"
assert_eq "${v2_flock}" "$(git -C "${TEST_ROOT}/case_flock/work" rev-parse HEAD)" "first run finished deploying v2"
build_web_count="$(grep -c '^build actor-challenge-test web ' "${TEST_ROOT}/case_flock/docker-state/commands.log")"
assert_eq "1" "${build_web_count}" "web image built only once across concurrent runs"
pass "concurrent execution blocked silently via flock"

# ---------------------------------------------------------------------------
# 12. Retry backoff, max 3 attempts, fetch failure exclusion, --retry, new commit
# ---------------------------------------------------------------------------
setup_fixture "case_retry"
v2_retry="$(push_remote_commit "${TEST_ROOT}/case_retry" "v2 failing build" '
  echo "web v2 fail" >> frontend/src/App.tsx
')"

# Fetch failure (invalid remote) must NOT count toward retry attempts.
if DEPLOY_REMOTE="nonexistent-remote" run_deploy "${TEST_ROOT}/case_retry" >/dev/null 2>&1; then
  fail "expected fetch failure to exit non-zero"
fi
[ ! -f "${TEST_ROOT}/case_retry/state/state.env" ] || assert_file_not_contains "${TEST_ROOT}/case_retry/state/state.env" "FAIL_COUNT=1" "fetch failure must not increment fail count"

printf 'web\n' > "${TEST_ROOT}/case_retry/docker-state/fail_build_svc"
: > "${TEST_ROOT}/case_retry/docker-state/commands.log"

# Attempt 1 fails.
if run_deploy "${TEST_ROOT}/case_retry" >/dev/null 2>&1; then
  fail "attempt 1 should fail"
fi
assert_eq "1" "$(grep -c '^build actor-challenge-test web ' "${TEST_ROOT}/case_retry/docker-state/commands.log")" "attempt 1 ran build"

# Immediate re-run within backoff (1s) is skipped silently.
RETRY_BACKOFF_SECONDS="60,120" run_deploy "${TEST_ROOT}/case_retry" >/dev/null 2>&1
assert_eq "1" "$(grep -c '^build actor-challenge-test web ' "${TEST_ROOT}/case_retry/docker-state/commands.log")" "backoff skipped immediate re-run"

# Attempt 2 (using 0s backoff override to avoid sleeping in test).
if RETRY_BACKOFF_SECONDS="0,0" run_deploy "${TEST_ROOT}/case_retry" >/dev/null 2>&1; then
  fail "attempt 2 should fail"
fi
assert_eq "2" "$(grep -c '^build actor-challenge-test web ' "${TEST_ROOT}/case_retry/docker-state/commands.log")" "attempt 2 ran build"

# Attempt 3 fails (reaches MAX_ATTEMPTS=3).
if RETRY_BACKOFF_SECONDS="0,0" run_deploy "${TEST_ROOT}/case_retry" >/dev/null 2>&1; then
  fail "attempt 3 should fail"
fi
assert_eq "3" "$(grep -c '^build actor-challenge-test web ' "${TEST_ROOT}/case_retry/docker-state/commands.log")" "attempt 3 ran build"

# Attempt 4 without --retry must NOT run even with 0s backoff!
RETRY_BACKOFF_SECONDS="0,0" run_deploy "${TEST_ROOT}/case_retry" >/dev/null 2>&1
assert_eq "3" "$(grep -c '^build actor-challenge-test web ' "${TEST_ROOT}/case_retry/docker-state/commands.log")" "attempt 4 suppressed after 3 failures"

# --retry forces immediate retry on the same commit.
rm -f "${TEST_ROOT}/case_retry/docker-state/fail_build_svc"
run_deploy "${TEST_ROOT}/case_retry" --retry >/dev/null
assert_eq "${v2_retry}" "$(git -C "${TEST_ROOT}/case_retry/work" rev-parse HEAD)" "--retry succeeded on previously exhausted commit"

# Exhaust a new commit v3, then push v4 and verify v4 runs immediately without waiting.
v3_exhaust="$(push_remote_commit "${TEST_ROOT}/case_retry" "v3 exhaust" '
  echo "web v3 fail" >> frontend/src/App.tsx
')"
printf 'web\n' > "${TEST_ROOT}/case_retry/docker-state/fail_build_svc"
RETRY_BACKOFF_SECONDS="0,0" run_deploy "${TEST_ROOT}/case_retry" >/dev/null 2>&1 || true
RETRY_BACKOFF_SECONDS="0,0" run_deploy "${TEST_ROOT}/case_retry" >/dev/null 2>&1 || true
RETRY_BACKOFF_SECONDS="0,0" run_deploy "${TEST_ROOT}/case_retry" >/dev/null 2>&1 || true
assert_file_contains "${TEST_ROOT}/case_retry/status/deploy-status.json" "\"lastAttemptedCommit\": \"${v3_exhaust}\"" "v3 exhausted"

rm -f "${TEST_ROOT}/case_retry/docker-state/fail_build_svc"
v4_fresh="$(push_remote_commit "${TEST_ROOT}/case_retry" "v4 fresh commit" '
  echo "web v4 ok" >> frontend/src/App.tsx
')"
RETRY_BACKOFF_SECONDS="600,1200" run_deploy "${TEST_ROOT}/case_retry" >/dev/null
assert_eq "${v4_fresh}" "$(git -C "${TEST_ROOT}/case_retry/work" rev-parse HEAD)" "new commit bypasses prior commit backoff and deploys immediately"
pass "retry backoff, max 3 attempts, fetch-error exclusion, --retry, and new-commit reset"

# ---------------------------------------------------------------------------
# 13. Dirty tracked file & non-fast-forward rejection
# ---------------------------------------------------------------------------
setup_fixture "case_git_guards"
v2_guard="$(push_remote_commit "${TEST_ROOT}/case_git_guards" "v2 normal" '
  echo "web v2" >> frontend/src/App.tsx
')"
echo "local edit" >> "${TEST_ROOT}/case_git_guards/work/README_tracked"
git -C "${TEST_ROOT}/case_git_guards/work" add README_tracked
git -C "${TEST_ROOT}/case_git_guards/work" commit --quiet -m "local commit"
# Modify tracked file first.
echo "dirty" >> "${TEST_ROOT}/case_git_guards/work/docs/deployment.md"
if run_deploy "${TEST_ROOT}/case_git_guards" >/dev/null 2>&1; then
  fail "expected dirty tracked file to be rejected"
fi
git -C "${TEST_ROOT}/case_git_guards/work" checkout -- docs/deployment.md

# Now working tree is clean, but local commit makes origin/main non-fast-forward.
if run_deploy "${TEST_ROOT}/case_git_guards" --retry >/dev/null 2>&1; then
  fail "expected non-fast-forward history to be rejected"
fi
assert_file_contains "${TEST_ROOT}/case_git_guards/status/deploy-status.json" "\"lastAttemptedCommit\": \"${v2_guard}\"" "non-ff failure recorded"
pass "dirty tracked files and non-fast-forward history rejected"

# ---------------------------------------------------------------------------
# 14. Scoped image/cache cleanup & misconfiguration isolation guard
# ---------------------------------------------------------------------------
setup_fixture "case_cleanup"
# Add another project's image and an old unused tag of this project.
{
  printf 'other-project-web:v1\tsha256:other_proj_img\n'
  printf 'postgres:16-alpine\tsha256:pg_img\n'
  printf 'actor-challenge-test-web:ancient_old_tag\tsha256:ancient_img\n'
} >> "${TEST_ROOT}/case_cleanup/docker-state/images.tsv"

push_remote_commit "${TEST_ROOT}/case_cleanup" "v2 deploy" 'echo "web v2" >> frontend/src/App.tsx' >/dev/null
run_deploy "${TEST_ROOT}/case_cleanup" >/dev/null
v2_kept_tag="$(grep '^WEB_IMAGE_TAG=' "${TEST_ROOT}/case_cleanup/work/deploy/.env" | cut -d= -f2)"
push_remote_commit "${TEST_ROOT}/case_cleanup" "v3 deploy" 'echo "web v3" >> frontend/src/App.tsx' >/dev/null
run_deploy "${TEST_ROOT}/case_cleanup" >/dev/null
v3_kept_tag="$(grep '^WEB_IMAGE_TAG=' "${TEST_ROOT}/case_cleanup/work/deploy/.env" | cut -d= -f2)"

assert_file_not_contains "${TEST_ROOT}/case_cleanup/docker-state/images.tsv" "ancient_old_tag" "old unused project image was pruned"
assert_file_contains "${TEST_ROOT}/case_cleanup/docker-state/images.tsv" "actor-challenge-test-web:${v3_kept_tag}" "currently running project image is kept"
assert_file_contains "${TEST_ROOT}/case_cleanup/docker-state/images.tsv" "actor-challenge-test-web:${v2_kept_tag}" "previous rollback project image is kept"
assert_file_contains "${TEST_ROOT}/case_cleanup/docker-state/images.tsv" "other-project-web:v1" "other project image untouched"
assert_file_contains "${TEST_ROOT}/case_cleanup/docker-state/images.tsv" "postgres:16-alpine" "base db image untouched"
assert_file_contains "${TEST_ROOT}/case_cleanup/docker-state/commands.log" "builder prune" "build cache pruned"
assert_file_not_contains "${TEST_ROOT}/case_cleanup/docker-state/commands.log" "FORBIDDEN_CMD" "never called down -v or volume prune"

# Misconfiguration guard: pointing a second repo at the same STATE_DIR must abort.
setup_fixture "case_wrong_repo"
if MOCK_DOCKER_STATE="${TEST_ROOT}/case_cleanup/docker-state" \
  REPO_DIR="${TEST_ROOT}/case_wrong_repo/work" \
  ENV_FILE="${TEST_ROOT}/case_wrong_repo/work/deploy/.env" \
  STATE_DIR="${TEST_ROOT}/case_cleanup/state" \
  "${AUTO_DEPLOY}" >/dev/null 2>&1; then
  fail "expected STATE_DIR binding mismatch to abort"
fi

# Misconfiguration guard: fresh STATE_DIR with same COMPOSE_PROJECT_NAME colliding with running prod working_dir must abort.
if MOCK_DOCKER_STATE="${TEST_ROOT}/case_cleanup/docker-state" \
  REPO_DIR="${TEST_ROOT}/case_wrong_repo/work" \
  ENV_FILE="${TEST_ROOT}/case_wrong_repo/work/deploy/.env" \
  STATE_DIR="${TEST_ROOT}/case_wrong_repo/fresh-state" \
  "${AUTO_DEPLOY}" >/dev/null 2>&1; then
  fail "expected Docker project working_dir collision to abort"
fi
pass "scoped cleanup and production isolation guards"

# ---------------------------------------------------------------------------
# 15. --apply-env success: restarts only changed service, no git/build/backup
# ---------------------------------------------------------------------------
setup_fixture "case_apply_env"
v2_ae="$(push_remote_commit "${TEST_ROOT}/case_apply_env" "v2 baseline" '
  echo "web v2" >> frontend/src/App.tsx
  echo "api v2" >> backend/src/server.ts
')"
run_deploy "${TEST_ROOT}/case_apply_env" >/dev/null
# Push a v3 commit remotely to prove --apply-env does NOT advance commit or pull.
v3_unpulled="$(push_remote_commit "${TEST_ROOT}/case_apply_env" "v3 remote unpulled" '
  echo "web v3" >> frontend/src/App.tsx
')"

prev_web_cid="$(awk -F'\t' '$3 == "web" { print $1 }' "${TEST_ROOT}/case_apply_env/docker-state/containers.tsv")"
prev_api_cid="$(awk -F'\t' '$3 == "api" { print $1 }' "${TEST_ROOT}/case_apply_env/docker-state/containers.tsv")"

# Edit ONLY api-facing env setting in deploy/.env.
awk '{ if ($0 ~ /^DAILY_SCORING_LIMIT=/) print "DAILY_SCORING_LIMIT=777"; else print }' \
  "${TEST_ROOT}/case_apply_env/work/deploy/.env" > "${TEST_ROOT}/case_apply_env/work/deploy/.env.tmp"
printf 'HUMAN_CUSTOM_OPTION=keep_this_value\n' >> "${TEST_ROOT}/case_apply_env/work/deploy/.env.tmp"
chmod 600 "${TEST_ROOT}/case_apply_env/work/deploy/.env.tmp"
mv "${TEST_ROOT}/case_apply_env/work/deploy/.env.tmp" "${TEST_ROOT}/case_apply_env/work/deploy/.env"

: > "${TEST_ROOT}/case_apply_env/docker-state/commands.log"
run_deploy "${TEST_ROOT}/case_apply_env" --apply-env >/dev/null

assert_eq "${v2_ae}" "$(git -C "${TEST_ROOT}/case_apply_env/work" rev-parse HEAD)" "--apply-env keeps current commit"
assert_file_not_matches "${TEST_ROOT}/case_apply_env/docker-state/commands.log" '^build ' "--apply-env must not build images"
assert_file_not_contains "${TEST_ROOT}/case_apply_env/docker-state/commands.log" "exec_backup" "--apply-env must not run backup"
assert_file_contains "${TEST_ROOT}/case_apply_env/docker-state/commands.log" "up actor-challenge-test" "--apply-env runs compose up"
new_web_cid="$(awk -F'\t' '$3 == "web" { print $1 }' "${TEST_ROOT}/case_apply_env/docker-state/containers.tsv")"
new_api_cid="$(awk -F'\t' '$3 == "api" { print $1 }' "${TEST_ROOT}/case_apply_env/docker-state/containers.tsv")"
assert_eq "${prev_web_cid}" "${new_web_cid}" "--apply-env leaves unchanged web container untouched"
[ "${new_api_cid}" != "${prev_api_cid}" ] || fail "--apply-env should restart api when api env changed"
assert_eq "777" "$(cat "${TEST_ROOT}/case_apply_env/docker-state/live_api_limit.actor-challenge-test")" "api received updated env value"
assert_eq "600" "$(file_mode "${TEST_ROOT}/case_apply_env/work/deploy/.env")" ".env keeps 600 mode after --apply-env"
assert_eq "600" "$(file_mode "${TEST_ROOT}/case_apply_env/state/last-good.env")" "last-good.env keeps 600 mode"
pass "--apply-env restarts only affected service with current commit and images"

# ---------------------------------------------------------------------------
# 16. --apply-env failure rollback (runtime health & config error) preserves user edits (mode 600)
# ---------------------------------------------------------------------------
good_env_snap="${TEST_ROOT}/case_apply_env/good.env"
cp "${TEST_ROOT}/case_apply_env/work/deploy/.env" "${good_env_snap}"

# Case 16a: runtime health failure during --apply-env.
awk '{ if ($0 ~ /^DAILY_SCORING_LIMIT=/) print "DAILY_SCORING_LIMIT=broken_runtime"; else print }' \
  "${TEST_ROOT}/case_apply_env/work/deploy/.env" > "${TEST_ROOT}/case_apply_env/work/deploy/.env.tmp"
printf 'USER_BROKEN_EDIT_MARKER=runtime_case\n' >> "${TEST_ROOT}/case_apply_env/work/deploy/.env.tmp"
chmod 600 "${TEST_ROOT}/case_apply_env/work/deploy/.env.tmp"
mv "${TEST_ROOT}/case_apply_env/work/deploy/.env.tmp" "${TEST_ROOT}/case_apply_env/work/deploy/.env"

if run_deploy "${TEST_ROOT}/case_apply_env" --apply-env >/dev/null 2>"${TEST_ROOT}/case_apply_env/apply_err.log"; then
  fail "expected --apply-env with broken runtime env to fail"
fi

cmp -s "${good_env_snap}" "${TEST_ROOT}/case_apply_env/work/deploy/.env" || fail "--apply-env did not restore last known-good .env on health failure"
assert_eq "600" "$(file_mode "${TEST_ROOT}/case_apply_env/work/deploy/.env")" "restored .env keeps 600 mode"
assert_eq "777" "$(cat "${TEST_ROOT}/case_apply_env/docker-state/live_api_limit.actor-challenge-test")" "api rolled back to known-good env value"
preserved_runtime="$(find "${TEST_ROOT}/case_apply_env/work/deploy" -maxdepth 1 -name '.env.failed.*' | head -n 1)"
[ -n "${preserved_runtime}" ] || fail "user's edited .env was not preserved on --apply-env failure"
assert_eq "600" "$(file_mode "${preserved_runtime}")" "preserved failed .env has mode 600"
assert_file_contains "${preserved_runtime}" "USER_BROKEN_EDIT_MARKER=runtime_case" "preserved failed .env retains user's exact edits"
assert_file_contains "${preserved_runtime}" "DAILY_SCORING_LIMIT=broken_runtime" "preserved failed .env retains failed value"
assert_eq "" "$(git -C "${TEST_ROOT}/case_apply_env/work" status --porcelain)" "preserved .env.failed.* is gitignored and leaves repo clean"

# Case 16b: invalid compose config / env error during --apply-env (must not overwrite previous failed copy).
printf 'INVALID_ENV_VALUE=1\nUSER_BROKEN_EDIT_MARKER=config_case\n' >> "${TEST_ROOT}/case_apply_env/work/deploy/.env"
if run_deploy "${TEST_ROOT}/case_apply_env" --apply-env >/dev/null 2>&1; then
  fail "expected --apply-env with invalid env config to fail"
fi
cmp -s "${good_env_snap}" "${TEST_ROOT}/case_apply_env/work/deploy/.env" || fail "--apply-env did not restore last known-good .env on config failure"
preserved_count="$(find "${TEST_ROOT}/case_apply_env/work/deploy" -maxdepth 1 -name '.env.failed.*' | wc -l | tr -d '[:space:]')"
assert_eq "2" "${preserved_count}" "second failed --apply-env preserves a distinct mode-600 file"
pass "--apply-env rolls back on failure and preserves user edits in mode-600 file"

# ---------------------------------------------------------------------------
# 17. Normal auto-deploy preserves human-edited .env values across tag updates
# ---------------------------------------------------------------------------
run_deploy "${TEST_ROOT}/case_apply_env" >/dev/null
assert_eq "${v3_unpulled}" "$(git -C "${TEST_ROOT}/case_apply_env/work" rev-parse HEAD)" "normal deploy advanced to v3"
assert_file_contains "${TEST_ROOT}/case_apply_env/work/deploy/.env" "DAILY_SCORING_LIMIT=777" "normal deploy preserved human-edited DAILY_SCORING_LIMIT"
assert_file_contains "${TEST_ROOT}/case_apply_env/work/deploy/.env" "HUMAN_CUSTOM_OPTION=keep_this_value" "normal deploy preserved custom human env var"
assert_file_contains "${TEST_ROOT}/case_apply_env/state/last-good.env" "HUMAN_CUSTOM_OPTION=keep_this_value" "last-good.env updated with human env var and new tags"
assert_eq "600" "$(file_mode "${TEST_ROOT}/case_apply_env/work/deploy/.env")" ".env keeps 600 mode after normal deploy"
pass "normal auto-deploy preserves human-edited values in deploy/.env"

# ---------------------------------------------------------------------------
# 18. --apply-env shares the same flock lock as normal auto-deploy
# ---------------------------------------------------------------------------
push_remote_commit "${TEST_ROOT}/case_apply_env" "v4 slow build for lock test" '
  echo "web v4" >> frontend/src/App.tsx
' >/dev/null
printf '2\n' > "${TEST_ROOT}/case_apply_env/docker-state/build_sleep"
run_deploy "${TEST_ROOT}/case_apply_env" >/dev/null &
lock_pid=$!
sleep 0.5
if run_deploy "${TEST_ROOT}/case_apply_env" --apply-env >/dev/null 2>&1; then
  wait "${lock_pid}" || true
  fail "expected --apply-env to fail while normal deploy holds the shared lock"
fi
wait "${lock_pid}"
rm -f "${TEST_ROOT}/case_apply_env/docker-state/build_sleep"
pass "--apply-env respects shared flock lock with normal auto-deploy"

printf '\nAll %d test groups passed.\n' "${PASS_COUNT}"
