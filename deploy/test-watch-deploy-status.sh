#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd -P)"
WATCHER="${SCRIPT_DIR}/watch-deploy-status.sh"
WORKFLOW="${REPO_ROOT}/.github/workflows/deploy-status.yml"

find_python3() {
  if [ -x /usr/bin/python3 ] && /usr/bin/python3 -c 'import http.server' >/dev/null 2>&1; then
    printf '/usr/bin/python3\n'
  elif command -v python3 >/dev/null 2>&1 && python3 -c 'import http.server' >/dev/null 2>&1; then
    command -v python3
  else
    echo "Error: working python3 with http.server is required for mock HTTP tests." >&2
    exit 1
  fi
}

PY3_BIN="$(find_python3)"

TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/watch-deploy-status-test.XXXXXX")"
SERVER_PID=""
cleanup() {
  if [ -n "${SERVER_PID}" ] && kill -0 "${SERVER_PID}" 2>/dev/null; then
    kill "${SERVER_PID}" 2>/dev/null || true
    wait "${SERVER_PID}" 2>/dev/null || true
  fi
  rm -rf "${TEST_ROOT}"
}
trap cleanup EXIT

PASS_COUNT=0

pass() {
  PASS_COUNT="$((PASS_COUNT + 1))"
  printf 'PASS: %s\n' "$1"
}

