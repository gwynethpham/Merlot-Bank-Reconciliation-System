---
task_id: "z8qgvcru2f"
task_url: "https://app.clickup.com/t/z8qgvcru2f"
run: "history/20261223-p6-could-have"
lang: "en"
branch: "feat/p6-could-have"
commit: "574b2a6"
pr_url: "https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/6"
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Provide the one-time Terraform bootstrap root (encrypted versioned S3 state bucket, GitHub OIDC identity provider, and per-environment IAM roles) alongside automated CD pipelines for PR plans, dev VPS deploys, and staging/production AWS releases (`docs/instruction.md` §10.6, §10.7).

**Solution Overview**
Created `infra/terraform/bootstrap` (local state, applied once by an admin) provisioning a KMS-encrypted versioned S3 state bucket with Public Access Block and TLS-only bucket policy, the GitHub Actions OIDC provider, a read-only PR plan role, and per-environment `dev`/`staging`/`production` OIDC deploy roles locked to `token.actions.githubusercontent.com:aud` and exact `sub` claims. Added `.github/workflows/terraform-plan.yml` (PR change detection + dynamic OIDC plan matrix), `.github/workflows/deploy-dev.yml` (`main` push → GHCR SHA images → backing infra → stdin-piped one-shot `migrate` container → full app/Caddy rollout), and `.github/workflows/deploy-aws.yml` (`v*` tag → staging infra/ECR/ECS `RunTask` migrate/rollout → manual `environment: production` approval → production rollout). Extended `.github/workflows/ci.yml` to validate all 5 Terraform roots (`local`, `dev`, `staging`, `production`, `bootstrap`).

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| IaC | `infra/terraform/bootstrap/{versions,variables,main,outputs}.tf`, `terraform.tfvars.example` | Local-state bootstrap: KMS CMK, S3 remote state bucket, GitHub OIDC provider, scoped plan & deploy IAM roles |
| CI/CD | `.github/workflows/ci.yml` | Expanded Terraform validation loop to all 5 roots |
| CI/CD | `.github/workflows/terraform-plan.yml` | PR Terraform plan workflow with dynamic matrix and graceful skip when OIDC role var is unset |
| CI/CD | `.github/workflows/deploy-dev.yml` | Merge to `main` → GHCR build/push → VPS Terraform apply + one-shot migration before rollout |
| CI/CD | `.github/workflows/deploy-aws.yml` | Tag `v*` → ECR push + staging/production Terraform apply + ECS `RunTask` migration before rollout + manual production gate |

**Contracts**
- **API**: No change
- **Data / DB**: No change
- **UI**: No change
- **Config / Env / Flags**: Repository/Environment variables (`AWS_PLAN_ROLE_ARN`, `AWS_*_DEPLOY_ROLE_ARN`, `STAGING_ACM_CERT_ARN`, `PRODUCTION_ACM_CERT_ARN`, `DEV_VPS_HOST`, `DEV_DOMAIN`) and GitHub Environment secrets
- **Dependencies**: No change

**Acceptance Criteria → Implementation**
- **AC-1** Implemented and validated in `infra/terraform/bootstrap` and `.github/workflows/{ci,terraform-plan,deploy-dev,deploy-aws}.yml` (`terraform validate`, `tflint`, `trivy config`, Ruby YAML parse, and structural CI contract tests).

**Deployment Notes**
- Apply `infra/terraform/bootstrap` once with admin AWS credentials, then configure GitHub Environments (`dev`, `staging`, `production` with required reviewers on `production`) and OIDC role ARN variables.
- Every deploy workflow runs backward-compatible migrations before rolling out new application containers (§10.7); rollback re-runs with the previous `image_tag`.

**Risks, Limitations & Follow-ups**
- `tests/p6-could-have/phase6-infra-and-docs.spec.ts` checks workflow YAML structurally with regex rather than a JS YAML library (all 4 workflows were independently validated with Ruby `YAML.safe_load_file` and live GitHub Actions).
- Full Terraform provisioning permissions on `staging`/`production` OIDC roles should be bounded with an organization IAM permission boundary before production use.

**Out of Scope**
- Running `terraform apply` on `bootstrap` or provisioning live AWS/GitHub Environment credentials.

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p6-could-have` (PR #6), Terraform >= 1.10, GitHub Actions enabled on repository.

### Automated (verified on final code)
- [x] Validate `infra/terraform/bootstrap` with `terraform init -backend=false && terraform validate` and `terraform fmt -check` (PASS)
- [x] Parse all 4 `.github/workflows/*.yml` files with Ruby `YAML.safe_load_file` and verify triggers, OIDC permissions, safe env interpolation, and migration-before-rollout step order via `tests/p6-could-have/phase6-infra-and-docs.spec.ts` (PASS)
- [x] GitHub Actions CI (`Terraform Format, Validate, TFLint & Trivy Config` across all 5 roots) passes with 0 HIGH/CRITICAL findings (PASS)

### Manual QA
- [ ] Review the design note with the team
- [ ] After applying `bootstrap` in a sandbox AWS account and configuring GitHub Environments (`staging`, `production` with manual reviewer), trigger a PR plan and a test `v*` release tag → Expected: PR plan succeeds via OIDC, staging migrates before rollout, and production pauses for manual approval

<!-- section:comment -->
✅ Done: [P6-03] Bootstrap (state bucket, GitHub OIDC roles) + deploy pipelines

What I did
• Added infra/terraform/bootstrap (local state) creating the KMS-encrypted versioned S3 Terraform state bucket, GitHub OIDC provider, read-only PR plan role, and per-environment dev/staging/production deploy roles with ECR auth/push and ECS rollout permissions
• Added .github/workflows/terraform-plan.yml (PR dynamic matrix plan), deploy-dev.yml (main -> GHCR -> VPS backing stores -> stdin-piped one-shot migrate -> app/Caddy rollout), and deploy-aws.yml (v* tag -> ECR -> staging infra/migrate/rollout -> manual production approval -> production rollout)
• Extended .github/workflows/ci.yml to validate all 5 Terraform roots (local, dev, staging, production, bootstrap)

Verification
• Automated: terraform validate passes on infra/terraform/bootstrap; all 4 workflow YAML files parse cleanly and pass structural security/ordering tests (61/61 total unit/contract tests); live GitHub Actions CI passes
• Review: independent code and security review approved (no critical/high issues; minor note: unit spec uses regex YAML checks while Ruby YAML.safe_load_file and GitHub Actions validate full YAML)

Delivery
• Branch: feat/p6-could-have · Commits: 574b2a6, f66bc3a
• PR: https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/6

Notes / follow-ups
• Bind an explicit org IAM permission boundary to staging/production deploy roles when applying bootstrap to a real AWS account

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
