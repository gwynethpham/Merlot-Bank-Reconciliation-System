locals {
  services                  = toset(["identity-service", "import-service", "processing-service", "migrate"])
  service_connect_namespace = "${var.env_name}.bankrec.internal"
  service_connect_tls_pca_set = (
    var.service_connect_tls_pca_arn == null ? false : length(trimspace(var.service_connect_tls_pca_arn)) > 0
  )
  service_connect_tls_role_set = (
    var.service_connect_tls_role_arn == null ? false : length(trimspace(var.service_connect_tls_role_arn)) > 0
  )
  service_connect_tls_enabled = local.service_connect_tls_pca_set
}

data "aws_caller_identity" "current" {}

# --- ECR Repositories (immutable tags, KMS, scan on push) --------------------

resource "aws_ecr_repository" "services" {
  for_each             = local.services
  name                 = "${var.env_name}/bankrec/${each.key}"
  image_tag_mutability = "IMMUTABLE"
  # Non-production repos are deleted together with their pushed images so one
  # `terraform destroy` tears the environment down; production keeps the safety net.
  force_delete = var.env_name != "production"

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "KMS"
    kms_key         = var.kms_key_arn
  }
}

resource "aws_ecr_lifecycle_policy" "services" {
  for_each   = aws_ecr_repository.services
  repository = each.value.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Retain last 20 tagged images"
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = 20
        }
        action = {
          type = "expire"
        }
      }
    ]
  })
}

# --- CloudWatch Log Groups (KMS-encrypted with explicit retention) -----------

resource "aws_cloudwatch_log_group" "services" {
  for_each          = local.services
  name              = "/ecs/${var.env_name}-bankrec/${each.key}"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.kms_key_arn
}

# --- ECS Cluster & Service Connect Private Namespace (§10.5) -----------------

resource "aws_ecs_cluster" "this" {
  name = "${var.env_name}-bankrec"

  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_service_discovery_private_dns_namespace" "internal" {
  name        = local.service_connect_namespace
  description = "Private Service Connect / Cloud Map namespace for internal bankrec traffic"
  vpc         = var.vpc_id
}

# --- Internal Application Load Balancer (CloudFront VPC origin, §10.5) -------
# The ALB lives in private app subnets with no internet exposure. CloudFront terminates
# public TLS at the edge (cloudfront.tf) and reaches this ALB through a VPC origin, so no
# ACM certificate or custom DNS is required for staging/production.

resource "aws_lb" "origin" {
  name                       = "${var.env_name}-bankrec-alb"
  internal                   = true
  load_balancer_type         = "application"
  security_groups            = [var.alb_security_group_id]
  subnets                    = var.app_subnet_ids
  idle_timeout               = var.alb_idle_timeout
  drop_invalid_header_fields = true
  enable_deletion_protection = var.env_name == "production"
}

resource "aws_lb_target_group" "identity" {
  name        = "${var.env_name}-bankrec-identity"
  port        = 3001
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = var.vpc_id

  health_check {
    path                = "/health/ready"
    matcher             = "200"
    interval            = 15
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_target_group" "import" {
  name        = "${var.env_name}-bankrec-import"
  port        = 3002
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = var.vpc_id

  health_check {
    path                = "/health/ready"
    matcher             = "200"
    interval            = 15
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

# trivy:ignore:AVD-AWS-0054 Internal ALB is reachable only from CloudFront VPC origin ENIs inside the VPC; viewer TLS terminates at CloudFront (https-only) and AWS VPC origin traffic stays on the private AWS network.
resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.origin.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "fixed-response"

    fixed_response {
      content_type = "application/json"
      message_body = "{\"title\":\"Not Found\",\"status\":404}"
      status_code  = "404"
    }
  }
}

resource "aws_lb_listener_rule" "identity" {
  listener_arn = aws_lb_listener.http.arn
  priority     = 10

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.identity.arn
  }

  condition {
    path_pattern {
      values = ["/oauth/*", "/.well-known/*"]
    }
  }
}

