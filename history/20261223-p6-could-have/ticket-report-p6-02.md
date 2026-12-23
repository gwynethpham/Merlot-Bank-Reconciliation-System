---
task_id: "z8qgvcru2e"
task_url: "https://app.clickup.com/t/z8qgvcru2e"
run: "history/20261223-p6-could-have"
lang: "en"
branch: "feat/p6-could-have"
commit: "c20dd76"
pr_url: "https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/6"
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Amazon MQ for RabbitMQ 4 does not publish per-queue CloudWatch metrics; provide `QueueReady` and `DlqReady` custom metrics for worker autoscaling and alerting, operational CloudWatch alarms over KMS-encrypted SNS, and AWS WAFv2 protection on the production ALB (`docs/instruction.md` §10.5).

**Solution Overview**
Implemented `infra/terraform/modules/aws_queue_metrics` with a 1-minute EventBridge Scheduler invoking a VPC-attached Node.js 22 Lambda (`lambda/index.mjs`) that queries the Amazon MQ RabbitMQ Management HTTPS API for `import.commands.q` and `import.commands.dlq` and publishes `QueueReady` / `DlqReady` under `BankRec/RabbitMQ`. Wired a `QueueReady` ECS target-tracking autoscaling policy on `processing-service`, KMS-encrypted SNS topic (with `cloudwatch.amazonaws.com` KMS policy), and CloudWatch alarms for DLQ depth (`> 0`), ALB 5xx, ECS task deficit across all 3 services (`identity`, `import`, `processing`), RDS CPU (`> 80%`), RDS free storage (`< 5 GiB`), and Amazon MQ memory (`> 80%`). Added conditional regional AWS WAFv2 on the public ALB in `modules/aws_app` (`enable_waf = true` in production, `false` in staging) with `AWSManagedRulesCommonRuleSet` (`SizeRestrictions_BODY` overridden to `count` so large CSV/XLSX uploads succeed), `AWSManagedRulesKnownBadInputsRuleSet`, per-IP rate limiting, and KMS-encrypted CloudWatch log delivery.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| IaC | `infra/terraform/modules/aws_queue_metrics/{versions,variables,main,outputs}.tf`, `lambda/index.mjs` | Scheduler, VPC Lambda, `QueueReady` scaling, KMS SNS, 6 CloudWatch alarms |
| IaC | `infra/terraform/modules/aws_app/{main,outputs}.tf` | Conditional AWS WAFv2 Web ACL, ALB association, KMS log group + delivery resource policy |
| IaC | `infra/terraform/modules/aws_data/{main,outputs}.tf`, `aws_stack/{main,outputs}.tf`, `envs/{staging,production}/outputs.tf` | KMS CloudWatch alarm publish policy, broker/DB outputs, module wiring |
| Config / Tests | `eslint.config.mjs`, `tests/p6-could-have/queue-metrics-lambda.spec.ts` | Node globals for `.mjs` Lambda lint; unit tests for Lambda handler and error handling |

**Contracts**
- **API**: No change
- **Data / DB**: No change
- **UI**: No change
- **Config / Env / Flags**: `enable_waf` (`false` in staging, `true` in production); custom CloudWatch namespace `BankRec/RabbitMQ` (`Environment` dimension)
- **Dependencies**: Terraform `hashicorp/archive ~> 2.0` provider (packs `lambda/index.mjs` with zero committed `.zip` binaries)

**Acceptance Criteria → Implementation**
- **AC-1** Implemented and validated in `infra/terraform/modules/aws_queue_metrics` and `aws_app`/`aws_stack` (`terraform validate`, `tflint`, `trivy config` in CI, plus unit tests on `lambda/index.mjs`).

**Deployment Notes**
- Subscribe an operations email/PagerDuty/Slack endpoint to the exported `sns_alerts_topic_arn` after applying `envs/staging` or `envs/production`.
- Validate-only in this repository (never applied to AWS).

**Risks, Limitations & Follow-ups**
- Tune `queue_ready_target_per_task` (default `5`) and WAF per-IP rate limit (`2000` req / 5 min) against observed production upload traffic.

**Out of Scope**
- Running `terraform apply` against AWS accounts.

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p6-could-have` (PR #6), Terraform >= 1.10, Node.js >= 24, pnpm 12.

### Automated (verified on final code)
- [x] Validate `envs/staging` and `envs/production` with `terraform init -backend=false && terraform validate` and `terraform fmt -check` (PASS)
- [x] Unit-test `aws_queue_metrics/lambda/index.mjs` (happy path `QueueReady`/`DlqReady` publish, 404 undeclared queue returns 0, insecure HTTP rejected, non-2xx errors sanitize credentials) via `tests/p6-could-have/queue-metrics-lambda.spec.ts` (PASS)
- [x] Verify all 6 CloudWatch alarms, KMS SNS permissions, and production-only WAFv2 configuration via `tests/p6-could-have/phase6-infra-and-docs.spec.ts` (PASS)
- [x] GitHub Actions CI (`Terraform Format, Validate, TFLint & Trivy Config`) passes with 0 HIGH/CRITICAL findings (PASS)

### Manual QA
- [ ] Review the design note with the team
- [ ] After deploying to a staging/production AWS account, subscribe an SNS endpoint and verify `QueueReady`/`DlqReady` metrics appear every minute in CloudWatch `BankRec/RabbitMQ` → Expected: metrics populate and `POST /v1/imports` with > 1 MB file passes production WAF without 403

<!-- section:comment -->
✅ Done: [P6-02] aws_queue_metrics Lambda + CloudWatch alarms + WAF

What I did
• Added infra/terraform/modules/aws_queue_metrics with 1-minute EventBridge Scheduler, VPC Node.js 22 Lambda (lambda/index.mjs) polling Amazon MQ RabbitMQ 4.2 Management API for import.commands.q and import.commands.dlq, publishing QueueReady/DlqReady custom CloudWatch metrics
• Attached a QueueReady target-tracking autoscaling policy to ECS processing-service, plus a KMS-encrypted SNS topic (with cloudwatch.amazonaws.com KMS permissions) and CloudWatch alarms covering DLQ depth > 0, ALB 5xx, ECS task deficit across identity/import/processing, RDS CPU, RDS free storage, and Amazon MQ memory
• Added conditional regional AWS WAFv2 on the public ALB in modules/aws_app (enabled in production, disabled in staging) with AWSManagedRulesCommonRuleSet (SizeRestrictions_BODY overridden to count for large file uploads), AWSManagedRulesKnownBadInputsRuleSet, per-IP rate limit, and KMS-encrypted CloudWatch log delivery

Verification
• Automated: terraform fmt -check and terraform validate pass on envs/staging and envs/production; Lambda unit tests and infra contract tests pass (61/61 total unit/contract tests); live GitHub Actions Terraform + TFLint + Trivy Config job passes
• Review: independent code and security review approved (no critical/high issues)

Delivery
• Branch: feat/p6-could-have · Commit: c20dd76 (HEAD f66bc3a)
• PR: https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/6

Notes / follow-ups
• Subscribe an alert target to sns_alerts_topic_arn when provisioning AWS environments

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
