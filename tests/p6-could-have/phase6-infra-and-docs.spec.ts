import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readRepoFile(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

function extractWorkflowRunBlocks(yamlContent: string): string[] {
  const lines = yamlContent.split('\n');
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const inlineMatch = /^(\s*)run:\s+(.+)$/.exec(line);
    if (!inlineMatch) {
      continue;
    }
    const baseIndent = (inlineMatch[1] ?? '').length;
    const rhs = (inlineMatch[2] ?? '').trim();
    if (rhs === '|' || rhs === '|-' || rhs === '>' || rhs === '>-') {
      const collected: string[] = [];
      for (let j = i + 1; j < lines.length; j += 1) {
        const nextLine = lines[j] ?? '';
        if (nextLine.trim().length === 0) {
          collected.push('');
          continue;
        }
        const indent = nextLine.length - nextLine.trimStart().length;
        if (indent <= baseIndent) {
          break;
        }
        collected.push(nextLine);
      }
      blocks.push(collected.join('\n'));
    } else {
      blocks.push(rhs);
    }
  }
  return blocks;
}

describe('Phase 6 — Could-have (T3) Infrastructure, CI/CD, Metrics Wiring & Design Docs', () => {
  it('AC-1 & AC-2: envs/dev reuses runtime_docker over SSH with Caddy TLS and docs/vps-dev-deployment.md covers §10.4 runbook (incl. R-14)', () => {
    const devMain = readRepoFile('infra/terraform/envs/dev/main.tf');
    const devVars = readRepoFile('infra/terraform/envs/dev/variables.tf');
    const devExample = readRepoFile('infra/terraform/envs/dev/terraform.tfvars.example');
    const devDoc = readRepoFile('docs/vps-dev-deployment.md');

    expect(devMain).toContain('required_version = ">= 1.10"');
    expect(devMain).toContain('kreuzwerker/docker');
    expect(devMain).toContain('backend "s3"');
    expect(devMain).toContain('key          = "dev/terraform.tfstate"');
    expect(devMain).toContain('encrypt      = true');
    expect(devMain).toContain('use_lockfile = true');
    expect(devMain).toContain(
      'host     = "ssh://${var.vps_user}@${var.vps_host}:${var.vps_ssh_port}"',
    );
    expect(devMain).toContain('source = "../../modules/runtime_docker"');
    expect(devMain).toContain('run_apps_in_containers = true');
    expect(devMain).toContain('bind_ip                = "127.0.0.1"');
    expect(devMain).toContain('enable_tls             = true');
    expect(devMain).toContain('domain                 = var.domain');
    // Shared VPS: host nginx owns 80/443, Caddy binds loopback only (§10.4)
    expect(devMain).toContain('tls_behind_host_proxy  = var.behind_host_proxy');
    expect(devVars).toContain('variable "edge_host_port"');
    expect(devVars).toContain('sensitive   = true');
    expect(devExample).toContain('vps_host');

    expect(devDoc).toContain('Ubuntu');
    expect(devDoc).toContain('deploy');
    expect(devDoc).toContain('ufw allow 443/tcp');
    expect(devDoc).toContain('/oauth/*');
    expect(devDoc).toContain('/v1/*');
    expect(devDoc).toContain('/metrics');
    expect(devDoc).toContain('pg_dump');
    expect(devDoc).toContain('cron');
    // R-14: migration step documented before full terraform apply rollout
    expect(devDoc.indexOf('one-shot migration container')).toBeLessThan(
      devDoc.indexOf('full `terraform apply`'),
    );
  });

  it('AC-3, AC-4 & AC-5: aws_queue_metrics, KMS SNS alarms (R-4, R-11, R-12), and production WAFv2 with SizeRestrictions_BODY override & log policy (R-3, R-5)', () => {
    const qmMain = readRepoFile('infra/terraform/modules/aws_queue_metrics/main.tf');
    const qmVars = readRepoFile('infra/terraform/modules/aws_queue_metrics/variables.tf');
    const dataMain = readRepoFile('infra/terraform/modules/aws_data/main.tf');
    const stackMain = readRepoFile('infra/terraform/modules/aws_stack/main.tf');
    const appMain = readRepoFile('infra/terraform/modules/aws_app/main.tf');
    const stagingMain = readRepoFile('infra/terraform/envs/staging/main.tf');
    const prodMain = readRepoFile('infra/terraform/envs/production/main.tf');

    // Queue metrics Lambda + Scheduler + QueueReady autoscaling + X-Ray write policy (R-12)
    expect(qmMain).toContain('resource "aws_lambda_function" "queue_metrics"');
    expect(qmMain).toContain('AWSXRayDaemonWriteAccess');
    expect(qmMain).toContain('resource "aws_scheduler_schedule" "queue_metrics"');
    expect(qmMain).toContain('schedule_expression = "rate(1 minute)"');
    expect(qmMain).toContain('variable = "cloudwatch:namespace"');
    expect(qmMain).toContain('resource "aws_appautoscaling_policy" "processing_queue_depth"');
    expect(qmMain).toContain('metric_name = "QueueReady"');
    expect(qmVars).toContain('default     = "import.commands.q"');
    expect(qmVars).toContain('default     = "import.commands.dlq"');

    // KMS-encrypted SNS + KMS CloudWatch alarm publish policy (R-4) + all 6 §10.5 alarms across all 3 ECS services (R-11)
    expect(dataMain).toContain('cloudwatch.amazonaws.com');
    expect(dataMain).toContain('AllowCloudWatchAlarmsPublishToEncryptedSns');
    expect(qmMain).toContain('resource "aws_sns_topic" "alerts"');
    expect(qmMain).toContain('kms_master_key_id = var.kms_key_arn');
    expect(qmMain).toContain('resource "aws_cloudwatch_metric_alarm" "dlq_depth"');
    expect(qmMain).toContain('resource "aws_cloudwatch_metric_alarm" "alb_5xx"');
    expect(qmMain).toContain('resource "aws_cloudwatch_metric_alarm" "ecs_task_restarts"');
    expect(qmMain).toContain('for_each            = var.ecs_service_names');
    expect(qmMain).toContain('resource "aws_cloudwatch_metric_alarm" "rds_cpu"');
    expect(qmMain).toContain('resource "aws_cloudwatch_metric_alarm" "rds_free_storage"');
    expect(qmMain).toContain('resource "aws_cloudwatch_metric_alarm" "mq_memory"');

    // Wired into aws_stack
    expect(stackMain).toContain('module "queue_metrics"');
    expect(stackMain).toContain('source = "../aws_queue_metrics"');
    expect(stackMain).toContain('ecs_service_names             = module.app.service_names');

    // WAFv2 conditional on enable_waf (off in staging, on in production) with SizeRestrictions_BODY count override (R-3) and log policy (R-5)
    expect(appMain).toContain('resource "aws_wafv2_web_acl" "public"');
    expect(appMain).toContain('count       = var.enable_waf ? 1 : 0');
    expect(appMain).toContain('AWSManagedRulesCommonRuleSet');
    expect(appMain).toContain('name = "SizeRestrictions_BODY"');
    expect(appMain).toContain('AWSManagedRulesKnownBadInputsRuleSet');
    // WAF is CLOUDFRONT-scoped in us-east-1 and attached via the distribution's web_acl_id (no regional ALB association)
    expect(appMain).toContain('scope       = "CLOUDFRONT"');
    expect(appMain).toContain('provider    = aws.us_east_1');
    expect(appMain).not.toContain('resource "aws_wafv2_web_acl_association" "public"');
    expect(appMain).toContain('resource "aws_cloudwatch_log_resource_policy" "waf"');
    expect(appMain).toContain('delivery.logs.amazonaws.com');
    expect(appMain).toContain('resource "aws_wafv2_web_acl_logging_configuration" "public"');
    expect(stagingMain).toContain('enable_waf          = false');
    expect(prodMain).toContain('enable_waf          = true');
  });

  it('AC-6: infra/terraform/bootstrap uses local state, KMS versioned S3 state bucket, GitHub OIDC provider, aligned dev/staging/prod OIDC subjects (R-2), and ECR auth token (R-7)', () => {
    const versions = readRepoFile('infra/terraform/bootstrap/versions.tf');
    const main = readRepoFile('infra/terraform/bootstrap/main.tf');
    const example = readRepoFile('infra/terraform/bootstrap/terraform.tfvars.example');

    expect(versions).toContain('backend "local"');
    expect(versions).toContain('hashicorp/aws');
    expect(main).toContain('resource "aws_kms_key" "tfstate"');
    expect(main).toContain('enable_key_rotation     = true');
    expect(main).toContain('resource "aws_s3_bucket" "tfstate"');
    expect(main).toContain('resource "aws_s3_bucket_public_access_block" "tfstate"');
    expect(main).toContain('status = "Enabled"');
    expect(main).toContain('aws:SecureTransport');
    expect(main).toContain('resource "aws_iam_openid_connect_provider" "github"');
    expect(main).toContain('https://token.actions.githubusercontent.com');
    expect(main).toContain('token.actions.githubusercontent.com:aud');
    expect(main).toContain('token.actions.githubusercontent.com:sub');
    expect(main).toContain('resource "aws_iam_role" "github_plan"');
    expect(main).toContain('resource "aws_iam_role" "github_provision"');
    expect(main).toContain('resource "aws_iam_role" "github_deploy"');
    expect(main).toContain('environment:dev');
    expect(main).toContain('environment:staging');
    expect(main).toContain('environment:production');
    expect(main).toContain('ecr:GetAuthorizationToken');
    expect(example).toContain('github_repository');
  });

  it('AC-7: CI/CD workflows pass structural YAML hygiene, safe env-based interpolation (R-6), valid needs.<job>.outputs refs (R-1), unified ACM vars (R-10), and migration-before-rollout order (R-8, R-9)', () => {
    const workflowFiles = [
      '.github/workflows/ci.yml',
      '.github/workflows/terraform-plan.yml',
      '.github/workflows/deploy-dev.yml',
      '.github/workflows/deploy-aws.yml',
    ];

    for (const file of workflowFiles) {
      const content = readRepoFile(file);
      // Structural YAML hygiene: no tab indentation, has top-level name/on/permissions/jobs
      expect(content).not.toMatch(/^\t/m);
      expect(content).toMatch(/^name:\s+.+/m);
      expect(content).toMatch(/^on:/m);
      expect(content).toMatch(/^permissions:/m);
      expect(content).toMatch(/^jobs:/m);

      // R-1: every `needs.<job>.<prop>` reference must access `.outputs.` or `.result`
      const needsRefs = content.matchAll(/\bneeds\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)/g);
      for (const match of needsRefs) {
        expect(['outputs', 'result']).toContain(match[2]);
      }

      // GitHub Actions forbids referencing `matrix.*` in a job-level `if:` condition
      const jobLevelIfs = content.matchAll(/^ {4}if:\s*(.+)$/gm);
      for (const match of jobLevelIfs) {
        expect(match[1]).not.toContain('matrix.');
      }

      // R-6: never interpolate untrusted inputs/refs/secrets directly inside `run:` shell bodies
      for (const runBlock of extractWorkflowRunBlocks(content)) {
        expect(runBlock).not.toMatch(/\$\{\{\s*(inputs|secrets)\./);
        expect(runBlock).not.toMatch(/\$\{\{\s*github\.(ref_name|base_ref|head_ref)/);
      }
    }

    const ci = readRepoFile('.github/workflows/ci.yml');
    const planWf = readRepoFile('.github/workflows/terraform-plan.yml');
    const devWf = readRepoFile('.github/workflows/deploy-dev.yml');
    const awsWf = readRepoFile('.github/workflows/deploy-aws.yml');

    for (const root of [
      'infra/terraform/envs/local',
      'infra/terraform/envs/dev',
      'infra/terraform/envs/staging',
      'infra/terraform/envs/production',
      'infra/terraform/bootstrap',
    ]) {
      expect(ci).toContain(root);
    }

    // R-10 & P7-13: CloudFront edge needs no ACM ARN; optional custom-domain vars; credentialless PR validate + trusted dispatch plan
    expect(planWf).not.toContain('ACM_CERT_ARN');
    expect(planWf).toContain('STAGING_CUSTOM_DOMAIN');
    expect(planWf).toContain('PRODUCTION_CLOUDFRONT_CERT_ARN');
    expect(planWf).toContain('pull_request:');
    expect(planWf).toContain('workflow_dispatch:');
    expect(planWf).toContain('id-token: write');

    // Dev VPS ordering: backing stores -> one-shot migration -> full rollout (R-1, R-2, R-6)
    expect(devWf).toContain('environment: dev');
    expect(devWf).toContain('needs.build-and-push-ghcr.outputs.image_tag');
    const devBackingIdx = devWf.indexOf('-target=module.runtime.docker_container.postgres');
    const devMigrateIdx = devWf.indexOf(
      'docker run --rm --network bankrec-dev --env-file /dev/stdin',
    );
    const devFinalApplyIdx = devWf.lastIndexOf(
      'terraform -chdir=infra/terraform/envs/dev apply -auto-approve -input=false',
    );
    expect(devBackingIdx).toBeGreaterThan(-1);
    expect(devMigrateIdx).toBeGreaterThan(devBackingIdx);
    expect(devFinalApplyIdx).toBeGreaterThan(devMigrateIdx);

    // AWS staging & production ordering: provision infra+ECR+cluster -> push ECR -> ECS RunTask migrate -> ECS service rollout (R-6, R-8, P7-19)
    expect(awsWf).toContain("tags:\n      - 'v*'");
    expect(awsWf).toContain('environment: staging-provision');
    expect(awsWf).toContain('environment: staging');
    expect(awsWf).toContain('environment: production-provision');
    expect(awsWf).toContain('environment: production');
    for (const env of ['staging', 'production'] as const) {
      const preApplyIdx = awsWf.indexOf(
        `terraform -chdir=infra/terraform/envs/${env} apply -auto-approve -input=false \\\n            -target=module.stack.module.network`,
      );
      const ecrTargetIdx = awsWf.indexOf(
        `-target=module.stack.module.app.aws_ecr_repository.services`,
        preApplyIdx,
      );
      const clusterTargetIdx = awsWf.indexOf(
        `-target=module.stack.module.app.aws_ecs_cluster.this`,
        preApplyIdx,
      );
      const pushIdx = awsWf.indexOf(
        `docker push "\${ECR_REGISTRY}/${env}/bankrec/migrate:`,
        preApplyIdx,
      );
      const runTaskIdx = awsWf.indexOf('aws ecs run-task', pushIdx);
      const updateServiceIdx = awsWf.indexOf('aws ecs update-service', runTaskIdx);
      const waitStableIdx = awsWf.indexOf('aws ecs wait services-stable', updateServiceIdx);
      expect(preApplyIdx).toBeGreaterThan(-1);
      expect(ecrTargetIdx).toBeGreaterThan(preApplyIdx);
      expect(clusterTargetIdx).toBeGreaterThan(preApplyIdx);
      expect(pushIdx).toBeGreaterThan(clusterTargetIdx);
      expect(runTaskIdx).toBeGreaterThan(pushIdx);
      expect(updateServiceIdx).toBeGreaterThan(runTaskIdx);
      expect(waitStableIdx).toBeGreaterThan(updateServiceIdx);
    }
  });

  it('AC-11: all three NestJS services wire MetricsModule and neither Caddy nor ALB routes /metrics publicly', () => {
    const identityApp = readRepoFile('apps/identity-service/src/app.module.ts');
    const importApp = readRepoFile('apps/import-service/src/app.module.ts');
    const processingApp = readRepoFile('apps/processing-service/src/app.module.ts');
    const runtimeDocker = readRepoFile('infra/terraform/modules/runtime_docker/main.tf');
    const awsApp = readRepoFile('infra/terraform/modules/aws_app/main.tf');

    expect(identityApp).toContain("MetricsModule.forRoot({\n          service: 'identity-service'");
    expect(importApp).toContain("MetricsModule.forRoot({\n          service: 'import-service'");
    expect(processingApp).toContain("MetricsModule.forRoot({\n      service: 'processing-service'");

    // Edge proxies must NOT forward /metrics
    expect(runtimeDocker).not.toContain('handle /metrics');
    expect(awsApp).not.toContain('"/metrics"');
  });

  it('AC-13: docs/presigned-multipart-upload.md documents sequence, API contracts, checksum strategies, security, trade-offs, and is linked in README.md', () => {
    const design = readRepoFile('docs/presigned-multipart-upload.md');
    const readme = readRepoFile('README.md');

    expect(design).toContain('```mermaid');
    expect(design).toContain('sequenceDiagram');
    expect(design).toContain('POST /v1/imports/multipart/init');
    expect(design).toContain('POST /v1/imports/{jobId}/multipart/complete');
    expect(design).toContain('POST /v1/imports/{jobId}/multipart/abort');
    expect(design).toContain('pg_advisory_xact_lock');
    expect(design).toContain('ChecksumSHA256');
    expect(design).toContain('AbortMultipartUpload');
    expect(design).toContain('Direct API Streaming');
    expect(readme).toContain('docs/presigned-multipart-upload.md');
    expect(readme).toContain('docs/vps-dev-deployment.md');
  });
});
