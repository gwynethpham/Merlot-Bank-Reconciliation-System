data "aws_caller_identity" "current" {}

# --- Shared KMS CMK for Data Tier Encryption (RDS, MQ, S3, Secrets, Logs) ----

data "aws_iam_policy_document" "kms_policy" {
  statement {
    sid       = "EnableRootAccountPermissions"
    effect    = "Allow"
    actions   = ["kms:*"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }

  statement {
    sid    = "AllowCloudWatchLogsUseOfKey"
    effect = "Allow"
    actions = [
      "kms:Encrypt*",
      "kms:Decrypt*",
      "kms:ReEncrypt*",
      "kms:GenerateDataKey*",
      "kms:Describe*",
    ]
    resources = ["*"]

    principals {
      type        = "Service"
      identifiers = ["logs.${var.region}.amazonaws.com"]
    }

    condition {
      test     = "ArnLike"
      variable = "kms:EncryptionContext:aws:logs:arn"
      values   = ["arn:aws:logs:${var.region}:${data.aws_caller_identity.current.account_id}:log-group:*"]
    }
  }

  statement {
    sid    = "AllowCloudWatchAlarmsPublishToEncryptedSns"
    effect = "Allow"
    actions = [
      "kms:Decrypt",
      "kms:GenerateDataKey*",
    ]
    resources = ["*"]

    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_kms_key" "data" {
  description             = "KMS key for ${var.env_name} bankrec data tier (RDS, MQ, S3, Secrets, Logs)"
  deletion_window_in_days = 30
  enable_key_rotation     = true
  policy                  = data.aws_iam_policy_document.kms_policy.json
}

resource "aws_kms_alias" "data" {
  name          = "alias/${var.env_name}-bankrec-data"
  target_key_id = aws_kms_key.data.key_id
}

# --- RDS PostgreSQL 18 (§10.5) -----------------------------------------------
# Database roles and schemas (identity_svc, import_svc, ledger_svc) are created
# by the one-shot migration ECS task, not by Terraform (§10.5).

resource "aws_db_subnet_group" "this" {
  name       = "${var.env_name}-bankrec-db-subnets"
  subnet_ids = var.data_subnet_ids

  tags = {
    Name = "${var.env_name}-bankrec-db-subnets"
  }
}

resource "aws_db_instance" "this" {
  identifier                      = "${var.env_name}-bankrec-pg"
  engine                          = "postgres"
  engine_version                  = var.pg_version
  instance_class                  = var.db_instance_class
  allocated_storage               = var.db_storage_gb
  max_allocated_storage           = var.db_max_storage_gb
  storage_type                    = "gp3"
  storage_encrypted               = true
  kms_key_id                      = aws_kms_key.data.arn
  db_name                         = "bankrec"
  username                        = "postgres"
  manage_master_user_password     = true
  master_user_secret_kms_key_id   = aws_kms_key.data.arn
  multi_az                        = var.db_multi_az
  publicly_accessible             = false
  backup_retention_period         = var.db_backup_days
  deletion_protection             = var.deletion_protection
  skip_final_snapshot             = !var.deletion_protection
  final_snapshot_identifier       = var.deletion_protection ? "${var.env_name}-bankrec-pg-final" : null
  copy_tags_to_snapshot           = true
  auto_minor_version_upgrade      = true
  enabled_cloudwatch_logs_exports = ["postgresql", "upgrade"]
  db_subnet_group_name            = aws_db_subnet_group.this.name
  vpc_security_group_ids          = [var.db_security_group_id]
}

# --- Amazon MQ for RabbitMQ 4.2 (§10.5) --------------------------------------
# Exchanges, quorum queues, and DLQ are declared by the applications (§4, §10.5).

resource "random_password" "mq" {
  length  = 32
  special = false
}

resource "aws_mq_broker" "this" {
  broker_name                = "${var.env_name}-bankrec-mq"
  engine_type                = "RabbitMQ"
  engine_version             = var.rabbitmq_version
  host_instance_type         = var.mq_instance_type
  deployment_mode            = var.mq_deployment_mode
  publicly_accessible        = false
  auto_minor_version_upgrade = true
  security_groups            = [var.mq_security_group_id]
  subnet_ids                 = var.mq_deployment_mode == "SINGLE_INSTANCE" ? [var.data_subnet_ids[0]] : var.data_subnet_ids

  encryption_options {
    use_aws_owned_key = false
    kms_key_id        = aws_kms_key.data.arn
  }

  logs {
    general = true
  }

  user {
    username = "app"
    password = random_password.mq.result
  }
}

# --- Secrets Manager (§10.5) -------------------------------------------------

resource "aws_secretsmanager_secret" "mq" {
  # 0 = delete immediately so a recreated environment can reuse the fixed secret name.
  recovery_window_in_days = var.deletion_protection ? 30 : 0
  name                    = "${var.env_name}/bankrec/mq"
  description             = "Amazon MQ RabbitMQ credentials for ${var.env_name} bankrec"
  kms_key_id              = aws_kms_key.data.arn
}

resource "aws_secretsmanager_secret_version" "mq" {
  secret_id = aws_secretsmanager_secret.mq.id
  secret_string = jsonencode({
    username = "app"
    password = random_password.mq.result
    url      = replace(try(aws_mq_broker.this.instances[0].endpoints[0], "amqps://broker.internal:5671"), "amqps://", "amqps://app:${random_password.mq.result}@")
  })
}

resource "random_password" "internal_api_token" {
  length  = 48
  special = false
}

resource "aws_secretsmanager_secret" "internal_api_token" {
  # 0 = delete immediately so a recreated environment can reuse the fixed secret name.
  recovery_window_in_days = var.deletion_protection ? 30 : 0
  name                    = "${var.env_name}/bankrec/internal-api-token"
  description             = "Shared X-Internal-Token between import-service and processing-service"
  kms_key_id              = aws_kms_key.data.arn
}

resource "aws_secretsmanager_secret_version" "internal_api_token" {
  secret_id     = aws_secretsmanager_secret.internal_api_token.id
  secret_string = random_password.internal_api_token.result
}

# Secret container for RS256 JWT private key (populated out-of-band; never stored in Terraform code).
resource "aws_secretsmanager_secret" "jwt_signing_key" {
  # 0 = delete immediately so a recreated environment can reuse the fixed secret name.
  recovery_window_in_days = var.deletion_protection ? 30 : 0
  name                    = "${var.env_name}/bankrec/jwt-signing-key"
  description             = "RS256 PKCS#8 private key PEM for identity-service JWT signing (populated out-of-band)"
  kms_key_id              = aws_kms_key.data.arn
}

# Per-schema least-privilege DB role credentials (created/synced by migration job, §10.5).
resource "random_password" "db_roles" {
  for_each = toset(["identity", "import", "ledger"])
  length   = 32
  special  = false
}

resource "aws_secretsmanager_secret" "db_roles" {
  for_each = toset(["identity", "import", "ledger"])
  # 0 = delete immediately so a recreated environment can reuse the fixed secret name.
  recovery_window_in_days = var.deletion_protection ? 30 : 0
  name                    = "${var.env_name}/bankrec/db/${each.key}"
  description             = "Least-privilege PostgreSQL role password for ${each.key}_svc"
  kms_key_id              = aws_kms_key.data.arn
}

resource "aws_secretsmanager_secret_version" "db_roles" {
  for_each      = toset(["identity", "import", "ledger"])
  secret_id     = aws_secretsmanager_secret.db_roles[each.key].id
  secret_string = random_password.db_roles[each.key].result
}

# --- S3 Imports Bucket (§10.5) -----------------------------------------------

resource "aws_s3_bucket" "imports" {
  bucket = "${var.env_name}-bankrec-imports-${data.aws_caller_identity.current.account_id}"
  # Deletion-protected environments refuse to drop a non-empty bucket; others empty it on destroy.
  force_destroy = !var.deletion_protection
}

resource "aws_s3_bucket_public_access_block" "imports" {
  bucket                  = aws_s3_bucket.imports.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "imports" {
  bucket = aws_s3_bucket.imports.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "imports" {
  bucket = aws_s3_bucket.imports.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.data.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_versioning" "imports" {
  bucket = aws_s3_bucket.imports.id

  versioning_configuration {
    status = var.s3_versioning ? "Enabled" : "Suspended"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "imports" {
  bucket = aws_s3_bucket.imports.id

  rule {
    id     = "abort-incomplete-multipart-uploads"
    status = "Enabled"

    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  rule {
    id     = "expire-old-imports"
    status = "Enabled"

    filter {
      prefix = "imports/"
    }

    expiration {
      days = var.s3_expiration_days
    }
  }
}

data "aws_iam_policy_document" "imports_tls_only" {
  statement {
    sid     = "DenyInsecureTransport"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      aws_s3_bucket.imports.arn,
      "${aws_s3_bucket.imports.arn}/*",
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

resource "aws_s3_bucket_policy" "imports" {
  bucket = aws_s3_bucket.imports.id
  policy = data.aws_iam_policy_document.imports_tls_only.json
}