fail() {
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

assert_contains() {
  local file="$1"
  local needle="$2"
  local msg="$3"
  if ! grep -Fq "${needle}" "${file}"; then
    fail "${msg} (missing '${needle}' in ${file})"
  fi
}

assert_not_contains() {
  local file="$1"
  local needle="$2"
  local msg="$3"
  if grep -Fq "${needle}" "${file}" 2>/dev/null; then
    fail "${msg} (unexpected '${needle}' in ${file})"
  fi
}

# Start a programmable local mock HTTP server serving /deploy-status.json from a JSONL queue file.
QUEUE_FILE="${TEST_ROOT}/responses.jsonl"
PORT_FILE="${TEST_ROOT}/server.port"
touch "${QUEUE_FILE}"

cat > "${TEST_ROOT}/mock_server.py" <<'PY'
import http.server
import json
import os
import socketserver
import sys

queue_path = sys.argv[1]
port_path = sys.argv[2]

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def do_GET(self):
        if self.path != "/deploy-status.json":
            self.send_response(404)
            self.end_headers()
            self.wfile.write(b"404 Not Found")
            return

        with open(queue_path, "r", encoding="utf-8") as f:
            lines = [line.strip() for line in f if line.strip()]

        if not lines:
            self.send_response(404)
            self.end_headers()
            self.wfile.write(b"404 Not Found")
            return

        item = json.loads(lines[0])
        if len(lines) > 1:
            with open(queue_path, "w", encoding="utf-8") as f:
                for rest in lines[1:]:
                    f.write(rest + "\n")

        code = int(item.get("code", 200))
        body = item.get("body", "")
        if not isinstance(body, str):
            body = json.dumps(body)
        encoded = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

class Server(socketserver.TCPServer):
    allow_reuse_address = True

with Server(("127.0.0.1", 0), Handler) as httpd:
    port = httpd.server_address[1]
    with open(port_path, "w", encoding="utf-8") as f:
        f.write(str(port) + "\n")
    httpd.serve_forever()
PY

"${PY3_BIN}" "${TEST_ROOT}/mock_server.py" "${QUEUE_FILE}" "${PORT_FILE}" &
SERVER_PID=$!

for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  [ -s "${PORT_FILE}" ] && break
  sleep 0.1
done
[ -s "${PORT_FILE}" ] || fail "mock HTTP server failed to start"
MOCK_PORT="$(cat "${PORT_FILE}")"
MOCK_URL="http://127.0.0.1:${MOCK_PORT}/deploy-status.json"

set_queue() {
  cat > "${QUEUE_FILE}"
}

# Create a temporary remote + clone git repo with commits P -> T (and later descendant D).
setup_git_fixture() {
  local name="$1"
  local base="${TEST_ROOT}/${name}"
  mkdir -p "${base}/remote.git" "${base}/pusher" "${base}/runner"

  git init --bare --quiet -b main "${base}/remote.git" 2>/dev/null || {
    git init --bare --quiet "${base}/remote.git"
    git --git-dir="${base}/remote.git" symbolic-ref HEAD refs/heads/main
  }

  git clone --quiet "${base}/remote.git" "${base}/pusher"
  git -C "${base}/pusher" config user.email "test@example.invalid"
  git -C "${base}/pusher" config user.name "Test"
  git -C "${base}/pusher" checkout -B main >/dev/null 2>&1

  echo "p" > "${base}/pusher/app.txt"
  git -C "${base}/pusher" add app.txt
  git -C "${base}/pusher" commit --quiet -m "commit P"
  COMMIT_P="$(git -C "${base}/pusher" rev-parse HEAD)"

  echo "t" >> "${base}/pusher/app.txt"
  git -C "${base}/pusher" add app.txt
  git -C "${base}/pusher" commit --quiet -m "commit T"
  COMMIT_T="$(git -C "${base}/pusher" rev-parse HEAD)"
  git -C "${base}/pusher" push --quiet -u origin main

  # Runner clone starts at commit T (before any future descendant D is pushed).
  git clone --quiet "${base}/remote.git" "${base}/runner"
}

push_descendant_commit() {
  local base="$1"
  echo "d" >> "${base}/pusher/app.txt"
  git -C "${base}/pusher" add app.txt
  git -C "${base}/pusher" commit --quiet -m "commit D descendant"
  git -C "${base}/pusher" push --quiet origin main
  git -C "${base}/pusher" rev-parse HEAD
}

run_phase() {
  local base="$1"
  local phase="$2"
  local state_file="$3"
  local timeout_sec="${4:-5}"
  STATUS_URL="${MOCK_URL}" \
  APP_URL="https://actor-challenge.madcamp-kaist.org" \
  TARGET_COMMIT="${COMMIT_T}" \
  REPO_DIR="${base}/runner" \
  GIT_REMOTE="origin" \
  GIT_BRANCH="main" \
  POLL_INTERVAL_SECONDS="0.1" \
  TIMEOUT_SECONDS="${timeout_sec}" \
  STATE_FILE="${state_file}" \
  "${WATCHER}" --phase "${phase}"
}

TS="2027-01-01T08:00:00Z"

# ---------------------------------------------------------------------------
# 1. Static checks: bash -n, shellcheck, actionlint
# ---------------------------------------------------------------------------
bash -n "${WATCHER}"
bash -n "${SCRIPT_DIR}/test-watch-deploy-status.sh"
if command -v shellcheck >/dev/null 2>&1; then
  shellcheck "${WATCHER}" "${SCRIPT_DIR}/test-watch-deploy-status.sh"
fi
if command -v actionlint >/dev/null 2>&1; then
  actionlint "${WORKFLOW}"
fi
pass "static checks (bash -n, shellcheck, actionlint)"

# ---------------------------------------------------------------------------
# 2. Normal flow: old deployed -> building -> deploying -> deployed
# ---------------------------------------------------------------------------
setup_git_fixture "case_normal"
state="${TEST_ROOT}/case_normal/state.env"
summary="${TEST_ROOT}/case_normal/summary.md"
set_queue <<JSONL
{"code":200,"body":{"status":"deployed","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_P}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"building","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"building","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"deploying","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"deployed","deployedCommit":"${COMMIT_T}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
JSONL

run_phase "${TEST_ROOT}/case_normal" "wait-pickup" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_normal" "wait-build" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_normal" "wait-deploy" "${state}" >/dev/null
GITHUB_STEP_SUMMARY="${summary}" run_phase "${TEST_ROOT}/case_normal" "summary" "${state}"

assert_contains "${state}" "OUTCOME=deployed" "normal flow ends in deployed"
assert_contains "${summary}" "| 상태 | \`deployed\`" "summary shows deployed status"
assert_contains "${summary}" "${COMMIT_T}" "summary shows target commit"
assert_contains "${summary}" "https://actor-challenge.madcamp-kaist.org" "summary shows game URL"
assert_contains "${summary}" "${TS}" "summary shows timestamp"
pass "normal deployment flow across all 3 phases and summary"

# ---------------------------------------------------------------------------
# 3. Docs-only commit: skips building/deploying and transitions straight to deployed
# ---------------------------------------------------------------------------
setup_git_fixture "case_docs"
state="${TEST_ROOT}/case_docs/state.env"
set_queue <<JSONL
{"code":200,"body":{"status":"deployed","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_P}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"deployed","deployedCommit":"${COMMIT_T}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
JSONL

run_phase "${TEST_ROOT}/case_docs" "wait-pickup" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_docs" "wait-build" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_docs" "wait-deploy" "${state}" >/dev/null
assert_contains "${state}" "OUTCOME=deployed" "docs-only commit succeeds across all 3 phases"
pass "docs-only fast transition passes all 3 steps"

# ---------------------------------------------------------------------------
# 4. Build failure (status=failed): fails with clear message + Re-run hint
# ---------------------------------------------------------------------------
setup_git_fixture "case_build_fail"
state="${TEST_ROOT}/case_build_fail/state.env"
err="${TEST_ROOT}/case_build_fail/err.log"
summary="${TEST_ROOT}/case_build_fail/summary.md"
set_queue <<JSONL
{"code":200,"body":{"status":"building","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"failed","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
JSONL

run_phase "${TEST_ROOT}/case_build_fail" "wait-pickup" "${state}" >/dev/null
if run_phase "${TEST_ROOT}/case_build_fail" "wait-build" "${state}" >/dev/null 2>"${err}"; then
  fail "expected build failure to exit non-zero"
fi
GITHUB_STEP_SUMMARY="${summary}" run_phase "${TEST_ROOT}/case_build_fail" "summary" "${state}"

assert_contains "${state}" "OUTCOME=failed" "build failure records OUTCOME=failed"
assert_contains "${err}" "still serving" "failed message states previous version is still serving"
assert_contains "${err}" "Re-run" "failed message mentions Re-run after auto-retry"
assert_not_contains "${err}" "degraded" "failed message does not confuse with degraded"
assert_contains "${summary}" "기존 버전 유지" "summary distinguishes failed from degraded"
assert_contains "${summary}" "Re-run" "summary includes Re-run guidance"
pass "build failure reports failed (existing version serving) with Re-run guidance"

# ---------------------------------------------------------------------------
# 5. Degraded failure (status=degraded): distinct urgent error message
# ---------------------------------------------------------------------------
setup_git_fixture "case_degraded"
state="${TEST_ROOT}/case_degraded/state.env"
err="${TEST_ROOT}/case_degraded/err.log"
summary="${TEST_ROOT}/case_degraded/summary.md"
set_queue <<JSONL
{"code":200,"body":{"status":"building","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"deploying","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"degraded","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
JSONL

run_phase "${TEST_ROOT}/case_degraded" "wait-pickup" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_degraded" "wait-build" "${state}" >/dev/null
if run_phase "${TEST_ROOT}/case_degraded" "wait-deploy" "${state}" >/dev/null 2>"${err}"; then
  fail "expected degraded status to exit non-zero"
fi
GITHUB_STEP_SUMMARY="${summary}" run_phase "${TEST_ROOT}/case_degraded" "summary" "${state}"

assert_contains "${state}" "OUTCOME=degraded" "degraded records OUTCOME=degraded"
assert_contains "${err}" "degraded" "degraded error mentions degraded"
assert_contains "${err}" "rollback failed" "degraded error states rollback failed"
assert_contains "${summary}" "즉시 점검 필요" "summary highlights immediate inspection for degraded"
pass "degraded status reports distinct rollback-failed error"

# ---------------------------------------------------------------------------
# 6. Stale previous commit failure does NOT fail current commit
# ---------------------------------------------------------------------------
setup_git_fixture "case_stale_fail"
state="${TEST_ROOT}/case_stale_fail/state.env"
set_queue <<JSONL
{"code":200,"body":{"status":"failed","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_P}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"degraded","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_P}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"building","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"deploying","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"deployed","deployedCommit":"${COMMIT_T}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
JSONL

run_phase "${TEST_ROOT}/case_stale_fail" "wait-pickup" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_stale_fail" "wait-build" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_stale_fail" "wait-deploy" "${state}" >/dev/null
assert_contains "${state}" "OUTCOME=deployed" "stale previous failure ignored until current commit succeeds"
pass "stale failure from previous commit is ignored"

# ---------------------------------------------------------------------------
# 7. Descendant commit deployed (fetches remote main to verify ancestry)
# ---------------------------------------------------------------------------
setup_git_fixture "case_desc_ok"
COMMIT_D="$(push_descendant_commit "${TEST_ROOT}/case_desc_ok")"
state="${TEST_ROOT}/case_desc_ok/state.env"
summary="${TEST_ROOT}/case_desc_ok/summary.md"
# Confirm runner clone does NOT have COMMIT_D yet before script fetches remote main.
if git -C "${TEST_ROOT}/case_desc_ok/runner" cat-file -e "${COMMIT_D}^{commit}" 2>/dev/null; then
  fail "runner clone should not know descendant commit before fetch"
fi
set_queue <<JSONL
{"code":200,"body":{"status":"deployed","deployedCommit":"${COMMIT_D}","lastAttemptedCommit":"${COMMIT_D}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
JSONL

run_phase "${TEST_ROOT}/case_desc_ok" "wait-pickup" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_desc_ok" "wait-build" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_desc_ok" "wait-deploy" "${state}" >/dev/null
GITHUB_STEP_SUMMARY="${summary}" run_phase "${TEST_ROOT}/case_desc_ok" "summary" "${state}"

assert_contains "${state}" "OUTCOME=deployed_descendant" "descendant deployed recorded"
assert_contains "${summary}" "${COMMIT_D}" "summary lists descendant deployed commit"
pass "descendant commit deployed succeeds after fetching remote main"

# ---------------------------------------------------------------------------
# 8. Descendant commit failed (target commit skipped -> NOT failed)
# ---------------------------------------------------------------------------
setup_git_fixture "case_desc_fail"
COMMIT_D_FAIL="$(push_descendant_commit "${TEST_ROOT}/case_desc_fail")"
state="${TEST_ROOT}/case_desc_fail/state.env"
out="${TEST_ROOT}/case_desc_fail/out.log"
summary="${TEST_ROOT}/case_desc_fail/summary.md"
set_queue <<JSONL
{"code":200,"body":{"status":"failed","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_D_FAIL}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
JSONL

run_phase "${TEST_ROOT}/case_desc_fail" "wait-pickup" "${state}" >"${out}"
run_phase "${TEST_ROOT}/case_desc_fail" "wait-build" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_desc_fail" "wait-deploy" "${state}" >/dev/null
GITHUB_STEP_SUMMARY="${summary}" run_phase "${TEST_ROOT}/case_desc_fail" "summary" "${state}"

assert_contains "${state}" "OUTCOME=superseded" "descendant failure marks target commit as superseded (exit 0)"
assert_contains "${out}" "skipped" "stdout explains target commit was skipped"
assert_contains "${summary}" "건너뜀" "summary explains commit was skipped"
pass "descendant commit failure exits 0 as superseded without failing skipped commit"

# ---------------------------------------------------------------------------
# 9. 404, 502, malformed JSON, untrusted status/SHA -> recovers and succeeds
# ---------------------------------------------------------------------------
setup_git_fixture "case_404_recover"
state="${TEST_ROOT}/case_404_recover/state.env"
set_queue <<JSONL
{"code":404,"body":"404 Not Found"}
{"code":502,"body":"502 Bad Gateway"}
{"code":200,"body":"{not valid json"}
{"code":200,"body":{"status":"injected_value","deployedCommit":"${COMMIT_T}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"deployed","deployedCommit":"not-a-40-hex-sha","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"building","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
{"code":200,"body":{"status":"deployed","deployedCommit":"${COMMIT_T}","lastAttemptedCommit":"${COMMIT_T}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
JSONL

run_phase "${TEST_ROOT}/case_404_recover" "wait-pickup" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_404_recover" "wait-build" "${state}" >/dev/null
run_phase "${TEST_ROOT}/case_404_recover" "wait-deploy" "${state}" >/dev/null
assert_contains "${state}" "OUTCOME=deployed" "recovers cleanly after 404 and invalid JSON payloads"
pass "404, 502, malformed JSON, and invalid status/SHA treated as transient until valid deployed"

# ---------------------------------------------------------------------------
# 10. Timeout reports last observed status and VM timer check guidance
# ---------------------------------------------------------------------------
setup_git_fixture "case_timeout"
state="${TEST_ROOT}/case_timeout/state.env"
err="${TEST_ROOT}/case_timeout/err.log"
summary="${TEST_ROOT}/case_timeout/summary.md"
set_queue <<JSONL
{"code":200,"body":{"status":"deployed","deployedCommit":"${COMMIT_P}","lastAttemptedCommit":"${COMMIT_P}","updatedAt":"${TS}","lastDeployedAt":"${TS}"}}
JSONL

if run_phase "${TEST_ROOT}/case_timeout" "wait-pickup" "${state}" 1 >/dev/null 2>"${err}"; then
  fail "expected timeout to exit non-zero"
fi
GITHUB_STEP_SUMMARY="${summary}" run_phase "${TEST_ROOT}/case_timeout" "summary" "${state}"

assert_contains "${state}" "OUTCOME=timeout" "timeout records OUTCOME=timeout"
assert_contains "${err}" "actor-challenge-deploy.timer" "timeout instructs checking VM timer"
assert_contains "${err}" "Last observed status=deployed" "timeout reports last observed status"
assert_contains "${summary}" "제한 시간 초과" "summary reports timeout"

# Timeout when endpoint only returns 404.
state_404="${TEST_ROOT}/case_timeout/state_404.env"
err_404="${TEST_ROOT}/case_timeout/err_404.log"
set_queue <<JSONL
{"code":404,"body":"404 Not Found"}
JSONL
if run_phase "${TEST_ROOT}/case_timeout" "wait-pickup" "${state_404}" 1 >/dev/null 2>"${err_404}"; then
  fail "expected 404 timeout to exit non-zero"
fi
assert_contains "${err_404}" "without a valid status response" "404 timeout reports missing valid status"
assert_contains "${err_404}" "actor-challenge-deploy.timer" "404 timeout instructs checking VM timer"
pass "timeout fails with last observed status and VM timer guidance"

printf '\nAll %d watch-deploy-status test groups passed.\n' "${PASS_COUNT}"
