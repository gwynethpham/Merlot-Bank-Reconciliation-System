data "aws_caller_identity" "current" {}

locals {
  account_id        = data.aws_caller_identity.current.account_id
  state_bucket_name = "${var.state_bucket_prefix}-${local.account_id}"

  # AWS services in modules/aws_stack that create their service-linked role on first use.
  stack_service_linked_role_services = [
    "vpcorigin.cloudfront.amazonaws.com",
    "mq.amazonaws.com",
    "ecs.application-autoscaling.amazonaws.com",
  ]

  # GitHub OIDC `sub` prefix. Repos with the immutable subject enabled emit
  # `repo:<owner>@<owner_id>/<repo>@<repo_id>` instead of `repo:<owner>/<repo>`.
  oidc_sub_prefix = coalesce(var.github_oidc_subject_prefix, "repo:${var.github_repository}")

  deploy_envs = {
    dev = {
      sub       = "${local.oidc_sub_prefix}:environment:dev"
      state_key = "dev/terraform.tfstate"
      aws_ecs   = false
    }
    staging = {
      sub       = "${local.oidc_sub_prefix}:environment:staging"
      state_key = "staging/terraform.tfstate"
      aws_ecs   = true
    }
    production = {
      sub       = "${local.oidc_sub_prefix}:environment:production"
      state_key = "production/terraform.tfstate"
      aws_ecs   = true
    }
  }

  aws_envs = {
    staging = {
      plan_sub      = "${local.oidc_sub_prefix}:environment:staging-plan"
      provision_sub = "${local.oidc_sub_prefix}:environment:staging-provision"
      state_key     = "staging/terraform.tfstate"
    }
    production = {
      plan_sub      = "${local.oidc_sub_prefix}:environment:production-plan"
      provision_sub = "${local.oidc_sub_prefix}:environment:production-provision"
      state_key     = "production/terraform.tfstate"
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

# --- Trusted Per-Environment Terraform Plan Roles (P7-13, §10.6, §10.7) ------
# Untrusted PRs run credentialless validation only. Credentialed plans require
# a protected GitHub Environment (<env>-plan) and are strictly scoped to one env.

data "aws_iam_policy_document" "github_plan_assume" {
  for_each = local.aws_envs

  statement {
    sid     = "GitHubTrustedPlanEnvOidc"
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
      values   = [each.value.plan_sub]
    }
  }
}

resource "aws_iam_role" "github_plan" {
  for_each             = local.aws_envs
  name                 = "bankrec-github-plan-${each.key}"
  assume_role_policy   = data.aws_iam_policy_document.github_plan_assume[each.key].json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "github_plan_state_lock" {
  for_each = local.aws_envs

  statement {
    sid       = "ListEnvStatePrefixOnly"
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
    sid       = "ReadEnvStateObjectOnly"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.tfstate.arn}/${each.value.state_key}"]
  }

  statement {
    sid    = "ManageEnvStateLockfileOnly"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
    ]
    resources = ["${aws_s3_bucket.tfstate.arn}/${each.value.state_key}.tflock"]
  }

  statement {
    sid    = "KmsForStateAndLockfile"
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

resource "aws_iam_role_policy" "github_plan_state_lock" {
  for_each = local.aws_envs
  name     = "bankrec-plan-${each.key}-tfstate"
  role     = aws_iam_role.github_plan[each.key].id
  policy   = data.aws_iam_policy_document.github_plan_state_lock[each.key].json
}

# Scoped read-only metadata refresh for Terraform plan (replaces broad ReadOnlyAccess, P7-13).
# Deliberately excludes secretsmanager:GetSecretValue and s3:GetObject on application buckets.
data "aws_iam_policy_document" "github_plan_describe" {
  for_each = local.aws_envs

  # trivy:ignore:AVD-AWS-0057 AWS Describe/List/Get metadata actions for Terraform refresh do not support per-resource ARNs.
  statement {
    sid    = "TerraformRefreshMetadataReadOnly"
    effect = "Allow"
    actions = [
      "application-autoscaling:Describe*",
      "cloudwatch:Describe*",
      "cloudwatch:List*",
      "ec2:Describe*",
      "ec2:GetManagedPrefixListEntries",
      "ecr:Describe*",
      "ecr:GetLifecyclePolicy",
      "ecr:ListTagsForResource",
      "ecs:Describe*",
      "ecs:List*",
      "cloudfront:Get*",
      "cloudfront:List*",
      "elasticloadbalancing:Describe*",
      "iam:GetPolicy",
      "iam:GetPolicyVersion",
      "iam:GetRole",
      "iam:GetRolePolicy",
      "iam:ListAttachedRolePolicies",
      "iam:ListRolePolicies",
      "kms:DescribeKey",
      "kms:GetKeyPolicy",
      "kms:GetKeyRotationStatus",
      "kms:ListAliases",
      "kms:ListResourceTags",
      "lambda:Get*",
      "lambda:List*",
      "logs:Describe*",
      "logs:ListTagsForResource",
      "mq:Describe*",
      "mq:List*",
      "rds:Describe*",
      "rds:ListTagsForResource",
      "s3:GetAccelerateConfiguration",
      "s3:GetBucket*",
      "s3:GetEncryptionConfiguration",
      "s3:GetLifecycleConfiguration",
      "s3:GetPublicAccessBlock",
      "s3:GetReplicationConfiguration",
      "scheduler:GetSchedule",
      "scheduler:List*",
      "secretsmanager:DescribeSecret",
      "secretsmanager:GetResourcePolicy",
      "servicediscovery:Get*",
      "servicediscovery:List*",
      "sns:GetTopicAttributes",
      "sns:ListTagsForResource",
      "sts:GetCallerIdentity",
      "wafv2:Get*",
      "wafv2:List*",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "github_plan_describe" {
  for_each = local.aws_envs
  name     = "bankrec-plan-${each.key}-describe"
  role     = aws_iam_role.github_plan[each.key].id
  policy   = data.aws_iam_policy_document.github_plan_describe[each.key].json
}

# --- Per-Environment Terraform Infrastructure Provisioning Roles (P7-19) -----
# Separated from application rollout roles so infrastructure changes require
# explicit <env>-provision environment authorization and optional permissions boundary.

data "aws_iam_policy_document" "github_provision_assume" {
  for_each = local.aws_envs

  statement {
    sid     = "GitHubProvisionEnvOidc"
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
      values   = [each.value.provision_sub]
    }
  }
}

resource "aws_iam_role" "github_provision" {
  for_each             = local.aws_envs
  name                 = "bankrec-github-provision-${each.key}"
  assume_role_policy   = data.aws_iam_policy_document.github_provision_assume[each.key].json
  permissions_boundary = var.provision_permissions_boundary_arn
  max_session_duration = 3600
}

data "aws_iam_policy_document" "provision_state_access" {
  for_each = local.aws_envs

  statement {
    sid       = "ListEnvStatePrefixOnly"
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

resource "aws_iam_role_policy" "provision_state_access" {
  for_each = local.aws_envs
  name     = "bankrec-provision-${each.key}-tfstate"
  role     = aws_iam_role.github_provision[each.key].id
  policy   = data.aws_iam_policy_document.provision_state_access[each.key].json
}

# Scoped AWS infrastructure provisioning policy for aws_stack (P7-19, R-6).
# Bound by var.provision_permissions_boundary_arn in production accounts.
data "aws_iam_policy_document" "provision_aws_stack" {
  for_each = local.aws_envs

  # trivy:ignore:AVD-AWS-0057 Terraform AWS stack provisioning requires service-level lifecycle actions across VPC/ECS/RDS/MQ/ALB/CloudFront/WAF/Lambda/CW.
  statement {
    sid    = "ManageBankRecAwsStack"
    effect = "Allow"
    actions = [
      "application-autoscaling:*",
      "cloudfront:*",
      "cloudwatch:*",
      "ec2:*",
      "ecr:*",
      "ecs:*",
      "elasticloadbalancing:*",
      "kms:*",
      "lambda:*",
      "logs:*",
      "mq:*",
      "rds:*",
      "scheduler:*",
      "secretsmanager:*",
      "servicediscovery:*",
      "sns:*",
      "wafv2:*",
    ]
    resources = ["*"]
  }

  statement {
    sid    = "ManageEnvBankRecS3Buckets"
    effect = "Allow"
    actions = [
      "s3:CreateBucket",
      "s3:DeleteBucket",
      "s3:DeleteBucketOwnershipControls",
      "s3:DeleteBucketPolicy",
      "s3:GetAccelerateConfiguration",
      "s3:GetBucketAcl",
      "s3:GetBucketCORS",
      "s3:GetBucketLocation",
      "s3:GetBucketLogging",
      "s3:GetBucketObjectLockConfiguration",
      "s3:GetBucketOwnershipControls",
      "s3:GetBucketPolicy",
      "s3:GetBucketPublicAccessBlock",
      "s3:GetBucketRequestPayment",
      "s3:GetBucketTagging",
      "s3:GetBucketVersioning",
      "s3:GetBucketWebsite",
      "s3:GetEncryptionConfiguration",
      "s3:GetLifecycleConfiguration",
      "s3:GetReplicationConfiguration",
      "s3:ListBucket",
      "s3:ListBucketVersions",
      "s3:ListTagsForResource",
      "s3:PutBucketOwnershipControls",
      "s3:PutBucketPolicy",
      "s3:PutBucketPublicAccessBlock",
      "s3:PutBucketTagging",
      "s3:PutBucketVersioning",
      "s3:PutEncryptionConfiguration",
      "s3:PutLifecycleConfiguration",
      # CreateBucket with tags and tag refresh go through the ABAC tagging APIs in newer providers.
      "s3:TagResource",
      "s3:UntagResource",
    ]
    resources = [
      "arn:aws:s3:::${each.key}-bankrec-*",
    ]
  }

  # force_destroy empties non-production buckets on `terraform destroy`.
  statement {
    sid    = "EmptyEnvBankRecS3BucketsOnDestroy"
    effect = "Allow"
    actions = [
      "s3:DeleteObject",
      "s3:DeleteObjectVersion",
    ]
    resources = [
      "arn:aws:s3:::${each.key}-bankrec-*/*",
    ]
  }

  statement {
    sid    = "ManageEnvBankRecIamRoles"
    effect = "Allow"
    actions = [
      "iam:AttachRolePolicy",
      "iam:CreateRole",
      "iam:DeleteRole",
      "iam:DeleteRolePolicy",
      "iam:DetachRolePolicy",
      "iam:GetRole",
      "iam:GetRolePolicy",
      "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole",
      "iam:ListRolePolicies",
      "iam:PassRole",
      "iam:PutRolePolicy",
      "iam:TagRole",
      "iam:UntagRole",
      "iam:UpdateAssumeRolePolicy",
    ]
    resources = [
      "arn:aws:iam::${local.account_id}:role/${each.key}-bankrec-*",
    ]
  }

  # Services that create their service-linked role on first use:
  # CloudFront VPC origins, Amazon MQ brokers and ECS service auto scaling.
  statement {
    sid     = "CreateStackServiceLinkedRoles"
    effect  = "Allow"
    actions = ["iam:CreateServiceLinkedRole"]
    resources = [
      for svc in local.stack_service_linked_role_services :
      "arn:aws:iam::${local.account_id}:role/aws-service-role/${svc}/*"
    ]

    condition {
      test     = "StringEquals"
      variable = "iam:AWSServiceName"
      values   = local.stack_service_linked_role_services
    }
  }
}

resource "aws_iam_role_policy" "provision_aws_stack" {
  for_each = local.aws_envs
  name     = "bankrec-provision-${each.key}-aws-stack"
  role     = aws_iam_role.github_provision[each.key].id
  policy   = data.aws_iam_policy_document.provision_aws_stack[each.key].json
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
    # Staging & production rollout jobs only read Terraform outputs (`terraform init` + `output`);
    # only the single-host dev VPS deploy job runs `terraform apply` (P7-19, R-6).
    actions = each.value.aws_ecs ? [
      "s3:GetObject",
      ] : [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
    ]
    resources = each.value.aws_ecs ? [
      "${aws_s3_bucket.tfstate.arn}/${each.value.state_key}",
      ] : [
      "${aws_s3_bucket.tfstate.arn}/${each.value.state_key}",
      "${aws_s3_bucket.tfstate.arn}/${each.value.state_key}.tflock",
    ]
  }

  statement {
    sid    = "KmsForStateBucket"
    effect = "Allow"
    actions = each.value.aws_ecs ? [
      "kms:Decrypt",
      "kms:DescribeKey",
      ] : [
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

  # trivy:ignore:AVD-AWS-0057 ecs:RegisterTaskDefinition and ecs:DescribeTaskDefinition do not support resource-level ARNs in AWS IAM (R-6).
  statement {
    sid    = "EcsTaskDefinitionLifecycle"
    effect = "Allow"
    actions = [
      "ecs:DescribeTaskDefinition",
      "ecs:RegisterTaskDefinition",
    ]
    resources = ["*"]
  }

  statement {
    sid    = "EcsServiceAndMigrationRollout"
    effect = "Allow"
    actions = [
      "ecs:DescribeClusters",
      "ecs:DescribeServices",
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
