#!/bin/sh
set -eu

IMPORT_KEY="${S3_ACCESS_KEY:-}"
IMPORT_SECRET="${S3_SECRET_KEY:-}"
PROCESSING_KEY="${S3_PROCESSING_ACCESS_KEY:-}"
PROCESSING_SECRET="${S3_PROCESSING_SECRET_KEY:-}"

if [ -z "${IMPORT_KEY}" ] || [ -z "${IMPORT_SECRET}" ]; then
  echo "SeaweedFS S3 fail-closed: S3_ACCESS_KEY and S3_SECRET_KEY are required." >&2
  exit 1
fi

if { [ -n "${PROCESSING_KEY}" ] && [ -z "${PROCESSING_SECRET}" ]; } || \
   { [ -z "${PROCESSING_KEY}" ] && [ -n "${PROCESSING_SECRET}" ]; }; then
  echo "SeaweedFS S3 fail-closed: S3_PROCESSING_ACCESS_KEY and S3_PROCESSING_SECRET_KEY must both be set or both omitted." >&2
  exit 1
fi

# Escape JSON strings defensively so arbitrary passwords cannot break s3.json.
json_escape() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

ESC_IMPORT_KEY="$(json_escape "${IMPORT_KEY}")"
ESC_IMPORT_SECRET="$(json_escape "${IMPORT_SECRET}")"

CONFIG_PATH="/tmp/seaweedfs-s3.json"
umask 077

if [ -n "${PROCESSING_KEY}" ] && [ "${PROCESSING_KEY}" != "${IMPORT_KEY}" ]; then
  ESC_PROC_KEY="$(json_escape "${PROCESSING_KEY}")"
  ESC_PROC_SECRET="$(json_escape "${PROCESSING_SECRET}")"
  cat > "${CONFIG_PATH}" <<EOF
{
  "identities": [
    {
      "name": "import-service",
      "credentials": [
        {
          "accessKey": "${ESC_IMPORT_KEY}",
          "secretKey": "${ESC_IMPORT_SECRET}"
        }
      ],
      "actions": ["Admin", "Read", "List", "Tagging", "Write"]
    },
    {
      "name": "processing-service",
      "credentials": [
        {
          "accessKey": "${ESC_PROC_KEY}",
          "secretKey": "${ESC_PROC_SECRET}"
        }
      ],
      "actions": ["Read", "List"]
    }
  ]
}
EOF
else
  cat > "${CONFIG_PATH}" <<EOF
{
  "identities": [
    {
      "name": "import-service",
      "credentials": [
        {
          "accessKey": "${ESC_IMPORT_KEY}",
          "secretKey": "${ESC_IMPORT_SECRET}"
        }
      ],
      "actions": ["Admin", "Read", "List", "Tagging", "Write"]
    }
  ]
}
EOF
fi

TLS_ARGS=""
if [ -n "${S3_TLS_CERT_FILE:-}" ] && [ -n "${S3_TLS_KEY_FILE:-}" ]; then
  TLS_ARGS="-s3.cert.file=${S3_TLS_CERT_FILE} -s3.key.file=${S3_TLS_KEY_FILE}"
  if [ -n "${S3_TLS_CA_FILE:-}" ]; then
    TLS_ARGS="${TLS_ARGS} -s3.cacert.file=${S3_TLS_CA_FILE}"
  fi
fi

# shellcheck disable=SC2086
exec /usr/bin/weed server -s3 -dir=/data -s3.port=8333 -s3.config="${CONFIG_PATH}" ${TLS_ARGS} "$@"
