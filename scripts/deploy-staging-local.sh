#!/usr/bin/env bash
# Deploy the staging stack to AWS from a developer machine, mirroring the
# provision-staging + deploy-staging jobs of .github/workflows/deploy-aws.yml.
#
#   scripts/deploy-staging-local.sh [image_tag]
#
# Uses the AWS credentials of the current shell (AWS_PROFILE / default profile),
# not the GitHub OIDC roles. Terraform state is the shared S3 state, so do not run
# this while a deploy-aws.yml run is in progress.
#
# Env overrides: AWS_REGION (ap-southeast-2), TF_STATE_BUCKET (bankrec-tfstate-<account>),
#                AUTO_APPROVE=1 (skip the terraform apply prompt).
set -euo pipefail

ENV_NAME=staging
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TF_DIR="${REPO_ROOT}/infra/terraform/envs/${ENV_NAME}"
SERVICES="identity-service import-service processing-service"

log() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mError: %s\033[0m\n' "$*" >&2; exit 1; }
tf() { terraform -chdir="${TF_DIR}" "$@"; }

for bin in terraform aws docker jq openssl git curl; do
  command -v "${bin}" >/dev/null || die "'${bin}' is not installed"
done
docker info >/dev/null 2>&1 || die "Docker daemon is not running"

export AWS_REGION="${AWS_REGION:-ap-southeast-2}"
export AWS_DEFAULT_REGION="${AWS_REGION}"
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)" \
  || die "no valid AWS credentials (aws sts get-caller-identity failed)"
CALLER="$(aws sts get-caller-identity --query Arn --output text)"
TF_STATE_BUCKET="${TF_STATE_BUCKET:-bankrec-tfstate-${ACCOUNT_ID}}"

IMAGE_TAG="${1:-local-$(git -C "${REPO_ROOT}" rev-parse --short HEAD)}"
[[ "${IMAGE_TAG}" =~ ^[A-Za-z0-9._-]+$ ]] || die "invalid image tag '${IMAGE_TAG}'"
if [[ -n "$(git -C "${REPO_ROOT}" status --porcelain)" ]]; then
  echo "Warning: working tree has uncommitted changes; they will be built into ${IMAGE_TAG}."
fi

ECR_REGISTRY="${ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com"
echo "Caller:     ${CALLER}"
echo "Region:     ${AWS_REGION}"
echo "State:      s3://${TF_STATE_BUCKET}/${ENV_NAME}/terraform.tfstate"
echo "Image tag:  ${IMAGE_TAG}"

# 1. Provision ---------------------------------------------------------------
log "Terraform init"
tf init -input=false \
  -backend-config="bucket=${TF_STATE_BUCKET}" \
  -backend-config="region=${AWS_REGION}"

log "Terraform apply (${ENV_NAME})"
APPLY_ARGS=(-input=false -var "region=${AWS_REGION}" -var "image_tag=${IMAGE_TAG}")
[[ "${AUTO_APPROVE:-0}" == "1" ]] && APPLY_ARGS+=(-auto-approve)
tf apply "${APPLY_ARGS[@]}"

CLUSTER="$(tf output -raw ecs_cluster_name)"

# 2. JWT signing key (populated out-of-band, never by Terraform) ---------------
JWT_SECRET_ID="${ENV_NAME}/bankrec/jwt-signing-key"
if aws secretsmanager describe-secret --secret-id "${JWT_SECRET_ID}" \
  --query 'VersionIdsToStages' --output json | jq -e 'length > 0' >/dev/null; then
  log "JWT signing key already set; keeping it"
else
  log "Generating RS256 JWT signing key into ${JWT_SECRET_ID}"
  KEY_FILE="$(mktemp)"
  trap 'rm -f "${KEY_FILE}"' EXIT
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "${KEY_FILE}" 2>/dev/null
  aws secretsmanager put-secret-value --secret-id "${JWT_SECRET_ID}" \
    --secret-string "file://${KEY_FILE}" >/dev/null
  rm -f "${KEY_FILE}"
fi

# 3. Build & push images (Fargate tasks run linux/amd64) -----------------------
log "Login to ECR ${ECR_REGISTRY}"
aws ecr get-login-password | docker login --username AWS --password-stdin "${ECR_REGISTRY}"

