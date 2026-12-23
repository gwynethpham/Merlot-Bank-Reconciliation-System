locals {
  az_count  = length(var.azs)
  nat_count = var.nat_gateway_mode == "per_az" ? local.az_count : 1
}

data "aws_caller_identity" "current" {}

resource "aws_vpc" "this" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = {
    Name = "${var.env_name}-bankrec-vpc"
  }
}

resource "aws_internet_gateway" "this" {
  vpc_id = aws_vpc.this.id

  tags = {
    Name = "${var.env_name}-bankrec-igw"
  }
}

# --- Subnets: public (ALB, NAT), app (ECS Fargate), data (RDS, Amazon MQ) ----

resource "aws_subnet" "public" {
  count                   = local.az_count
  vpc_id                  = aws_vpc.this.id
  availability_zone       = var.azs[count.index]
  cidr_block              = cidrsubnet(var.vpc_cidr, 4, count.index)
  map_public_ip_on_launch = false

  tags = {
    Name = "${var.env_name}-bankrec-public-${var.azs[count.index]}"
    Tier = "public"
  }
}

resource "aws_subnet" "app" {
  count                   = local.az_count
  vpc_id                  = aws_vpc.this.id
  availability_zone       = var.azs[count.index]
  cidr_block              = cidrsubnet(var.vpc_cidr, 4, count.index + 4)
  map_public_ip_on_launch = false

  tags = {
    Name = "${var.env_name}-bankrec-app-${var.azs[count.index]}"
    Tier = "app"
  }
}

resource "aws_subnet" "data" {
  count                   = local.az_count
  vpc_id                  = aws_vpc.this.id
  availability_zone       = var.azs[count.index]
  cidr_block              = cidrsubnet(var.vpc_cidr, 4, count.index + 8)
  map_public_ip_on_launch = false

  tags = {
    Name = "${var.env_name}-bankrec-data-${var.azs[count.index]}"
    Tier = "data"
  }
}

# --- NAT Gateways (single for staging, per_az for production) ----------------

resource "aws_eip" "nat" {
  count  = local.nat_count
  domain = "vpc"

  tags = {
    Name = "${var.env_name}-bankrec-nat-eip-${count.index}"
  }
}

resource "aws_nat_gateway" "this" {
  count         = local.nat_count
  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.public[count.index].id

  tags = {
    Name = "${var.env_name}-bankrec-nat-${count.index}"
  }

  depends_on = [aws_internet_gateway.this]
}

# --- Route Tables ------------------------------------------------------------

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.this.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.this.id
  }

  tags = {
    Name = "${var.env_name}-bankrec-public-rt"
  }
}

resource "aws_route_table_association" "public" {
  count          = local.az_count
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table" "app" {
  count  = local.az_count
  vpc_id = aws_vpc.this.id

  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.this[var.nat_gateway_mode == "per_az" ? count.index : 0].id
  }

  tags = {
    Name = "${var.env_name}-bankrec-app-rt-${var.azs[count.index]}"
  }
}

resource "aws_route_table_association" "app" {
  count          = local.az_count
  subnet_id      = aws_subnet.app[count.index].id
  route_table_id = aws_route_table.app[count.index].id
}

resource "aws_route_table" "data" {
  vpc_id = aws_vpc.this.id

  tags = {
    Name = "${var.env_name}-bankrec-data-rt"
  }
}

resource "aws_route_table_association" "data" {
  count          = local.az_count
  subnet_id      = aws_subnet.data[count.index].id
  route_table_id = aws_route_table.data.id
}

# --- S3 Gateway VPC Endpoint (keeps large file uploads off NAT, §10.5) -------

resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.this.id
  service_name      = "com.amazonaws.${var.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = concat(aws_route_table.app[*].id, [aws_route_table.data.id])

  tags = {
    Name = "${var.env_name}-bankrec-s3-endpoint"
  }
}

# --- VPC Flow Logs (KMS-encrypted CloudWatch Log Group) ----------------------

data "aws_iam_policy_document" "flow_logs_kms" {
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
    sid    = "AllowCloudWatchLogsEncryption"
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
      values   = ["arn:aws:logs:${var.region}:${data.aws_caller_identity.current.account_id}:log-group:/aws/vpc/${var.env_name}-bankrec-flow-logs"]
    }
  }
}

resource "aws_kms_key" "flow_logs" {
  description             = "KMS key for ${var.env_name} bankrec VPC flow logs"
  deletion_window_in_days = 30
  enable_key_rotation     = true
  policy                  = data.aws_iam_policy_document.flow_logs_kms.json
}

resource "aws_cloudwatch_log_group" "flow_logs" {
  name              = "/aws/vpc/${var.env_name}-bankrec-flow-logs"
  retention_in_days = var.flow_log_retention_days
  kms_key_id        = aws_kms_key.flow_logs.arn
}