resource "aws_lb_listener_rule" "import" {
  listener_arn = aws_lb_listener.http.arn
  priority     = 20

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.import.arn
  }

  condition {
    path_pattern {
      values = ["/v1/*"]
    }
  }
}

# --- Least-Privilege IAM Roles (per-service execution & task roles, §10.5) ---

data "aws_iam_policy_document" "ecs_task_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

locals {
  execution_secret_arns = {
    identity-service = [
      var.db_role_secret_arns.identity,
      var.jwt_secret_arn,
    ]
    import-service = [
      var.db_role_secret_arns.import,
      var.mq_secret_arn,
      var.internal_token_secret_arn,
    ]
    processing-service = [
      var.db_role_secret_arns.ledger,
      var.mq_secret_arn,
      var.internal_token_secret_arn,
    ]
    migrate = [
      var.db_master_user_secret_arn,
      var.db_role_secret_arns.identity,
      var.db_role_secret_arns.import,
      var.db_role_secret_arns.ledger,
    ]
  }
}

resource "aws_iam_role" "execution" {
  for_each           = local.services
  name               = "${var.env_name}-bankrec-${each.key}-exec"
  assume_role_policy = data.aws_iam_policy_document.ecs_task_assume.json
}

resource "aws_iam_role_policy_attachment" "execution_base" {
  for_each   = aws_iam_role.execution
  role       = each.value.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "execution_secrets" {
  for_each = local.execution_secret_arns

  statement {
    sid       = "ReadOwnSecretsOnly"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = each.value
  }

  statement {
    sid       = "DecryptOwnSecrets"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
}

resource "aws_iam_role_policy" "execution_secrets" {
  for_each = data.aws_iam_policy_document.execution_secrets
  name     = "${var.env_name}-bankrec-${each.key}-secrets"
  role     = aws_iam_role.execution[each.key].id
  policy   = each.value.json
}

# Task roles
resource "aws_iam_role" "identity_task" {
  name               = "${var.env_name}-bankrec-identity-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_task_assume.json
}

resource "aws_iam_role" "import_task" {
  name               = "${var.env_name}-bankrec-import-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_task_assume.json
}

data "aws_iam_policy_document" "import_s3" {
  statement {
    sid       = "ImportsBucketHead"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = [var.imports_bucket_arn]
  }

  statement {
    sid    = "ImportsObjectWriteReadAndReaperDelete"
    effect = "Allow"
    actions = [
      "s3:PutObject",
      "s3:GetObject",
      "s3:DeleteObject",
      "s3:AbortMultipartUpload",
    ]
    resources = ["${var.imports_bucket_arn}/imports/*"]
  }

  statement {
    sid    = "KmsForS3Uploads"
    effect = "Allow"
    actions = [
      "kms:Encrypt",
      "kms:Decrypt",
      "kms:GenerateDataKey",
    ]
    resources = [var.kms_key_arn]
  }
}

resource "aws_iam_role_policy" "import_s3" {
  name   = "${var.env_name}-bankrec-import-s3"
  role   = aws_iam_role.import_task.id
  policy = data.aws_iam_policy_document.import_s3.json
}

resource "aws_iam_role" "processing_task" {
  name               = "${var.env_name}-bankrec-processing-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_task_assume.json
}

data "aws_iam_policy_document" "processing_s3" {
  statement {
    sid       = "ImportsBucketHead"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = [var.imports_bucket_arn]
  }

  statement {
    sid       = "ImportsObjectReadOnly"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["${var.imports_bucket_arn}/imports/*"]
  }

  statement {
    sid       = "KmsDecryptS3Objects"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
}

resource "aws_iam_role_policy" "processing_s3" {
  name   = "${var.env_name}-bankrec-processing-s3"
  role   = aws_iam_role.processing_task.id
  policy = data.aws_iam_policy_document.processing_s3.json
}

resource "aws_iam_role" "migrate_task" {
  name               = "${var.env_name}-bankrec-migrate-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_task_assume.json
}

# --- ECS Fargate Task Definitions (§10.5) ------------------------------------

resource "aws_ecs_task_definition" "identity" {
  family                   = "${var.env_name}-bankrec-identity-service"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "512"
  memory                   = "1024"
  execution_role_arn       = aws_iam_role.execution["identity-service"].arn
  task_role_arn            = aws_iam_role.identity_task.arn

  container_definitions = jsonencode([
    {
      name                   = "identity-service"
      image                  = "${aws_ecr_repository.services["identity-service"].repository_url}:${var.image_tag}"
      essential              = true
      readonlyRootFilesystem = true
      portMappings = [
        {
          name          = "identity"
          containerPort = 3001
          protocol      = "tcp"
          appProtocol   = "http"
        }
      ]
      environment = [
        { name = "NODE_ENV", value = "production" },
        { name = "IDENTITY_SERVICE_PORT", value = "3001" },
        { name = "POSTGRES_HOST", value = var.db_address },
        { name = "POSTGRES_PORT", value = tostring(var.db_port) },
        { name = "POSTGRES_DB", value = "bankrec" },
        { name = "POSTGRES_SSL", value = "true" },
        { name = "IDENTITY_DB_USER", value = "identity_svc" },
        { name = "JWT_ISSUER", value = "bankrec-identity" },
        { name = "JWT_AUDIENCE", value = "bankrec-api" },
      ]
      secrets = [
        { name = "IDENTITY_DB_PASSWORD", valueFrom = var.db_role_secret_arns.identity },
        { name = "JWT_PRIVATE_KEY_PEM", valueFrom = var.jwt_secret_arn },
      ]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.services["identity-service"].name
          awslogs-region        = var.region
          awslogs-stream-prefix = "ecs"
        }
      }
    }
  ])
}

resource "aws_ecs_task_definition" "import" {
  family                   = "${var.env_name}-bankrec-import-service"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "1024"
  memory                   = "2048"
  execution_role_arn       = aws_iam_role.execution["import-service"].arn
  task_role_arn            = aws_iam_role.import_task.arn

  container_definitions = jsonencode([
    {
      name                   = "import-service"
      image                  = "${aws_ecr_repository.services["import-service"].repository_url}:${var.image_tag}"
      essential              = true
      readonlyRootFilesystem = true
      portMappings = [
        {
          name          = "import"
          containerPort = 3002
          protocol      = "tcp"
          appProtocol   = "http"
        }
      ]
      environment = [
        { name = "NODE_ENV", value = "production" },
        { name = "IMPORT_SERVICE_PORT", value = "3002" },
        { name = "POSTGRES_HOST", value = var.db_address },
        { name = "POSTGRES_PORT", value = tostring(var.db_port) },
        { name = "POSTGRES_DB", value = "bankrec" },
        { name = "POSTGRES_SSL", value = "true" },
        { name = "IMPORT_DB_USER", value = "import_svc" },
        { name = "S3_REGION", value = var.region },
        { name = "S3_BUCKET", value = var.imports_bucket_name },
        { name = "S3_FORCE_PATH_STYLE", value = "false" },
        # ECS Service Connect Envoy sidecar intercepts local http:// and transparently upgrades to mTLS when PCA TLS is enabled (R-5).
        { name = "JWKS_URI", value = "http://identity-service:3001/.well-known/jwks.json" },
        { name = "JWT_ISSUER", value = "bankrec-identity" },
        { name = "JWT_AUDIENCE", value = "bankrec-api" },
        { name = "PROCESSING_SERVICE_URL", value = "http://processing-service:3003" },
      ]
      secrets = [
        { name = "IMPORT_DB_PASSWORD", valueFrom = var.db_role_secret_arns.import },
        { name = "RABBITMQ_URL", valueFrom = "${var.mq_secret_arn}:url::" },
        { name = "INTERNAL_API_TOKEN", valueFrom = var.internal_token_secret_arn },
      ]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.services["import-service"].name
          awslogs-region        = var.region
          awslogs-stream-prefix = "ecs"
        }
      }
    }
  ])
}