build_push() { # <repo-name> <dockerfile>
  local repo="${ENV_NAME}/bankrec/$1" dockerfile="$2"
  if aws ecr describe-images --repository-name "${repo}" --image-ids "imageTag=${IMAGE_TAG}" >/dev/null 2>&1; then
    echo "${repo}:${IMAGE_TAG} already in ECR (immutable); skipping build"
    return
  fi
  log "Build & push ${repo}:${IMAGE_TAG}"
  docker build --platform linux/amd64 -f "${REPO_ROOT}/${dockerfile}" \
    -t "${ECR_REGISTRY}/${repo}:${IMAGE_TAG}" "${REPO_ROOT}"
  # Layer uploads over a home connection can time out; already-pushed layers are skipped on retry.
  local attempt
  for attempt in 1 2 3 4 5; do
    docker push "${ECR_REGISTRY}/${repo}:${IMAGE_TAG}" && return
    echo "Push failed (attempt ${attempt}/5); retrying in $((attempt * 10))s"
    sleep $((attempt * 10))
  done
  die "could not push ${repo}:${IMAGE_TAG}"
}
for svc in ${SERVICES}; do build_push "${svc}" "apps/${svc}/Dockerfile"; done
build_push migrate docker/migrate/Dockerfile

# Copies a task definition with containerDefinitions[0].image replaced; prints the new ARN.
register_with_image() { # <task-def> <image>
  aws ecs describe-task-definition --task-definition "$1" --query 'taskDefinition' \
    | jq --arg img "$2" 'del(.taskDefinitionArn,.revision,.status,.requiresAttributes,.compatibilities,.registeredAt,.registeredBy) | .containerDefinitions[0].image = $img' \
    > "${TD_FILE}"
  aws ecs register-task-definition --cli-input-json "file://${TD_FILE}" \
    --query 'taskDefinition.taskDefinitionArn' --output text
}
TD_FILE="$(mktemp)"
trap 'rm -f "${TD_FILE}"' EXIT

# 4. One-shot migration task (§10.7) -------------------------------------------
log "Run migration task"
MIGRATE_TD="$(register_with_image "$(tf output -raw migrate_task_definition_arn)" \
  "${ECR_REGISTRY}/${ENV_NAME}/bankrec/migrate:${IMAGE_TAG}")"
SUBNETS="$(tf output -json app_subnet_ids | jq -r 'join(",")')"
MIGRATE_SG="$(tf output -raw migrate_security_group_id)"
TASK_ARN="$(aws ecs run-task --cluster "${CLUSTER}" --launch-type FARGATE \
  --task-definition "${MIGRATE_TD}" \
  --network-configuration "awsvpcConfiguration={subnets=[${SUBNETS}],securityGroups=[${MIGRATE_SG}],assignPublicIp=DISABLED}" \
  --query 'tasks[0].taskArn' --output text)"
echo "Task: ${TASK_ARN}"
aws ecs wait tasks-stopped --cluster "${CLUSTER}" --tasks "${TASK_ARN}"
EXIT_CODE="$(aws ecs describe-tasks --cluster "${CLUSTER}" --tasks "${TASK_ARN}" \
  --query 'tasks[0].containers[0].exitCode' --output text)"
if [[ "${EXIT_CODE}" != "0" ]]; then
  aws ecs describe-tasks --cluster "${CLUSTER}" --tasks "${TASK_ARN}" \
    --query 'tasks[0].{stopped:stoppedReason,container:containers[0].reason}' --output table
  die "migration task exited with '${EXIT_CODE}' (see CloudWatch log group of the migrate task)"
fi

# 5. Roll out services ---------------------------------------------------------
STABLE=""
for svc in ${SERVICES}; do
  FAMILY="${ENV_NAME}-bankrec-${svc}"
  log "Roll out ${FAMILY}"
  NEW_TD="$(register_with_image "${FAMILY}" "${ECR_REGISTRY}/${ENV_NAME}/bankrec/${svc}:${IMAGE_TAG}")"
  aws ecs update-service --cluster "${CLUSTER}" --service "${FAMILY}" --task-definition "${NEW_TD}" >/dev/null
  STABLE="${STABLE} ${FAMILY}"
done
log "Waiting for services to become stable"
# shellcheck disable=SC2086
aws ecs wait services-stable --cluster "${CLUSTER}" --services ${STABLE}

# 6. Smoke test ----------------------------------------------------------------
API_BASE_URL="$(tf output -raw api_base_url)"
log "Smoke test ${API_BASE_URL}/.well-known/jwks.json"
for attempt in $(seq 1 30); do
  if curl -fsS --max-time 10 -o /dev/null "${API_BASE_URL}/.well-known/jwks.json"; then
    log "Staging is up: ${API_BASE_URL}"
    exit 0
  fi
  echo "Attempt ${attempt}/30: not ready yet; retrying in 10s"
  sleep 10
done
die "smoke test failed for ${API_BASE_URL}/.well-known/jwks.json"
