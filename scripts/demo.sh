#!/usr/bin/env bash
set -euo pipefail

# Bank Reconciliation System — End-to-End Local Demo (docs/instruction.md §10.3, §13)
# Demonstrates:
#   1. Health readiness checks (identity-service & import-service)
#   2. OAuth2 client credentials token issuance (POST /oauth/token)
#   3. Streaming upload with Idempotency-Key (POST /v1/imports -> 202 QUEUED)
#   4. Idempotent replay with same Idempotency-Key (POST /v1/imports -> 200 Idempotent-Replayed: true)
#   5. Status polling until COMPLETED_WITH_ERRORS (GET /v1/imports/{id})
#   6. Paged JSON error report (GET /v1/imports/{id}/errors)
#   7. Streamed CSV error report with formula-injection guard (GET /v1/imports/{id}/errors?format=csv)
#   8. Duplicate file detection (POST /v1/imports -> 201 AWAITING_CONFIRMATION)
#   9. Duplicate confirmation & completion (POST /v1/imports/{dupId}/confirm -> 202)
#  10. Duplicate upload & cancellation (POST /v1/imports/{cancelId}/cancel -> 200 CANCELLED)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
FIXTURE_CSV="${SCRIPT_DIR}/fixtures/demo-transactions.csv"

for bin in curl jq; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "ERROR: '$bin' is required to run scripts/demo.sh" >&2
    exit 1
  fi
done

if [[ -f "${REPO_ROOT}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${REPO_ROOT}/.env"
  set +a
fi

IDENTITY_URL="${IDENTITY_URL:-http://127.0.0.1:${IDENTITY_SERVICE_PORT:-3001}}"
IMPORT_URL="${IMPORT_URL:-http://127.0.0.1:${IMPORT_SERVICE_PORT:-3002}}"
CLIENT_ID="${DEMO_CLIENT_ID:-demo-client}"
CLIENT_SECRET="${DEMO_CLIENT_SECRET:-demo-secret-change-me}"

RUN_ID="$(date +%s)-$$"
TMP_DIR="$(mktemp -d)"
TMP_CSV="${TMP_DIR}/demo-${RUN_ID}.csv"
HDR_FILE="${TMP_DIR}/headers.txt"
BODY_FILE="${TMP_DIR}/body.txt"
trap 'rm -rf "${TMP_DIR}"' EXIT

# Make the sample checksum unique to this demo invocation so repeated demo runs
# cleanly demonstrate fresh import -> idempotent replay -> duplicate warning.
sed "2s/Payroll deposit batch A/Payroll deposit batch ${RUN_ID}/" "${FIXTURE_CSV}" > "${TMP_CSV}"

gen_uuid() {
  if command -v uuidgen >/dev/null 2>&1; then
    uuidgen | tr '[:upper:]' '[:lower:]'
  else
    node -e "console.log(crypto.randomUUID())"
  fi
}

step() {
  echo ""
  echo "========================================================================"
  echo "STEP $1"
  echo "========================================================================"
}

wait_ready() {
  local name="$1"
  local url="$2"
  local attempts=0
  until curl -fsS "${url}/health/ready" >/dev/null 2>&1; do
    attempts=$((attempts + 1))
    if [[ "$attempts" -ge 30 ]]; then
      echo "ERROR: ${name} did not become ready at ${url}/health/ready" >&2
      exit 1
    fi
    sleep 1
  done
  echo "[OK] ${name} ready at ${url}/health/ready"
}

poll_terminal() {
  local job_id="$1"
  local token="$2"
  local attempts=0
  local status=""
  while [[ "$attempts" -lt 60 ]]; do
    local resp
    resp="$(curl -fsS -H "Authorization: Bearer ${token}" "${IMPORT_URL}/v1/imports/${job_id}")"
    status="$(echo "${resp}" | jq -r '.status')"
    if [[ "$status" == "COMPLETED" || "$status" == "COMPLETED_WITH_ERRORS" || "$status" == "FAILED" ]]; then
      echo "${resp}" | jq .
      return 0
    fi
    attempts=$((attempts + 1))
    sleep 0.5
  done
  echo "ERROR: job ${job_id} did not reach a terminal status (last=${status})" >&2
  exit 1
}

step "1: Verify Services Ready"
wait_ready "identity-service" "${IDENTITY_URL}"
wait_ready "import-service" "${IMPORT_URL}"

step "2: Issue OAuth2 Access Token (POST /oauth/token)"
echo "> POST ${IDENTITY_URL}/oauth/token (client_id=${CLIENT_ID}, grant_type=client_credentials)"
TOKEN_RESP="$(curl -fsS -X POST "${IDENTITY_URL}/oauth/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=client_credentials&client_id=${CLIENT_ID}&client_secret=${CLIENT_SECRET}&scope=imports:write%20imports:read")"
echo "${TOKEN_RESP}" | jq '{token_type, expires_in, scope, access_token_preview: (.access_token[0:24] + "...")}'
ACCESS_TOKEN="$(echo "${TOKEN_RESP}" | jq -r '.access_token')"

IDEM_KEY="$(gen_uuid)"
step "3: Upload Sample CSV with Idempotency-Key (POST /v1/imports)"
echo "> POST ${IMPORT_URL}/v1/imports  Idempotency-Key: ${IDEM_KEY}  file=${TMP_CSV}"
HTTP_CODE="$(curl -sS -D "${HDR_FILE}" -o "${BODY_FILE}" -w '%{http_code}' \
  -X POST "${IMPORT_URL}/v1/imports" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Idempotency-Key: ${IDEM_KEY}" \
  -F "file=@${TMP_CSV};type=text/csv")"
echo "< HTTP ${HTTP_CODE}"
jq . "${BODY_FILE}"
[[ "${HTTP_CODE}" == "202" ]] || { echo "ERROR: expected HTTP 202, got ${HTTP_CODE}" >&2; exit 1; }
JOB_ID="$(jq -r '.jobId' "${BODY_FILE}")"

step "4: Replay Same Upload with Same Idempotency-Key (Expect 200 + Idempotent-Replayed: true)"
echo "> POST ${IMPORT_URL}/v1/imports  Idempotency-Key: ${IDEM_KEY} (replay)"
HTTP_CODE="$(curl -sS -D "${HDR_FILE}" -o "${BODY_FILE}" -w '%{http_code}' \
  -X POST "${IMPORT_URL}/v1/imports" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Idempotency-Key: ${IDEM_KEY}" \
  -F "file=@${TMP_CSV};type=text/csv")"
