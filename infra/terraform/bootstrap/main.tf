data "aws_caller_identity" "current" {}

locals {
  account_id        = data.aws_caller_identity.current.account_id
  state_bucket_name = "${var.state_bucket_prefix}-${local.account_id}"

  deploy_envs = {
    dev = {
      sub       = "repo:${var.github_repository}:environment:dev"
      state_key = "dev/terraform.tfstate"
      aws_ecs   = false
    }
    staging = {
      sub       = "repo:${var.github_repository}:environment:staging"
      state_key = "staging/terraform.tfstate"
      aws_ecs   = true
    }
    production = {
      sub       = "repo:${var.github_repository}:environment:production"
      state_key = "production/terraform.tfstate"
      aws_ecs   = true
    }
  }
}

# --- KMS CMK for Terraform State Bucket (§10.6) ------------------------------

data "aws_iam_policy_document" "tfstate_kms" {
  statement {
    sid       = "EnableRootAccountPermissions"
    effect    = "Allow"
    actions   = ["kms:*"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${local.account_id}:root"]
    }
  }
}

resource "aws_kms_key" "tfstate" {
  description             = "KMS key encrypting BankRec Terraform remote state"
  deletion_window_in_days = 30
  enable_key_rotation     = true
  policy                  = data.aws_iam_policy_document.tfstate_kms.json
}

resource "aws_kms_alias" "tfstate" {
  name          = "alias/bankrec-tfstate"
  target_key_id = aws_kms_key.tfstate.key_id
}

# --- Versioned, KMS-Encrypted S3 Remote State Bucket (§10.6) -----------------
# Uses Terraform >= 1.10 native S3 lockfiles (`use_lockfile = true`), so no DynamoDB lock table is required.

resource "aws_s3_bucket" "tfstate" {
  bucket = local.state_bucket_name

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "tfstate" {
  bucket                  = aws_s3_bucket.tfstate.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.tfstate.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id

  rule {
    id     = "cleanup-multipart-and-old-state-versions"
    status = "Enabled"

    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }

    noncurrent_version_expiration {
      noncurrent_days = var.noncurrent_version_expiration_days
    }
  }
}

data "aws_iam_policy_document" "tfstate_bucket_policy" {
  statement {
    sid     = "DenyInsecureTransport"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      aws_s3_bucket.tfstate.arn,
      "${aws_s3_bucket.tfstate.arn}/*",
    ]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id
  policy = data.aws_iam_policy_document.tfstate_bucket_policy.json
}

# --- GitHub Actions OIDC Identity Provider (§10.6) ---------------------------

resource "aws_iam_openid_connect_provider" "github" {
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = var.github_oidc_thumbprints
}

# --- Read-Only Pull Request Plan Role (§10.6, §10.7) -------------------------

data "aws_iam_policy_document" "github_plan_assume" {
  statement {
    sid     = "GitHubPullRequestOidc"
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repository}:pull_request"]
    }
  }
}