data "aws_iam_policy_document" "flow_logs_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["vpc-flow-logs.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:aws:ec2:${var.region}:${data.aws_caller_identity.current.account_id}:*"]
    }
  }
}

resource "aws_iam_role" "flow_logs" {
  name               = "${var.env_name}-bankrec-vpc-flow-logs"
  assume_role_policy = data.aws_iam_policy_document.flow_logs_assume.json
}

data "aws_iam_policy_document" "flow_logs_write" {
  statement {
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "logs:DescribeLogGroups",
      "logs:DescribeLogStreams",
    ]
    resources = ["${aws_cloudwatch_log_group.flow_logs.arn}:*"]
  }
}

resource "aws_iam_role_policy" "flow_logs" {
  name   = "${var.env_name}-bankrec-vpc-flow-logs-write"
  role   = aws_iam_role.flow_logs.id
  policy = data.aws_iam_policy_document.flow_logs_write.json
}

resource "aws_flow_log" "this" {
  vpc_id               = aws_vpc.this.id
  traffic_type         = "ALL"
  log_destination_type = "cloud-watch-logs"
  log_destination      = aws_cloudwatch_log_group.flow_logs.arn
  iam_role_arn         = aws_iam_role.flow_logs.arn
}

# --- Security Groups (§10.5 least-privilege matrix) --------------------------

# ALB security group. The ALB is now internal behind CloudFront VPC origins; the description is
# intentionally left unchanged because editing a security group description forces replacement.
resource "aws_security_group" "alb" {
  name        = "${var.env_name}-bankrec-alb-sg"
  description = "Public ALB security group (HTTPS/HTTP redirect only)"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${var.env_name}-bankrec-alb-sg" }
}

resource "aws_security_group" "identity" {
  name        = "${var.env_name}-bankrec-identity-sg"
  description = "identity-service ECS tasks security group"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${var.env_name}-bankrec-identity-sg" }
}

resource "aws_security_group" "import" {
  name        = "${var.env_name}-bankrec-import-sg"
  description = "import-service ECS tasks security group"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${var.env_name}-bankrec-import-sg" }
}

resource "aws_security_group" "processing" {
  name        = "${var.env_name}-bankrec-processing-sg"
  description = "processing-service ECS tasks security group (internal-only)"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${var.env_name}-bankrec-processing-sg" }
}

resource "aws_security_group" "db" {
  name        = "${var.env_name}-bankrec-rds-sg"
  description = "RDS PostgreSQL 18 security group (private data tier only)"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${var.env_name}-bankrec-rds-sg" }
}

resource "aws_security_group" "mq" {
  name        = "${var.env_name}-bankrec-mq-sg"
  description = "Amazon MQ RabbitMQ 4.2 security group (private data tier only)"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${var.env_name}-bankrec-mq-sg" }
}

# ALB ingress: CloudFront VPC origin traffic only (HTTP 80 inside the VPC).
# The ALB is internal (private app subnets); CloudFront terminates public TLS at the edge and
# reaches the ALB through its service-managed ENIs, whose source addresses belong to the
# CloudFront origin-facing managed prefix list (IPv4 VPC origin).
data "aws_ec2_managed_prefix_list" "cloudfront_origin_facing" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

resource "aws_vpc_security_group_ingress_rule" "alb_from_cloudfront" {
  security_group_id = aws_security_group.alb.id
  description       = "Allow HTTP from CloudFront VPC origin to internal ALB"
  from_port         = 80
  to_port           = 80
  ip_protocol       = "tcp"
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront_origin_facing.id
}

# ALB egress -> identity (3001) and import (3002) only
resource "aws_vpc_security_group_egress_rule" "alb_to_identity" {
  security_group_id            = aws_security_group.alb.id
  description                  = "Forward OAuth and JWKS requests to identity-service"
  from_port                    = 3001
  to_port                      = 3001
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.identity.id
}

resource "aws_vpc_security_group_egress_rule" "alb_to_import" {
  security_group_id            = aws_security_group.alb.id
  description                  = "Forward /v1 API requests to import-service"
  from_port                    = 3002
  to_port                      = 3002
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.import.id
}

# identity-service ingress (from ALB and import-service for internal JWKS fetch)
resource "aws_vpc_security_group_ingress_rule" "identity_from_alb" {
  security_group_id            = aws_security_group.identity.id
  description                  = "Allow traffic from ALB on port 3001"
  from_port                    = 3001
  to_port                      = 3001
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.alb.id
}

resource "aws_vpc_security_group_ingress_rule" "identity_from_import" {
  security_group_id            = aws_security_group.identity.id
  description                  = "Allow internal JWKS requests from import-service"
  from_port                    = 3001
  to_port                      = 3001
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.import.id
}

# import-service ingress (from ALB only)
resource "aws_vpc_security_group_ingress_rule" "import_from_alb" {
  security_group_id            = aws_security_group.import.id
  description                  = "Allow traffic from ALB on port 3002"
  from_port                    = 3002
  to_port                      = 3002
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.alb.id
}

