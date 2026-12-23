#!/usr/bin/env bash
set -euo pipefail

# Runs real 1,000,000-row CSV and 1,000,000-row XLSX benchmarks against the live
# Docker Compose stack and records exact measured wall time, throughput, and peak RSS.

source .env
IDENTITY_URL="http://127.0.0.1:${IDENTITY_SERVICE_PORT:-3001}"
IMPORT_URL="http://127.0.0.1:${IMPORT_SERVICE_PORT:-3002}"
LOG_DIR="history/20261223-p4-verification-delivery/logs"
mkdir -p "${LOG_DIR}" samples

get_token() {
  curl -fsS -X POST "${IDENTITY_URL}/oauth/token" \
    -H "Content-Type: application/x-www-form-urlencoded" \
    -d "grant_type=client_credentials&client_id=${DEMO_CLIENT_ID:-demo-client}&client_secret=${DEMO_CLIENT_SECRET:-demo-secret-change-me}&scope=imports:write%20imports:read" \
    | jq -r '.access_token'
}

run_one_benchmark() {
  local label="$1"
  local file="$2"
  local mime="$3"
  local stats_file="${LOG_DIR}/bench-stats-${label}.log"
  : > "${stats_file}"

  echo "=== Benchmark: ${label} (${file}) ==="
  local file_bytes
  file_bytes="$(stat -f%z "${file}")"
  local token
  token="$(get_token)"
  local idem_key
  idem_key="$(uuidgen | tr '[:upper:]' '[:lower:]')"

  # Start background docker stats sampler
  (
    while true; do
      docker stats --no-stream --format '{{.Name}},{{.MemUsage}},{{.CPUPerc}}' \
        bankrec-local-import-service bankrec-local-processing-service bankrec-local-postgres 2>/dev/null \
        >> "${stats_file}" || true
      sleep 0.5
    done
  ) &
  local sampler_pid=$!
  trap 'kill ${sampler_pid} 2>/dev/null || true' RETURN

  local t_start_ms
  t_start_ms="$(node -e 'console.log(Date.now())')"

  local upload_resp
  upload_resp="$(curl -fsS -X POST "${IMPORT_URL}/v1/imports" \
    -H "Authorization: Bearer ${token}" \
    -H "Idempotency-Key: ${idem_key}" \
    -F "file=@${file};type=${mime}")"
  local t_uploaded_ms
  t_uploaded_ms="$(node -e 'console.log(Date.now())')"
  local job_id
  job_id="$(echo "${upload_resp}" | jq -r '.jobId')"
  local initial_status
  initial_status="$(echo "${upload_resp}" | jq -r '.status')"

  if [[ "${initial_status}" == "AWAITING_CONFIRMATION" ]]; then
    curl -fsS -X POST "${IMPORT_URL}/v1/imports/${job_id}/confirm" \
      -H "Authorization: Bearer ${token}" >/dev/null
  fi

  local status_json=""
  local status=""
  while true; do
    status_json="$(curl -fsS -H "Authorization: Bearer ${token}" "${IMPORT_URL}/v1/imports/${job_id}")"
    status="$(echo "${status_json}" | jq -r '.status')"
    if [[ "${status}" == "COMPLETED" || "${status}" == "COMPLETED_WITH_ERRORS" || "${status}" == "FAILED" ]]; then
      break
    fi
    sleep 1
  done
  local t_done_ms
  t_done_ms="$(node -e 'console.log(Date.now())')"

  kill "${sampler_pid}" 2>/dev/null || true
  wait "${sampler_pid}" 2>/dev/null || true
  trap - RETURN

  node - "${label}" "${file_bytes}" "${t_start_ms}" "${t_uploaded_ms}" "${t_done_ms}" "${status_json}" "${stats_file}" <<'NODE'
const fs = require('node:fs');
const [label, fileBytesStr, tStartStr, tUpStr, tDoneStr, statusJsonStr, statsFile] = process.argv.slice(2);
const fileBytes = Number(fileBytesStr);
const tStart = Number(tStartStr);
const tUp = Number(tUpStr);
const tDone = Number(tDoneStr);
const job = JSON.parse(statusJsonStr);

function parseMiB(memStr) {
  const used = memStr.split('/')[0].trim();
  const m = used.match(/^([\d.]+)\s*([KMG]i?B)$/i);
  if (!m) return 0;
  const val = Number(m[1]);
  const unit = m[2].toUpperCase();
  if (unit.startsWith('G')) return val * 1024;
  if (unit.startsWith('M')) return val;
  if (unit.startsWith('K')) return val / 1024;
  return val;
}

const peaks = {};
for (const line of fs.readFileSync(statsFile, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const [name, mem] = line.split(',');
  const mib = parseMiB(mem || '');
  if (!peaks[name] || mib > peaks[name]) peaks[name] = Number(mib.toFixed(1));
}

const uploadMs = tUp - tStart;
const totalWallMs = tDone - tStart;
const jobDurationMs = job.completedAt && job.createdAt
  ? new Date(job.completedAt).getTime() - new Date(job.createdAt).getTime()
  : totalWallMs;
const totalRows = Number(job.validRows || 0) + Number(job.invalidRows || 0);
const wallRowsPerSec = totalWallMs > 0 ? Math.round((totalRows * 1000) / totalWallMs) : 0;
const procRowsPerSec = jobDurationMs > 0 ? Math.round((totalRows * 1000) / jobDurationMs) : 0;

console.log(JSON.stringify({
  label,
  jobId: job.jobId,
  status: job.status,
  fileMB: Number((fileBytes / (1024 * 1024)).toFixed(2)),
  validRows: job.validRows,
  invalidRows: job.invalidRows,
  totalRows,
  uploadMs,
  jobDurationMs,
  totalWallMs,
  procRowsPerSec,
  wallRowsPerSec,
  peakRssMiB: peaks,
}, null, 2));
NODE
}

if [[ ! -f samples/transactions-1000000.csv ]]; then
  pnpm generate-sample --rows 1000000 --format csv --error-rate 0.01 --out samples/transactions-1000000.csv
fi
if [[ ! -f samples/transactions-1000000.xlsx ]]; then
  pnpm generate-sample --rows 1000000 --format xlsx --error-rate 0.01 --sheets 2 --out samples/transactions-1000000.xlsx
fi
if [[ ! -f samples/transactions-1000000-shared-strings.xlsx ]]; then
  pnpm generate-sample --rows 1000000 --format xlsx --error-rate 0.01 --sheets 2 --shared-strings --out samples/transactions-1000000-shared-strings.xlsx
fi

run_one_benchmark "csv-1m" "samples/transactions-1000000.csv" "text/csv"
run_one_benchmark "xlsx-1m-2sheets-inline" "samples/transactions-1000000.xlsx" "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
run_one_benchmark "xlsx-1m-2sheets-shared-strings" "samples/transactions-1000000-shared-strings.xlsx" "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