echo "< HTTP ${HTTP_CODE}"
grep -i '^idempotent-replayed:' "${HDR_FILE}" || { echo "ERROR: missing Idempotent-Replayed header" >&2; exit 1; }
jq . "${BODY_FILE}"
[[ "${HTTP_CODE}" == "200" ]] || { echo "ERROR: expected HTTP 200 on replay, got ${HTTP_CODE}" >&2; exit 1; }
REPLAY_JOB_ID="$(jq -r '.jobId' "${BODY_FILE}")"
[[ "${REPLAY_JOB_ID}" == "${JOB_ID}" ]] || { echo "ERROR: replay jobId mismatch" >&2; exit 1; }

step "5: Poll Job Status (GET /v1/imports/${JOB_ID})"
echo "> GET ${IMPORT_URL}/v1/imports/${JOB_ID}"
STATUS_JSON="$(poll_terminal "${JOB_ID}" "${ACCESS_TOKEN}")"
echo "${STATUS_JSON}"
JOB_STATUS="$(echo "${STATUS_JSON}" | jq -r '.status')"
VALID_ROWS="$(echo "${STATUS_JSON}" | jq -r '.validRows')"
INVALID_ROWS="$(echo "${STATUS_JSON}" | jq -r '.invalidRows')"
[[ "${JOB_STATUS}" == "COMPLETED_WITH_ERRORS" && "${VALID_ROWS}" == "7" && "${INVALID_ROWS}" == "3" ]] || {
  echo "ERROR: expected COMPLETED_WITH_ERRORS (7 valid, 3 invalid), got ${JOB_STATUS} (${VALID_ROWS}/${INVALID_ROWS})" >&2
  exit 1
}

step "6: Fetch Paged JSON Error Report (GET /v1/imports/${JOB_ID}/errors)"
echo "> GET ${IMPORT_URL}/v1/imports/${JOB_ID}/errors?limit=10"
curl -fsS -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  "${IMPORT_URL}/v1/imports/${JOB_ID}/errors?limit=10" | jq .

