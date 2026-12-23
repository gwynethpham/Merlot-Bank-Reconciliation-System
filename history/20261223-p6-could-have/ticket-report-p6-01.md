---
task_id: "z8qgvcru2c"
task_url: "https://app.clickup.com/t/z8qgvcru2c"
run: "history/20261223-p6-could-have"
lang: "en"
branch: "feat/p6-could-have"
commit: "bc40e68"
pr_url: "https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/6"
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Provide a reproducible single-VPS dev environment (`envs/dev`) reusing `runtime_docker` over SSH with Caddy terminating TLS and a documented runbook for manual host prerequisites and nightly PostgreSQL backups (`docs/instruction.md` §10.4).

**Solution Overview**
Added `infra/terraform/envs/dev` configuring `kreuzwerker/docker ~> 3.0` over `ssh://${var.vps_user}@${var.vps_host}:22` and S3 remote state (`encrypt = true`, `use_lockfile = true`), invoking `modules/runtime_docker` with `run_apps_in_containers = true`, `bind_ip = "127.0.0.1"`, and `enable_tls = true` so Caddy is the sole public container on ports `80`/`443` (`/oauth/*`, `/.well-known/*`, `/v1/*`; all other paths including `/metrics` return `404`). Documented Ubuntu LTS + Docker + UFW + DNS setup, migration-before-rollout sequence, and nightly encrypted `pg_dump` cron script in `docs/vps-dev-deployment.md`.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| IaC | `infra/terraform/envs/dev/{main,variables,outputs}.tf`, `terraform.tfvars.example` | Single-VPS Docker-over-SSH Terraform root reusing `runtime_docker` with S3 lockfile backend |
| IaC | `infra/terraform/modules/runtime_docker/outputs.tf` | Exported `app_containers` and `caddy_container` outputs |
| Docs | `docs/vps-dev-deployment.md`, `README.md` | Manual VPS prerequisites, Caddy routing, deploy/migration order, and nightly `pg_dump` backup cron |

**Contracts**
- **API**: No change
- **Data / DB**: No change
- **UI**: No change
- **Config / Env / Flags**: Sensitive Terraform variables (`TF_VAR_*`) for DB/MQ/S3/JWT/internal tokens; `terraform.tfvars.example` provided (no secrets committed)
- **Dependencies**: No change

**Acceptance Criteria → Implementation**
- **AC-1** Design documented in `docs/vps-dev-deployment.md` and fully implemented in `infra/terraform/envs/dev` — validated cleanly via `terraform fmt -check`, `terraform init -backend=false && terraform validate`, `tflint`, and `trivy config` in CI.

**Deployment Notes**
- Prepare the Ubuntu LTS VPS once by hand per `docs/vps-dev-deployment.md` (Docker Engine, `deploy` user with SSH key-only auth, UFW ports `22`/`80`/`443`, DNS `A` record).
- Automated deploys run on merges to `main` via `.github/workflows/deploy-dev.yml` (backing stores → one-shot `migrate` container → full app + Caddy rollout).

**Risks, Limitations & Follow-ups**
- `envs/dev` is validate-only in this repository until a target VPS host and CI secrets are provisioned.

**Out of Scope**
- Provisioning the VPS compute instance itself (Terraform remains VPS-provider-agnostic per §10.4).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p6-could-have` (PR #6), Terraform >= 1.10, Node.js >= 24, pnpm 12.

### Automated (verified on final code)
- [x] Validate `infra/terraform/envs/dev` with `terraform init -backend=false && terraform validate` and `terraform fmt -check` (PASS)
- [x] Verify `envs/dev` SSH provider, `runtime_docker` parameters, and `docs/vps-dev-deployment.md` runbook via `tests/p6-could-have/phase6-infra-and-docs.spec.ts` (PASS)
- [x] GitHub Actions CI (`Terraform Format, Validate, TFLint & Trivy Config` across all 5 roots) passes with 0 HIGH/CRITICAL findings (PASS)

### Manual QA
- [ ] Review the design note with the team
- [ ] Provision a test Ubuntu LTS VPS, configure `deploy` user/UFW/DNS, run `terraform apply` + nightly `pg_dump` script → Expected: HTTPS `/oauth/token` and `/v1/imports` succeed via Caddy while Postgres/RabbitMQ/SeaweedFS/processing remain unreachable externally

<!-- section:comment -->
✅ Done: [P6-01] envs/dev: VPS via Docker over SSH + Caddy TLS

What I did
• Added infra/terraform/envs/dev (main.tf, variables.tf, outputs.tf, terraform.tfvars.example) reusing modules/runtime_docker over SSH with GHCR SHA-tagged app containers, bind_ip = 127.0.0.1, Caddy TLS on 80/443 only, and S3 state with use_lockfile = true
• Exported app_containers and caddy_container outputs from modules/runtime_docker
• Added docs/vps-dev-deployment.md documenting manual VPS prerequisites, Caddy routing, migration-before-rollout steps, and nightly encrypted pg_dump cron backup, linked from README.md

Verification
• Automated: terraform fmt -check and terraform validate pass on infra/terraform/envs/dev; tests/p6-could-have/phase6-infra-and-docs.spec.ts passes (61/61 total unit/contract tests); live GitHub Actions Terraform + TFLint + Trivy Config job passes
• Review: independent code and security review approved (no critical/high issues)

Delivery
• Branch: feat/p6-could-have · Commit: bc40e68 (HEAD f66bc3a)
• PR: https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/6

Notes / follow-ups
• envs/dev is validate-only until a VPS host and GitHub Environment secrets are configured

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