resource "aws_ecs_task_definition" "processing" {
  family                   = "${var.env_name}-bankrec-processing-service"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "2048"
  memory                   = "4096"
  execution_role_arn       = aws_iam_role.execution["processing-service"].arn
  task_role_arn            = aws_iam_role.processing_task.arn

  volume {
    name = "tmp"
  }

  container_definitions = jsonencode([
    {
      name                   = "processing-service"
      image                  = "${aws_ecr_repository.services["processing-service"].repository_url}:${var.image_tag}"
      essential              = true
      readonlyRootFilesystem = true
      stopTimeout            = 120 # Fargate max graceful shutdown window (§10.5)
      mountPoints = [
        {
          sourceVolume  = "tmp"
          containerPath = "/tmp"
          readOnly      = false
        }
      ]
      portMappings = [
        {
          name          = "processing"
          containerPort = 3003
          protocol      = "tcp"
          appProtocol   = "http"
        }
      ]
      environment = [
        { name = "NODE_ENV", value = "production" },
        { name = "PROCESSING_SERVICE_PORT", value = "3003" },
        { name = "POSTGRES_HOST", value = var.db_address },
        { name = "POSTGRES_PORT", value = tostring(var.db_port) },
        { name = "POSTGRES_DB", value = "bankrec" },
        { name = "POSTGRES_SSL", value = "true" },
        { name = "LEDGER_DB_USER", value = "ledger_svc" },
        { name = "S3_REGION", value = var.region },
        { name = "S3_BUCKET", value = var.imports_bucket_name },
        { name = "S3_FORCE_PATH_STYLE", value = "false" },
        { name = "BATCH_SIZE", value = "10000" },
        { name = "PREFETCH", value = "1" },
      ]
      secrets = [
        { name = "LEDGER_DB_PASSWORD", valueFrom = var.db_role_secret_arns.ledger },
        { name = "RABBITMQ_URL", valueFrom = "${var.mq_secret_arn}:url::" },
        { name = "INTERNAL_API_TOKEN", valueFrom = var.internal_token_secret_arn },
      ]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.services["processing-service"].name
          awslogs-region        = var.region
          awslogs-stream-prefix = "ecs"
        }
      }
    }
  ])
}