resource "aws_iam_role" "github_plan" {
  name                 = "bankrec-github-terraform-plan"
  assume_role_policy   = data.aws_iam_policy_document.github_plan_assume.json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "github_plan_readonly" {
  role       = aws_iam_role.github_plan.name
  policy_arn = "arn:aws:iam::aws:policy/ReadOnlyAccess"
}

data "aws_iam_policy_document" "github_plan_state_lock" {
  statement {
    sid    = "ReadStateAndWriteLockfile"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
    ]
    resources = [
      "${aws_s3_bucket.tfstate.arn}/*.tflock",
    ]
  }

  statement {
    sid       = "ReadTerraformStateObjects"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.tfstate.arn}/*/terraform.tfstate"]
  }

  statement {
    sid       = "ListStateBucket"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.tfstate.arn]
  }

  statement {
    sid    = "KmsForStateAndLockfile"
    effect = "Allow"
    actions = [
      "kms:Decrypt",
      "kms:Encrypt",
      "kms:GenerateDataKey",
    ]
    resources = [aws_kms_key.tfstate.arn]
  }
}

resource "aws_iam_role_policy" "github_plan_state_lock" {
  name   = "bankrec-github-plan-state-lock"
  role   = aws_iam_role.github_plan.id
  policy = data.aws_iam_policy_document.github_plan_state_lock.json
}

# --- Per-Environment GitHub Actions Deploy Roles (§10.6, §10.7) --------------

data "aws_iam_policy_document" "github_deploy_assume" {
  for_each = local.deploy_envs

  statement {
    sid     = "GitHubEnvOidc"
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = [each.value.sub]
    }
  }
}

resource "aws_iam_role" "github_deploy" {
  for_each             = local.deploy_envs
  name                 = "bankrec-github-deploy-${each.key}"
  assume_role_policy   = data.aws_iam_policy_document.github_deploy_assume[each.key].json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "deploy_state_access" {
  for_each = local.deploy_envs

  statement {
    sid       = "ListStateBucket"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.tfstate.arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["${each.key}/*"]
    }
  }

  statement {
    sid    = "ManageEnvStateOnly"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
    ]
    resources = [
      "${aws_s3_bucket.tfstate.arn}/${each.value.state_key}",
      "${aws_s3_bucket.tfstate.arn}/${each.value.state_key}.tflock",
    ]
  }

  statement {
    sid    = "KmsForStateBucket"
    effect = "Allow"
    actions = [
      "kms:Decrypt",
      "kms:Encrypt",
      "kms:GenerateDataKey",
      "kms:DescribeKey",
    ]
    resources = [aws_kms_key.tfstate.arn]
  }
}

resource "aws_iam_role_policy" "deploy_state_access" {
  for_each = local.deploy_envs
  name     = "bankrec-deploy-${each.key}-tfstate"
  role     = aws_iam_role.github_deploy[each.key].id
  policy   = data.aws_iam_policy_document.deploy_state_access[each.key].json
}

# Scoped ECS/ECR deployment policy for AWS environments (staging, production).
# Full Terraform provisioning permissions should be bound to an explicit org permission boundary in production accounts.
data "aws_iam_policy_document" "aws_env_rollout" {
  for_each = { for k, v in local.deploy_envs : k => v if v.aws_ecs }

  # trivy:ignore:AVD-AWS-0057 ecr:GetAuthorizationToken does not support resource-level ARNs in AWS IAM (R-7).
  statement {
    sid       = "EcrAuthorizationToken"
    effect    = "Allow"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }

  statement {
    sid    = "EcrImagePush"
    effect = "Allow"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:CompleteLayerUpload",
      "ecr:DescribeRepositories",
      "ecr:GetDownloadUrlForLayer",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
    ]
    resources = [
      "arn:aws:ecr:${var.region}:${local.account_id}:repository/${each.key}/bankrec/*",
    ]
  }

  statement {
    sid    = "EcsServiceAndMigrationRollout"
    effect = "Allow"
    actions = [
      "ecs:DescribeClusters",
      "ecs:DescribeServices",
      "ecs:DescribeTaskDefinition",
      "ecs:DescribeTasks",
      "ecs:ListTasks",
      "ecs:RunTask",
      "ecs:UpdateService",
    ]
    resources = [
      "arn:aws:ecs:${var.region}:${local.account_id}:cluster/${each.key}-bankrec",
      "arn:aws:ecs:${var.region}:${local.account_id}:service/${each.key}-bankrec/*",
      "arn:aws:ecs:${var.region}:${local.account_id}:task-definition/${each.key}-bankrec-*",
      "arn:aws:ecs:${var.region}:${local.account_id}:task/${each.key}-bankrec/*",
    ]
  }

  statement {
    sid     = "PassEnvTaskRoles"
    effect  = "Allow"
    actions = ["iam:PassRole"]
    resources = [
      "arn:aws:iam::${local.account_id}:role/${each.key}-bankrec-*",
    ]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "aws_env_rollout" {
  for_each = data.aws_iam_policy_document.aws_env_rollout
  name     = "bankrec-deploy-${each.key}-ecs-ecr"
  role     = aws_iam_role.github_deploy[each.key].id
  policy   = each.value.json
}