step "7: Download Streamed CSV Error Report (GET /v1/imports/${JOB_ID}/errors?format=csv)"
echo "> GET ${IMPORT_URL}/v1/imports/${JOB_ID}/errors?format=csv"
CSV_REPORT="$(curl -fsS -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  "${IMPORT_URL}/v1/imports/${JOB_ID}/errors?format=csv")"
echo "${CSV_REPORT}"
echo "${CSV_REPORT}" | grep -q "'=SUM(A1:A2)" || {
  echo "ERROR: expected formula-injection guard prefix on '=SUM(A1:A2)" >&2
  exit 1
}
echo "${CSV_REPORT}" | grep -q "+10.000" || {
  echo "ERROR: expected raw '+10.000' amount sign preserved in CSV report" >&2
  exit 1
}

step "8: Re-upload Identical File (Expect 201 AWAITING_CONFIRMATION)"
DUP_KEY="$(gen_uuid)"
echo "> POST ${IMPORT_URL}/v1/imports  Idempotency-Key: ${DUP_KEY} (duplicate file)"
HTTP_CODE="$(curl -sS -D "${HDR_FILE}" -o "${BODY_FILE}" -w '%{http_code}' \
  -X POST "${IMPORT_URL}/v1/imports" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Idempotency-Key: ${DUP_KEY}" \
  -F "file=@${TMP_CSV};type=text/csv")"
echo "< HTTP ${HTTP_CODE}"
jq . "${BODY_FILE}"
[[ "${HTTP_CODE}" == "201" ]] || { echo "ERROR: expected HTTP 201 for duplicate, got ${HTTP_CODE}" >&2; exit 1; }
DUP_JOB_ID="$(jq -r '.jobId' "${BODY_FILE}")"

step "9: Confirm Duplicate Import (POST /v1/imports/${DUP_JOB_ID}/confirm)"
echo "> POST ${IMPORT_URL}/v1/imports/${DUP_JOB_ID}/confirm"
HTTP_CODE="$(curl -sS -o "${BODY_FILE}" -w '%{http_code}' \
  -X POST "${IMPORT_URL}/v1/imports/${DUP_JOB_ID}/confirm" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}")"
echo "< HTTP ${HTTP_CODE}"
jq . "${BODY_FILE}"
[[ "${HTTP_CODE}" == "202" ]] || { echo "ERROR: expected HTTP 202 on confirm, got ${HTTP_CODE}" >&2; exit 1; }
echo "> Polling confirmed job ${DUP_JOB_ID}..."
poll_terminal "${DUP_JOB_ID}" "${ACCESS_TOKEN}" >/dev/null
echo "[OK] Confirmed duplicate job ${DUP_JOB_ID} completed cleanly"

step "10: Re-upload & Cancel Duplicate (POST /v1/imports/{id}/cancel)"
CANCEL_KEY="$(gen_uuid)"
HTTP_CODE="$(curl -sS -o "${BODY_FILE}" -w '%{http_code}' \
  -X POST "${IMPORT_URL}/v1/imports" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}" \
  -H "Idempotency-Key: ${CANCEL_KEY}" \
  -F "file=@${TMP_CSV};type=text/csv")"
[[ "${HTTP_CODE}" == "201" ]] || { echo "ERROR: expected HTTP 201 before cancel, got ${HTTP_CODE}" >&2; exit 1; }
CANCEL_JOB_ID="$(jq -r '.jobId' "${BODY_FILE}")"
echo "> POST ${IMPORT_URL}/v1/imports/${CANCEL_JOB_ID}/cancel"
HTTP_CODE="$(curl -sS -o "${BODY_FILE}" -w '%{http_code}' \
  -X POST "${IMPORT_URL}/v1/imports/${CANCEL_JOB_ID}/cancel" \
  -H "Authorization: Bearer ${ACCESS_TOKEN}")"
echo "< HTTP ${HTTP_CODE}"
jq . "${BODY_FILE}"
[[ "${HTTP_CODE}" == "200" ]] || { echo "ERROR: expected HTTP 200 on cancel, got ${HTTP_CODE}" >&2; exit 1; }
[[ "$(jq -r '.status' "${BODY_FILE}")" == "CANCELLED" ]] || { echo "ERROR: expected CANCELLED status" >&2; exit 1; }

echo ""
echo "========================================================================"
echo "ALL DEMO STEPS PASSED!"
echo "  First Job ID     : ${JOB_ID} (7 valid, 3 invalid)"
echo "  Confirmed Dup ID : ${DUP_JOB_ID} (7 valid, 3 invalid)"
echo "  Cancelled Dup ID : ${CANCEL_JOB_ID} (CANCELLED)"
echo "========================================================================"