resource "aws_ecs_task_definition" "migrate" {
  family                   = "${var.env_name}-bankrec-migrate"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "512"
  memory                   = "1024"
  execution_role_arn       = aws_iam_role.execution["migrate"].arn
  task_role_arn            = aws_iam_role.migrate_task.arn

  container_definitions = jsonencode([
    {
      name                   = "migrate"
      image                  = "${aws_ecr_repository.services["migrate"].repository_url}:${var.image_tag}"
      essential              = true
      readonlyRootFilesystem = true
      environment = [
        { name = "POSTGRES_HOST", value = var.db_address },
        { name = "POSTGRES_PORT", value = tostring(var.db_port) },
        { name = "POSTGRES_DB", value = "bankrec" },
        { name = "POSTGRES_USER", value = "postgres" },
        { name = "POSTGRES_SSL", value = "true" },
        { name = "IDENTITY_DB_USER", value = "identity_svc" },
        { name = "IMPORT_DB_USER", value = "import_svc" },
        { name = "LEDGER_DB_USER", value = "ledger_svc" },
      ]
      secrets = [
        { name = "POSTGRES_PASSWORD", valueFrom = "${var.db_master_user_secret_arn}:password::" },
        { name = "IDENTITY_DB_PASSWORD", valueFrom = var.db_role_secret_arns.identity },
        { name = "IMPORT_DB_PASSWORD", valueFrom = var.db_role_secret_arns.import },
        { name = "LEDGER_DB_PASSWORD", valueFrom = var.db_role_secret_arns.ledger },
      ]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.services["migrate"].name
          awslogs-region        = var.region
          awslogs-stream-prefix = "ecs"
        }
      }
    }
  ])
}

# --- ECS Services (Service Connect internal mesh, private app subnets) -------

