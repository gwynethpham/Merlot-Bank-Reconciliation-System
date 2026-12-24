import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readRepoFile(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

describe('Phase 7 — Infrastructure, Security & Supply-Chain Contracts (P7-12, P7-13, P7-14, P7-19, P7-20)', () => {
  it('AC-12 (P7-12): SeaweedFS uses pinned image tag and fails closed without explicit identities in Compose & Terraform', () => {
    const compose = readRepoFile('docker-compose.yml');
    const entrypoint = readRepoFile('docker/seaweedfs/entrypoint.sh');
    const runtimeMain = readRepoFile('infra/terraform/modules/runtime_docker/main.tf');
    const runtimeVars = readRepoFile('infra/terraform/modules/runtime_docker/variables.tf');

    expect(compose).toContain('image: chrislusf/seaweedfs:4.59');
    expect(compose).not.toContain('chrislusf/seaweedfs:latest');
    expect(compose).toContain('bankrec-seaweedfs-entrypoint.sh');
    // R-12: processing-service uses read-only S3_PROCESSING_* fallback, while import-service MUST use write-capable S3_ACCESS_KEY/S3_SECRET_KEY.
    const processingComposeBlock = compose.slice(
      compose.indexOf('  processing-service:'),
      compose.indexOf('  import-service:'),
    );
    const importComposeBlock = compose.slice(compose.indexOf('  import-service:'));
    expect(processingComposeBlock).toContain('S3_PROCESSING_ACCESS_KEY');
    expect(processingComposeBlock).toContain('S3_PROCESSING_SECRET_KEY');
    expect(importComposeBlock).toContain(
      'S3_ACCESS_KEY: ${S3_ACCESS_KEY:?S3_ACCESS_KEY is required}',
    );
    expect(importComposeBlock).toContain(
      'S3_SECRET_KEY: ${S3_SECRET_KEY:?S3_SECRET_KEY is required}',
    );
    expect(importComposeBlock).not.toContain('S3_PROCESSING_ACCESS_KEY');
    expect(importComposeBlock).not.toContain('S3_PROCESSING_SECRET_KEY');

    expect(runtimeVars).toContain('default     = "chrislusf/seaweedfs:4.59"');
    expect(runtimeVars).not.toContain('chrislusf/seaweedfs:latest');
    expect(runtimeVars).toContain('!endswith(var.seaweedfs_image, ":latest")');
    expect(runtimeMain).toContain('-s3.config=/etc/seaweedfs/s3.json');
    expect(runtimeMain).toContain('actions = ["Read", "List"]');
    // R-10: reject incomplete s3_processing_* credential pairs in Terraform runtime_docker
    expect(runtimeMain).toContain(
      'local.has_processing_s3_access == local.has_processing_s3_secret',
    );

    expect(entrypoint).toContain('SeaweedFS S3 fail-closed');
    // Execute entrypoint.sh with empty env and verify it exits non-zero immediately (fail-closed).
    const res = spawnSync('/bin/sh', [path.join(REPO_ROOT, 'docker/seaweedfs/entrypoint.sh')], {
      env: { PATH: process.env['PATH'] ?? '' },
      encoding: 'utf8',
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('fail-closed');
  });

  it('AC-13 (P7-13): PR Terraform checks are credentialless and credentialed plans use trusted environment-scoped OIDC without ReadOnlyAccess', () => {
    const planWf = readRepoFile('.github/workflows/terraform-plan.yml');
    const bootstrapMain = readRepoFile('infra/terraform/bootstrap/main.tf');

    // Top-level permissions must NOT request id-token: write; only trusted-plan job requests it.
    const jobsSplit = planWf.split('\njobs:');
    expect(jobsSplit[0]).not.toContain('id-token: write');
    const prValidateSection = planWf.slice(
      planWf.indexOf('validate-pr:'),
      planWf.indexOf('trusted-plan:'),
    );
    expect(prValidateSection).not.toContain('id-token: write');
    expect(prValidateSection).not.toContain('configure-aws-credentials');
    expect(prValidateSection).toContain('init -backend=false');

    const trustedSection = planWf.slice(planWf.indexOf('trusted-plan:'));
    expect(trustedSection).toContain("github.event_name == 'workflow_dispatch'");
    expect(trustedSection).toContain('environment: ${{ inputs.environment }}-plan');
    expect(trustedSection).toContain('-backend-config="bucket=${TF_STATE_BUCKET}"');

    // Bootstrap OIDC plan roles: per-env, no pull_request subject, no blanket ReadOnlyAccess, no SecretsManager value read.
    expect(bootstrapMain).not.toContain(':pull_request');
    expect(bootstrapMain).not.toContain('arn:aws:iam::aws:policy/ReadOnlyAccess');
    expect(bootstrapMain).toContain('environment:staging-plan');
    expect(bootstrapMain).toContain('environment:production-plan');
    expect(bootstrapMain).not.toContain('"secretsmanager:GetSecretValue"');

    // R-10: docs/instruction.md §10.7 table reflects credentialless PR checks + trusted manual plan.
    const instruction = readRepoFile('docs/instruction.md');
    expect(instruction).not.toContain('plan for changed envs (needs OIDC role)');
    expect(instruction).toContain('credentialless `fmt`/`validate`');
  });

  it('AC-14 (P7-14, R-4, R-5): Non-local TLS terminates on all runtime_docker backends, keeps Envoy loopback http:// in aws_app, and documents trust boundary', () => {
    const runtimeMain = readRepoFile('infra/terraform/modules/runtime_docker/main.tf');
    const awsAppMain = readRepoFile('infra/terraform/modules/aws_app/main.tf');
    const identityMain = readRepoFile('apps/identity-service/src/main.ts');
    const importMain = readRepoFile('apps/import-service/src/main.ts');
    const processingMain = readRepoFile('apps/processing-service/src/main.ts');
    const instruction = readRepoFile('docs/instruction.md');
    const vpsDoc = readRepoFile('docs/vps-dev-deployment.md');

    // R-4: All 6 runtime_docker internal backends terminate TLS when enable_internal_tls = true
    expect(runtimeMain).toContain('var.enable_internal_tls');
    expect(runtimeMain).toContain('NODE_EXTRA_CA_CERTS=/etc/bankrec/tls/ca.crt');
    expect(runtimeMain).toContain('"-c", "ssl=on"');
    expect(runtimeMain).toContain('/etc/rabbitmq/conf.d/30-bankrec-tls.conf');
    expect(runtimeMain).toContain('-s3.cert.file=/etc/bankrec/tls/seaweedfs.crt');
    expect(runtimeMain).toContain('TLS_CERT_PATH=/etc/bankrec/tls/identity-service.crt');
    expect(runtimeMain).toContain('TLS_CERT_PATH=/etc/bankrec/tls/import-service.crt');
    expect(runtimeMain).toContain('TLS_CERT_PATH=/etc/bankrec/tls/processing-service.crt');
    expect(runtimeMain).toContain('tls_trusted_ca_certs /etc/bankrec/tls/ca.crt');
    expect(identityMain).toContain('TLS_CERT_PATH');
    expect(identityMain).toContain('httpsOptions');
    expect(importMain).toContain('TLS_CERT_PATH');
    expect(importMain).toContain('httpsOptions');
    expect(processingMain).toContain('TLS_CERT_PATH');
    expect(processingMain).toContain('httpsOptions');

    // R-5: aws_app keeps http:// to local Service Connect Envoy proxy & validates PCA/role pair together
    expect(awsAppMain).toContain('service_connect_tls_pca_arn');
    expect(awsAppMain).toContain('aws_pca_authority_arn');
    expect(awsAppMain).toContain('value = "http://identity-service:3001/.well-known/jwks.json"');
    expect(awsAppMain).toContain('value = "http://processing-service:3003"');
    expect(awsAppMain).toContain(
      'local.service_connect_tls_pca_set == local.service_connect_tls_role_set',
    );
    expect(awsAppMain).toContain('ignore_changes = [task_definition]');

    expect(instruction).toContain('Non-local transport inventory');
    expect(vpsDoc).toContain('enable_internal_tls');
  });

  it('AC-19 (P7-19, R-6): Remote backends remove placeholder bucket and deploy-aws cleanly separates provision (terraform apply) vs rollout (ECS API only)', () => {
    for (const env of ['dev', 'staging', 'production']) {
      const mainTf = readRepoFile(`infra/terraform/envs/${env}/main.tf`);
      expect(mainTf).not.toContain('<account-id>');
      expect(mainTf).toContain('backend "s3"');
      expect(mainTf).toContain('use_lockfile = true');
    }

    const deployAws = readRepoFile('.github/workflows/deploy-aws.yml');
    const bootstrapMain = readRepoFile('infra/terraform/bootstrap/main.tf');
    const bootstrapOutputs = readRepoFile('infra/terraform/bootstrap/outputs.tf');

    expect(deployAws).toContain('provision-staging:');
    expect(deployAws).toContain('deploy-staging:');
    expect(deployAws).toContain('provision-production:');
    expect(deployAws).toContain('deploy-production:');
    expect(deployAws).toContain('AWS_STAGING_PROVISION_ROLE_ARN');
    expect(deployAws).toContain('AWS_STAGING_DEPLOY_ROLE_ARN');
    expect(deployAws).toContain('AWS_PRODUCTION_PROVISION_ROLE_ARN');
    expect(deployAws).toContain('AWS_PRODUCTION_DEPLOY_ROLE_ARN');
    expect(deployAws).toContain('-backend-config="bucket=${TF_STATE_BUCKET}"');

    // R-6 & R-14: provision-* supplies required TF_VAR_image_tag + optional CloudFront custom domain vars,
    // while deploy-staging and deploy-production NEVER execute `terraform apply`
    const provisionStagingSection = deployAws.slice(
      deployAws.indexOf('provision-staging:'),
      deployAws.indexOf('deploy-staging:'),
    );
    const deployStagingSection = deployAws.slice(
      deployAws.indexOf('deploy-staging:'),
      deployAws.indexOf('provision-production:'),
    );
    const provisionProdSection = deployAws.slice(
      deployAws.indexOf('provision-production:'),
      deployAws.indexOf('deploy-production:'),
    );
    const deployProdSection = deployAws.slice(deployAws.indexOf('deploy-production:'));
    expect(provisionStagingSection).toContain('TF_VAR_image_tag:');
    expect(provisionStagingSection).toContain('TF_VAR_custom_domain:');
    expect(provisionStagingSection).not.toContain('TF_VAR_acm_certificate_arn');
    expect(provisionProdSection).toContain('TF_VAR_image_tag:');
    expect(provisionProdSection).toContain('TF_VAR_custom_domain:');
    expect(provisionProdSection).not.toContain('TF_VAR_acm_certificate_arn');
    expect(deployStagingSection).not.toContain(
      'terraform -chdir=' + 'infra/terraform/envs/staging apply',
    );
    expect(deployStagingSection).toContain('aws ecs register-task-definition');
    expect(deployStagingSection).toContain('aws ecs update-service');
    expect(deployProdSection).not.toContain(
      'terraform -chdir=' + 'infra/terraform/envs/production apply',
    );
    expect(deployProdSection).toContain('aws ecs register-task-definition');
    expect(deployProdSection).toContain('aws ecs update-service');

    // R-13: provision_state_access iterates local.aws_envs (unconditional write+lock+KMS),
    // while deploy_state_access iterates local.deploy_envs (read-only for staging/prod ECS).
    const provisionStateSection = bootstrapMain.slice(
      bootstrapMain.indexOf('data "aws_iam_policy_document" "provision_state_access"'),
      bootstrapMain.indexOf('resource "aws_iam_role_policy" "provision_state_access"'),
    );
    expect(provisionStateSection).not.toContain('each.value.aws_ecs');
    expect(provisionStateSection).toContain('"s3:PutObject"');
    expect(provisionStateSection).toContain('"s3:DeleteObject"');
    expect(provisionStateSection).toContain('"kms:Encrypt"');
    expect(provisionStateSection).toContain('.tflock');

    expect(bootstrapMain).toContain('resource "aws_iam_role" "github_provision"');
    expect(bootstrapMain).toContain('resource "aws_iam_role_policy" "provision_aws_stack"');
    expect(bootstrapMain).toContain('"ecs:RegisterTaskDefinition"');
    expect(bootstrapMain).toContain('"ecs:DescribeTaskDefinition"');
    expect(bootstrapMain).toContain(
      'permissions_boundary = var.provision_permissions_boundary_arn',
    );
    expect(bootstrapOutputs).toContain('output "github_provision_role_arns"');
    expect(bootstrapOutputs).toContain('output "github_plan_role_arns"');
  });

  it('Edge: staging/production expose HTTPS through CloudFront default domain → VPC origin → internal ALB (no ACM/Route 53 required)', () => {
    const appMain = readRepoFile('infra/terraform/modules/aws_app/main.tf');
    const appCloudfront = readRepoFile('infra/terraform/modules/aws_app/cloudfront.tf');
    const appVars = readRepoFile('infra/terraform/modules/aws_app/variables.tf');
    const networkMain = readRepoFile('infra/terraform/modules/aws_network/main.tf');
    const bootstrapMain = readRepoFile('infra/terraform/bootstrap/main.tf');
    const deployAws = readRepoFile('.github/workflows/deploy-aws.yml');

    // Internal ALB in private app subnets, HTTP listener only reachable from CloudFront
    expect(appMain).toContain('internal                   = true');
    expect(appMain).toContain('subnets                    = var.app_subnet_ids');
    expect(appMain).not.toContain('certificate_arn   = var.acm_certificate_arn');
    expect(appVars).not.toContain('variable "acm_certificate_arn"');
    expect(networkMain).toContain('com.amazonaws.global.cloudfront.origin-facing');
    const albSgRules = networkMain.slice(
      networkMain.indexOf('resource "aws_vpc_security_group_ingress_rule" "alb_from_cloudfront"'),
      networkMain.indexOf('resource "aws_vpc_security_group_egress_rule" "alb_to_identity"'),
    );
    expect(albSgRules).not.toContain('0.0.0.0/0');

    // CloudFront VPC origin + uncached, all-viewer-forwarding, HTTPS-only distribution
    expect(appCloudfront).toContain('resource "aws_cloudfront_vpc_origin" "alb"');
    expect(appCloudfront).toContain('vpc_origin_id            = aws_cloudfront_vpc_origin.alb.id');
    expect(appCloudfront).toContain('viewer_protocol_policy   = "https-only"');
    expect(appCloudfront).toContain('name = "Managed-CachingDisabled"');
    expect(appCloudfront).toContain('name = "Managed-AllViewer"');
    expect(appCloudfront).toContain(
      'cloudfront_default_certificate = !local.custom_domain_enabled',
    );
    expect(appCloudfront).toContain(
      'web_acl_id      = var.enable_waf ? aws_wafv2_web_acl.public[0].arn : null',
    );

    // Provisioning role can manage CloudFront and its VPC origin service-linked role
    expect(bootstrapMain).toContain('"cloudfront:*"');
    expect(bootstrapMain).toContain('vpcorigin.cloudfront.amazonaws.com');

    // Rollouts verify the public HTTPS edge end-to-end
    expect(deployAws).toContain('output -raw api_base_url');
    expect(deployAws).toContain('/.well-known/jwks.json');
  });

  it('AC-20 (P7-20): pnpm-workspace.yaml overrides exceljs>uuid to >=11.1.1 (GHSA-w5hq-g745-h8pq)', () => {
    const workspaceYaml = readRepoFile('pnpm-workspace.yaml');
    expect(workspaceYaml).toMatch(/['"]?exceljs>uuid['"]?:\s*['"]?\^11\.1\.1['"]?/);
  });
});