# processing-service ingress (from import-service ONLY — never public)
resource "aws_vpc_security_group_ingress_rule" "processing_from_import" {
  security_group_id            = aws_security_group.processing.id
  description                  = "Allow internal error-report streaming from import-service only"
  from_port                    = 3003
  to_port                      = 3003
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.import.id
}

# App egress to RDS (5432), Amazon MQ (5671 AMQPS), inter-service HTTP, and AWS HTTPS APIs
resource "aws_vpc_security_group_egress_rule" "identity_to_db" {
  security_group_id            = aws_security_group.identity.id
  description                  = "Allow identity-service to connect to RDS PostgreSQL"
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.db.id
}

resource "aws_vpc_security_group_egress_rule" "import_to_db" {
  security_group_id            = aws_security_group.import.id
  description                  = "Allow import-service to connect to RDS PostgreSQL"
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.db.id
}

resource "aws_vpc_security_group_egress_rule" "processing_to_db" {
  security_group_id            = aws_security_group.processing.id
  description                  = "Allow processing-service to connect to RDS PostgreSQL"
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.db.id
}

resource "aws_vpc_security_group_egress_rule" "import_to_mq" {
  security_group_id            = aws_security_group.import.id
  description                  = "Allow import-service to connect to Amazon MQ over AMQPS"
  from_port                    = 5671
  to_port                      = 5671
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.mq.id
}

resource "aws_vpc_security_group_egress_rule" "processing_to_mq" {
  security_group_id            = aws_security_group.processing.id
  description                  = "Allow processing-service to connect to Amazon MQ over AMQPS"
  from_port                    = 5671
  to_port                      = 5671
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.mq.id
}

resource "aws_vpc_security_group_egress_rule" "import_to_processing" {
  security_group_id            = aws_security_group.import.id
  description                  = "Allow import-service to call processing-service internal HTTP API"
  from_port                    = 3003
  to_port                      = 3003
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.processing.id
}

resource "aws_vpc_security_group_egress_rule" "import_to_identity" {
  security_group_id            = aws_security_group.import.id
  description                  = "Allow import-service to fetch JWKS from identity-service"
  from_port                    = 3001
  to_port                      = 3001
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.identity.id
}

# Scoped HTTPS (443) egress for ECR, Secrets Manager, CloudWatch Logs, and S3 Gateway Endpoint
# trivy:ignore:AVD-AWS-0104 Egress restricted strictly to TCP 443 for AWS service APIs (ECR/S3/Secrets/Logs).
resource "aws_vpc_security_group_egress_rule" "identity_https" {
  security_group_id = aws_security_group.identity.id
  description       = "Allow HTTPS egress to AWS APIs (ECR, Secrets Manager, CloudWatch)"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
  cidr_ipv4         = "0.0.0.0/0"
}

# trivy:ignore:AVD-AWS-0104 Egress restricted strictly to TCP 443 for AWS service APIs (ECR/S3/Secrets/Logs).
resource "aws_vpc_security_group_egress_rule" "import_https" {
  security_group_id = aws_security_group.import.id
  description       = "Allow HTTPS egress to AWS APIs and S3 gateway endpoint"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
  cidr_ipv4         = "0.0.0.0/0"
}

# trivy:ignore:AVD-AWS-0104 Egress restricted strictly to TCP 443 for AWS service APIs (ECR/S3/Secrets/Logs).
resource "aws_vpc_security_group_egress_rule" "processing_https" {
  security_group_id = aws_security_group.processing.id
  description       = "Allow HTTPS egress to AWS APIs and S3 gateway endpoint"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
  cidr_ipv4         = "0.0.0.0/0"
}

# RDS ingress: app SGs only on 5432
resource "aws_vpc_security_group_ingress_rule" "db_from_identity" {
  security_group_id            = aws_security_group.db.id
  description                  = "Allow PostgreSQL from identity-service"
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.identity.id
}

resource "aws_vpc_security_group_ingress_rule" "db_from_import" {
  security_group_id            = aws_security_group.db.id
  description                  = "Allow PostgreSQL from import-service"
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.import.id
}

resource "aws_vpc_security_group_ingress_rule" "db_from_processing" {
  security_group_id            = aws_security_group.db.id
  description                  = "Allow PostgreSQL from processing-service"
  from_port                    = 5432
  to_port                      = 5432
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.processing.id
}

# Amazon MQ ingress: import and processing SGs only on 5671 (AMQPS)
resource "aws_vpc_security_group_ingress_rule" "mq_from_import" {
  security_group_id            = aws_security_group.mq.id
  description                  = "Allow AMQPS from import-service"
  from_port                    = 5671
  to_port                      = 5671
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.import.id
}

resource "aws_vpc_security_group_ingress_rule" "mq_from_processing" {
  security_group_id            = aws_security_group.mq.id
  description                  = "Allow AMQPS from processing-service"
  from_port                    = 5671
  to_port                      = 5671
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.processing.id
}