resource "aws_ecs_service" "identity" {
  name            = "${var.env_name}-bankrec-identity-service"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.identity.arn
  desired_count   = var.env_name == "production" ? 2 : 1
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = var.app_subnet_ids
    security_groups  = [var.identity_security_group_id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.identity.arn
    container_name   = "identity-service"
    container_port   = 3001
  }

  service_connect_configuration {
    enabled   = true
    namespace = aws_service_discovery_private_dns_namespace.internal.arn

    service {
      port_name      = "identity"
      discovery_name = "identity-service"

      client_alias {
        dns_name = "identity-service"
        port     = 3001
      }

      dynamic "tls" {
        for_each = local.service_connect_tls_enabled ? [1] : []
        content {
          issuer_cert_authority {
            aws_pca_authority_arn = var.service_connect_tls_pca_arn
          }
          kms_key  = var.kms_key_arn
          role_arn = var.service_connect_tls_role_arn
        }
      }
    }
  }

  depends_on = [aws_lb_listener.http]

  lifecycle {
    ignore_changes = [task_definition]

    precondition {
      condition     = local.service_connect_tls_pca_set == local.service_connect_tls_role_set
      error_message = "service_connect_tls_pca_arn and service_connect_tls_role_arn must both be set or both omitted (R-5)."
    }
  }
}

resource "aws_ecs_service" "import" {
  name            = "${var.env_name}-bankrec-import-service"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.import.arn
  desired_count   = var.env_name == "production" ? 2 : 1
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = var.app_subnet_ids
    security_groups  = [var.import_security_group_id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.import.arn
    container_name   = "import-service"
    container_port   = 3002
  }

  service_connect_configuration {
    enabled   = true
    namespace = aws_service_discovery_private_dns_namespace.internal.arn
  }

  depends_on = [aws_lb_listener.http]

  lifecycle {
    ignore_changes = [task_definition]

    precondition {
      condition     = local.service_connect_tls_pca_set == local.service_connect_tls_role_set
      error_message = "service_connect_tls_pca_arn and service_connect_tls_role_arn must both be set or both omitted (R-5)."
    }
  }
}

