import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function readRepoFile(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

describe('P5-02..P5-04 CI, Dependabot & Terraform Configuration Contracts', () => {
  it('AC-7: .github/workflows/ci.yml enforces least-privilege permissions and all §10.7 PR gates', () => {
    const ci = readRepoFile('.github/workflows/ci.yml');

    expect(ci).toContain('pull_request:');
    expect(ci).toContain('push:');
    expect(ci).toMatch(/permissions:\s*\n\s*contents:\s*read/);
    expect(ci).toContain('pnpm install --frozen-lockfile');
    expect(ci).toContain('pnpm build');
    expect(ci).toContain('pnpm lint');
    expect(ci).toContain('pnpm typecheck');
    expect(ci).toContain('pnpm format:check');
    expect(ci).toContain('pnpm test:unit');
    expect(ci).toContain('pnpm test:testcontainers');
    expect(ci).toContain('docker compose build');
    expect(ci).toContain('aquasecurity/trivy-action');
    expect(ci).toContain('scan-type: image');
    expect(ci).toContain('terraform fmt -check -recursive infra/terraform');
    expect(ci).toContain('init -backend=false');
    expect(ci).toContain('terraform -chdir="${env_dir}" validate');
    expect(ci).toContain('tflint --recursive');
    expect(ci).toContain('scan-type: config');
  });

  it('AC-8: .github/dependabot.yml monitors npm, github-actions, docker, and terraform weekly', () => {
    const dependabot = readRepoFile('.github/dependabot.yml');

    expect(dependabot).toContain('version: 2');
    expect(dependabot).toContain('package-ecosystem: npm');
    expect(dependabot).toContain('package-ecosystem: github-actions');
    expect(dependabot).toContain('package-ecosystem: docker');
    expect(dependabot).toContain('package-ecosystem: terraform');
    expect(dependabot).toContain('interval: weekly');
  });

  it('AC-9 & AC-10: runtime_docker and envs/local enforce parity with compose and security guardrails', () => {
    const modMain = readRepoFile('infra/terraform/modules/runtime_docker/main.tf');
    const modVars = readRepoFile('infra/terraform/modules/runtime_docker/variables.tf');
    const modVersions = readRepoFile('infra/terraform/modules/runtime_docker/versions.tf');
    const localMain = readRepoFile('infra/terraform/envs/local/main.tf');
    const localExample = readRepoFile('infra/terraform/envs/local/terraform.tfvars.example');

    expect(modVersions).toContain('kreuzwerker/docker');
    expect(modVersions).toContain('~> 3.0');
    expect(modVars).toContain('default     = "127.0.0.1"');
    expect(modVars).toContain('default     = "postgres:18"');
    expect(modVars).toContain('default     = "rabbitmq:4.2-management"');
    expect(modVars).toContain('default     = "chrislusf/seaweedfs:4.59"');
    expect(modVars).toContain('sensitive   = true');
    expect(modMain).toContain('/var/lib/postgresql');
    expect(modMain).toContain('/etc/rabbitmq/conf.d/20-bankrec.conf');
    expect(modMain).toContain('publish_port = false');
    expect(modMain).toContain('for_each = var.run_apps_in_containers ? local.apps : {}');
    expect(modMain).toContain('resource "docker_image" "app"');
    expect(modMain).toContain('resource "docker_container" "caddy"');
    expect(modMain).toContain('domain must be non-empty when enable_tls is true');
    expect(localMain).toContain('backend "local"');
    expect(localMain).toContain('bind_ip                = "127.0.0.1"');
    expect(localMain).toContain('run_apps_in_containers = false');
    expect(localMain).toContain('docker/rabbitmq/rabbitmq.conf');
    expect(localExample).toContain('postgres_password');
    expect(localExample).toContain('rabbitmq_password');
  });

  it('AC-11 & AC-12: staging and production env roots match §10.5 variable table and use S3 use_lockfile backend', () => {
    const staging = readRepoFile('infra/terraform/envs/staging/main.tf');
    const production = readRepoFile('infra/terraform/envs/production/main.tf');

    for (const [content, expectedKey] of [
      [staging, 'staging/terraform.tfstate'],
      [production, 'production/terraform.tfstate'],
    ] as const) {
      expect(content).toContain('required_version = ">= 1.10"');
      expect(content).toContain('hashicorp/aws');
      expect(content).toContain('~> 6.0');
      expect(content).toContain('backend "s3"');
      expect(content).toContain(`key          = "${expectedKey}"`);
      expect(content).toContain('encrypt      = true');
      expect(content).toContain('use_lockfile = true');
      expect(content).toContain('source = "../../modules/aws_stack"');
    }

    // §10.5 staging table
    expect(staging).toContain('nat_gateway_mode    = "single"');
    expect(staging).toContain('db_instance_class   = "db.t4g.medium"');
    expect(staging).toContain('db_multi_az         = false');
    expect(staging).toContain('db_backup_days      = 7');
    expect(staging).toContain('deletion_protection = false');
    expect(staging).toContain('mq_deployment_mode  = "SINGLE_INSTANCE"');
    expect(staging).toContain('mq_instance_type    = "mq.m7g.medium"');
    expect(staging).toContain('processing_min      = 1');
    expect(staging).toContain('processing_max      = 3');
    expect(staging).toContain('enable_waf          = false');
    expect(staging).toContain('s3_versioning       = false');

    // §10.5 production table
    expect(production).toContain('nat_gateway_mode    = "per_az"');
    expect(production).toContain('db_instance_class   = "db.m7g.large"');
    expect(production).toContain('db_multi_az         = true');
    expect(production).toContain('db_backup_days      = 35');
    expect(production).toContain('deletion_protection = true');
    expect(production).toContain('mq_deployment_mode  = "CLUSTER_MULTI_AZ"');
    expect(production).toContain('mq_instance_type    = "mq.m7g.large"');
    expect(production).toContain('processing_min      = 2');
    expect(production).toContain('processing_max      = 10');
    expect(production).toContain('enable_waf          = true');
    expect(production).toContain('s3_versioning       = true');
  });

  it('AC-13: AWS modules enforce private data tier, S3 gateway endpoint, stopTimeout=120, and least-privilege IAM', () => {
    const netMain = readRepoFile('infra/terraform/modules/aws_network/main.tf');
    const netVars = readRepoFile('infra/terraform/modules/aws_network/variables.tf');
    const dataMain = readRepoFile('infra/terraform/modules/aws_data/main.tf');
    const dataVars = readRepoFile('infra/terraform/modules/aws_data/variables.tf');
    const appMain = readRepoFile('infra/terraform/modules/aws_app/main.tf');
    const appVars = readRepoFile('infra/terraform/modules/aws_app/variables.tf');
    const stackVersions = readRepoFile('infra/terraform/modules/aws_stack/versions.tf');
    const stackMain = readRepoFile('infra/terraform/modules/aws_stack/main.tf');

    // R-1: aws_stack declares required_providers only to accept and pass through the
    // us_east_1 alias (CloudFront-scoped WAF) to aws_app via the module providers map.
    expect(stackVersions).toContain('configuration_aliases = [aws.us_east_1]');
    expect(stackMain).toContain('aws.us_east_1 = aws.us_east_1');

    // Network: S3 Gateway endpoint, private data tier, processing reachable only from import, confused-deputy guards (R-4)
    expect(netMain).toContain('resource "aws_vpc_endpoint" "s3"');
    expect(netMain).toContain('vpc_endpoint_type = "Gateway"');
    expect(netMain).toContain(
      'resource "aws_vpc_security_group_ingress_rule" "processing_from_import"',
    );
    expect(netMain).toContain('variable = "kms:EncryptionContext:aws:logs:arn"');
    expect(netMain).toContain('variable = "aws:SourceAccount"');
    expect(netVars).toContain('contains(["single", "per_az"], var.nat_gateway_mode)');

    // Data: RDS PG 18 & MQ RabbitMQ 4.2 private + encrypted + S3 Public Access Block + 7-day abort multipart + KMS condition (R-4)
    expect(dataMain).toContain('storage_encrypted               = true');
    expect(dataMain).toContain('manage_master_user_password     = true');
    expect(dataMain).toContain('publicly_accessible             = false');
    expect(dataMain).toContain('publicly_accessible        = false');
    expect(dataMain).toContain('variable = "kms:EncryptionContext:aws:logs:arn"');
    expect(dataMain).toContain('resource "aws_s3_bucket_public_access_block" "imports"');
    expect(dataMain).toContain('block_public_acls       = true');
    expect(dataMain).toContain('restrict_public_buckets = true');
    expect(dataMain).toContain('days_after_initiation = 7');
    expect(dataVars).toContain(
      'contains(["SINGLE_INSTANCE", "CLUSTER_MULTI_AZ"], var.mq_deployment_mode)',
    );

    // App: ALB HTTPS + raised idle_timeout, Service Connect internal HTTP, stopTimeout=120, /tmp mount (R-2),
    // s3:ListBucket for HeadBucket (R-3), aws:SourceAccount (R-4), ignore_changes=[desired_count] (R-10)
    expect(appVars).toContain('var.alb_idle_timeout >= 60 && var.alb_idle_timeout <= 4000');
    expect(appMain).toContain('stopTimeout            = 120');
    expect(appMain).toContain('containerPath = "/tmp"');
    expect(appMain).toContain('actions   = ["s3:ListBucket"]');
    expect(appMain).toContain('variable = "aws:SourceAccount"');
    expect(appMain).toContain('ignore_changes = [desired_count, task_definition]');
    expect(appMain).toContain('service_connect_configuration');
    expect(appMain).toContain('discovery_name = "processing-service"');
    expect(appMain).toContain('actions   = ["s3:GetObject"]');
    expect(appMain).toContain('resources = ["${var.imports_bucket_arn}/imports/*"]');
    expect(appMain).toContain('image_tag_mutability = "IMMUTABLE"');
  });
});