resource "aws_ecs_service" "processing" {
  name            = "${var.env_name}-bankrec-processing-service"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.processing.arn
  desired_count   = var.processing_min
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = var.app_subnet_ids
    security_groups  = [var.processing_security_group_id]
    assign_public_ip = false
  }

  # Internal-only Service Connect endpoint for import-service error-report proxy (§10.5)
  service_connect_configuration {
    enabled   = true
    namespace = aws_service_discovery_private_dns_namespace.internal.arn

    service {
      port_name      = "processing"
      discovery_name = "processing-service"

      client_alias {
        dns_name = "processing-service"
        port     = 3003
      }

      dynamic "tls" {
        for_each = local.service_connect_tls_enabled ? [1] : []
        content {
          issuer_cert_authority {
            aws_pca_authority_arn = var.service_connect_tls_pca_arn
          }
          kms_key  = var.kms_key_arn
          role_arn = var.service_connect_tls_role_arn
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [desired_count, task_definition]

    precondition {
      condition     = local.service_connect_tls_pca_set == local.service_connect_tls_role_set
      error_message = "service_connect_tls_pca_arn and service_connect_tls_role_arn must both be set or both omitted (R-5)."
    }
  }
}

# --- Processing Worker Autoscaling (§10.5; queue-depth scaling via aws_queue_metrics is T3) ---

resource "aws_appautoscaling_target" "processing" {
  max_capacity       = var.processing_max
  min_capacity       = var.processing_min
  resource_id        = "service/${aws_ecs_cluster.this.name}/${aws_ecs_service.processing.name}"
  scalable_dimension = "ecs:service:DesiredCount"
  service_namespace  = "ecs"
}

resource "aws_appautoscaling_policy" "processing_cpu" {
  name               = "${var.env_name}-bankrec-processing-cpu"
  policy_type        = "TargetTrackingScaling"
  resource_id        = aws_appautoscaling_target.processing.resource_id
  scalable_dimension = aws_appautoscaling_target.processing.scalable_dimension
  service_namespace  = aws_appautoscaling_target.processing.service_namespace

  target_tracking_scaling_policy_configuration {
    target_value       = 70.0
    scale_in_cooldown  = 180
    scale_out_cooldown = 60

    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}

# --- AWS WAFv2 on CloudFront edge (enabled in production only, §10.5) --------
# CLOUDFRONT-scoped Web ACLs, their log groups and log KMS keys must live in us-east-1.
# The Web ACL is attached through aws_cloudfront_distribution.api.web_acl_id (cloudfront.tf).

resource "aws_wafv2_web_acl" "public" {
  provider    = aws.us_east_1
  count       = var.enable_waf ? 1 : 0
  name        = "${var.env_name}-bankrec-edge-waf"
  description = "CloudFront WAFv2 Web ACL protecting ${var.env_name} BankRec public API edge (§10.5)"
  scope       = "CLOUDFRONT"

  default_action {
    allow {}
  }

  rule {
    name     = "AWSManagedRulesCommonRuleSet"
    priority = 10

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        name        = "AWSManagedRulesCommonRuleSet"
        vendor_name = "AWS"

        # Allow multi-megabyte CSV/XLSX streaming uploads on POST /v1/imports without hitting the 8 KB body cap (R-3).
        rule_action_override {
          name = "SizeRestrictions_BODY"
          action_to_use {
            count {}
          }
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.env_name}-bankrec-waf-common"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "AWSManagedRulesKnownBadInputsRuleSet"
    priority = 20

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        name        = "AWSManagedRulesKnownBadInputsRuleSet"
        vendor_name = "AWS"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.env_name}-bankrec-waf-bad-inputs"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "PerIpRateLimit"
    priority = 30

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit              = 2000
        aggregate_key_type = "IP"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.env_name}-bankrec-waf-rate-limit"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.env_name}-bankrec-waf"
    sampled_requests_enabled   = true
  }
}

data "aws_iam_policy_document" "waf_logs_kms" {
  count = var.enable_waf ? 1 : 0

  statement {
    sid       = "AllowAccountAdministration"
    effect    = "Allow"
    actions   = ["kms:*"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }

  statement {
    sid    = "AllowCloudWatchLogsUsEast1"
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
      identifiers = ["logs.us-east-1.amazonaws.com"]
    }

    condition {
      test     = "ArnLike"
      variable = "kms:EncryptionContext:aws:logs:arn"
      values   = ["arn:aws:logs:us-east-1:${data.aws_caller_identity.current.account_id}:log-group:aws-waf-logs-${var.env_name}-bankrec*"]
    }
  }
}

# Regional KMS keys cannot encrypt log groups in another Region, so WAF logs get a us-east-1 key.
resource "aws_kms_key" "waf_logs" {
  provider                = aws.us_east_1
  count                   = var.enable_waf ? 1 : 0
  description             = "${var.env_name} BankRec CloudFront WAF log encryption (us-east-1)"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy                  = data.aws_iam_policy_document.waf_logs_kms[0].json
}

resource "aws_cloudwatch_log_group" "waf" {
  provider          = aws.us_east_1
  count             = var.enable_waf ? 1 : 0
  name              = "aws-waf-logs-${var.env_name}-bankrec"
  retention_in_days = var.log_retention_days
  kms_key_id        = aws_kms_key.waf_logs[0].arn
}

data "aws_iam_policy_document" "waf_log_delivery" {
  count = var.enable_waf ? 1 : 0

  statement {
    sid    = "AllowWafLogDeliveryToCloudWatch"
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    resources = ["${aws_cloudwatch_log_group.waf[0].arn}:*"]

    principals {
      type        = "Service"
      identifiers = ["delivery.logs.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:aws:logs:us-east-1:${data.aws_caller_identity.current.account_id}:*"]
    }
  }
}

resource "aws_cloudwatch_log_resource_policy" "waf" {
  provider        = aws.us_east_1
  count           = var.enable_waf ? 1 : 0
  policy_name     = "${var.env_name}-bankrec-waf-log-delivery"
  policy_document = data.aws_iam_policy_document.waf_log_delivery[0].json
}

resource "aws_wafv2_web_acl_logging_configuration" "public" {
  provider                = aws.us_east_1
  count                   = var.enable_waf ? 1 : 0
  log_destination_configs = [aws_cloudwatch_log_group.waf[0].arn]
  resource_arn            = aws_wafv2_web_acl.public[0].arn

  depends_on = [aws_cloudwatch_log_resource_policy.waf]
}
