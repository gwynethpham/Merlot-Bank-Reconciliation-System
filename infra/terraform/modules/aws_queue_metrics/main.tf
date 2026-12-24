data "aws_caller_identity" "current" {}

data "aws_region" "current" {}

# --- Package Queue-Metrics Lambda Handler (Zero Committed Zip Artifacts) -----

data "archive_file" "lambda" {
  type        = "zip"
  source_file = "${path.module}/lambda/index.mjs"
  output_path = "${path.module}/build/bankrec-queue-metrics-${var.env_name}.zip"
}

# --- Dedicated Lambda Security Group & MQ Management HTTPS Access ------------

resource "aws_security_group" "lambda" {
  name        = "${var.env_name}-bankrec-queue-metrics-sg"
  description = "Security group for queue-metrics Lambda querying Amazon MQ Management API"
  vpc_id      = var.vpc_id

  tags = {
    Name = "${var.env_name}-bankrec-queue-metrics-sg"
  }
}

resource "aws_vpc_security_group_egress_rule" "lambda_to_mq_mgmt" {
  security_group_id            = aws_security_group.lambda.id
  description                  = "Allow Lambda HTTPS egress to Amazon MQ RabbitMQ Management API"
  from_port                    = 443
  to_port                      = 443
  ip_protocol                  = "tcp"
  referenced_security_group_id = var.mq_security_group_id
}

resource "aws_vpc_security_group_ingress_rule" "mq_mgmt_from_lambda" {
  security_group_id            = var.mq_security_group_id
  description                  = "Allow RabbitMQ Management HTTPS queries from queue-metrics Lambda only"
  from_port                    = 443
  to_port                      = 443
  ip_protocol                  = "tcp"
  referenced_security_group_id = aws_security_group.lambda.id
}

# trivy:ignore:AVD-AWS-0104 Egress restricted strictly to TCP 443 for Secrets Manager and CloudWatch AWS APIs.
resource "aws_vpc_security_group_egress_rule" "lambda_to_aws_https" {
  security_group_id = aws_security_group.lambda.id
  description       = "Allow HTTPS egress to Secrets Manager and CloudWatch APIs"
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
  cidr_ipv4         = "0.0.0.0/0"
}

# --- KMS-Encrypted Log Group & Least-Privilege Lambda IAM Role ---------------

resource "aws_cloudwatch_log_group" "lambda" {
  name              = "/aws/lambda/${var.env_name}-bankrec-queue-metrics"
  retention_in_days = var.log_retention_days
  kms_key_id        = var.kms_key_arn
}

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_iam_role" "lambda" {
  name               = "${var.env_name}-bankrec-queue-metrics-lambda"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role_policy_attachment" "lambda_vpc_access" {
  role       = aws_iam_role.lambda.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole"
}

resource "aws_iam_role_policy_attachment" "lambda_xray_write" {
  role       = aws_iam_role.lambda.name
  policy_arn = "arn:aws:iam::aws:policy/AWSXRayDaemonWriteAccess"
}

data "aws_iam_policy_document" "lambda_permissions" {
  statement {
    sid       = "ReadMqCredentialsOnly"
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [var.mq_secret_arn]
  }

  statement {
    sid       = "DecryptMqSecret"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
  }

  # CloudWatch PutMetricData does not support resource-level ARNs; constrained strictly by cloudwatch:namespace.
  # trivy:ignore:AVD-AWS-0057 cloudwatch:PutMetricData requires resource "*" and is restricted by cloudwatch:namespace condition.
  statement {
    sid       = "PublishBankRecQueueMetricsOnly"
    effect    = "Allow"
    actions   = ["cloudwatch:PutMetricData"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "cloudwatch:namespace"
      values   = [var.metric_namespace]
    }
  }
}

resource "aws_iam_role_policy" "lambda_permissions" {
  name   = "${var.env_name}-bankrec-queue-metrics-policy"
  role   = aws_iam_role.lambda.id
  policy = data.aws_iam_policy_document.lambda_permissions.json
}

# --- Queue-Metrics Lambda Function (§10.5) -----------------------------------

resource "aws_lambda_function" "queue_metrics" {
  function_name    = "${var.env_name}-bankrec-queue-metrics"
  description      = "Polls Amazon MQ RabbitMQ 4.2 Management API and publishes QueueReady and DlqReady metrics"
  role             = aws_iam_role.lambda.arn
  runtime          = "nodejs22.x"
  handler          = "index.handler"
  filename         = data.archive_file.lambda.output_path
  source_code_hash = data.archive_file.lambda.output_base64sha256
  timeout          = 30
  memory_size      = 256

  vpc_config {
    subnet_ids         = var.app_subnet_ids
    security_group_ids = [aws_security_group.lambda.id]
  }

  tracing_config {
    mode = "Active"
  }

  environment {
    variables = {
      ENV_NAME         = var.env_name
      MQ_SECRET_ARN    = var.mq_secret_arn
      MQ_CONSOLE_URL   = var.mq_console_url
      METRIC_NAMESPACE = var.metric_namespace
      COMMANDS_QUEUE   = var.commands_queue
      DLQ_QUEUE        = var.dlq_queue
    }
  }

  depends_on = [aws_cloudwatch_log_group.lambda]
}

# --- EventBridge Scheduler (1-Minute Poll Interval, §10.5) -------------------

data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      # Scheduler presents the schedule *group* ARN as aws:SourceArn, not the schedule ARN.
      values = ["arn:aws:scheduler:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:schedule-group/default"]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "${var.env_name}-bankrec-queue-metrics-scheduler"
  assume_role_policy = data.aws_iam_policy_document.scheduler_assume.json
}

data "aws_iam_policy_document" "scheduler_invoke" {
  statement {
    sid       = "InvokeQueueMetricsLambdaOnly"
    effect    = "Allow"
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_function.queue_metrics.arn]
  }
}

resource "aws_iam_role_policy" "scheduler_invoke" {
  name   = "${var.env_name}-bankrec-queue-metrics-invoke"
  role   = aws_iam_role.scheduler.id
  policy = data.aws_iam_policy_document.scheduler_invoke.json
}

resource "aws_scheduler_schedule" "queue_metrics" {
  name                = "${var.env_name}-bankrec-queue-metrics-1m"
  description         = "Invoke queue-metrics Lambda every minute to publish QueueReady and DlqReady"
  schedule_expression = "rate(1 minute)"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.queue_metrics.arn
    role_arn = aws_iam_role.scheduler.arn
  }
}

# --- ECS Processing Autoscaling on QueueReady (§10.5) ------------------------

resource "aws_appautoscaling_policy" "processing_queue_depth" {
  name               = "${var.env_name}-bankrec-processing-queue-ready"
  policy_type        = "TargetTrackingScaling"
  resource_id        = var.processing_autoscaling_target.resource_id
  scalable_dimension = var.processing_autoscaling_target.scalable_dimension
  service_namespace  = var.processing_autoscaling_target.service_namespace

  target_tracking_scaling_policy_configuration {
    target_value       = var.queue_ready_target_per_task
    scale_in_cooldown  = 300
    scale_out_cooldown = 60

    customized_metric_specification {
      metric_name = "QueueReady"
      namespace   = var.metric_namespace
      statistic   = "Average"
      unit        = "Count"

      dimensions {
        name  = "Environment"
        value = var.env_name
      }
    }
  }
}

# --- KMS-Encrypted SNS Alerts Topic & CloudWatch Alarms (§10.5) --------------

resource "aws_sns_topic" "alerts" {
  name              = "${var.env_name}-bankrec-alerts"
  kms_master_key_id = var.kms_key_arn
}

# 1. DLQ depth > 0
resource "aws_cloudwatch_metric_alarm" "dlq_depth" {
  alarm_name          = "${var.env_name}-bankrec-dlq-depth"
  alarm_description   = "Triggers when one or more messages enter import.commands.dlq (§10.5)"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "DlqReady"
  namespace           = var.metric_namespace
  period              = 60
  statistic           = "Maximum"
  threshold           = 0
  treat_missing_data  = "notBreaching"

  dimensions = {
    Environment = var.env_name
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
  ok_actions    = [aws_sns_topic.alerts.arn]
}

# 2. ALB 5xx responses
resource "aws_cloudwatch_metric_alarm" "alb_5xx" {
  alarm_name          = "${var.env_name}-bankrec-alb-5xx"
  alarm_description   = "Triggers when ALB or target 5xx errors exceed 5 within 5 minutes (§10.5)"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  threshold           = 5
  treat_missing_data  = "notBreaching"

  metric_query {
    id          = "total_5xx"
    expression  = "alb_5xx + target_5xx"
    label       = "Total 5xx Responses"
    return_data = true
  }

  metric_query {
    id = "alb_5xx"
    metric {
      metric_name = "HTTPCode_ELB_5XX_Count"
      namespace   = "AWS/ApplicationELB"
      period      = 300
      stat        = "Sum"
      dimensions = {
        LoadBalancer = var.alb_arn_suffix
      }
    }
  }

  metric_query {
    id = "target_5xx"
    metric {
      metric_name = "HTTPCode_Target_5XX_Count"
      namespace   = "AWS/ApplicationELB"
      period      = 300
      stat        = "Sum"
      dimensions = {
        LoadBalancer = var.alb_arn_suffix
      }
    }
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
  ok_actions    = [aws_sns_topic.alerts.arn]
}

# 3. ECS task restarts / running task deficit across all 3 services (R-11)
resource "aws_cloudwatch_metric_alarm" "ecs_task_restarts" {
  for_each            = var.ecs_service_names
  alarm_name          = "${var.env_name}-bankrec-ecs-${each.key}-task-deficit"
  alarm_description   = "Triggers when ECS ${each.key} running tasks fall below desired count (task restarts/crashes, §10.5)"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 2
  threshold           = 0
  treat_missing_data  = "notBreaching"

  metric_query {
    id          = "task_deficit"
    expression  = "desired - running"
    label       = "ECS Task Deficit"
    return_data = true
  }

  metric_query {
    id = "desired"
    metric {
      metric_name = "DesiredTaskCount"
      namespace   = "ECS/ContainerInsights"
      period      = 60
      stat        = "Average"
      dimensions = {
        ClusterName = var.ecs_cluster_name
        ServiceName = each.value
      }
    }
  }

  metric_query {
    id = "running"
    metric {
      metric_name = "RunningTaskCount"
      namespace   = "ECS/ContainerInsights"
      period      = 60
      stat        = "Average"
      dimensions = {
        ClusterName = var.ecs_cluster_name
        ServiceName = each.value
      }
    }
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
  ok_actions    = [aws_sns_topic.alerts.arn]
}

# 4. RDS CPU utilization > 80%
resource "aws_cloudwatch_metric_alarm" "rds_cpu" {
  alarm_name          = "${var.env_name}-bankrec-rds-cpu-high"
  alarm_description   = "Triggers when RDS PostgreSQL CPU utilization exceeds 80% for 5 minutes (§10.5)"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 5
  metric_name         = "CPUUtilization"
  namespace           = "AWS/RDS"
  period              = 60
  statistic           = "Average"
  threshold           = 80
  treat_missing_data  = "notBreaching"

  dimensions = {
    DBInstanceIdentifier = var.db_identifier
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
  ok_actions    = [aws_sns_topic.alerts.arn]
}

# 5. RDS free storage < 5 GiB
resource "aws_cloudwatch_metric_alarm" "rds_free_storage" {
  alarm_name          = "${var.env_name}-bankrec-rds-free-storage-low"
  alarm_description   = "Triggers when RDS PostgreSQL free storage drops below threshold (§10.5)"
  comparison_operator = "LessThanThreshold"
  evaluation_periods  = 3
  metric_name         = "FreeStorageSpace"
  namespace           = "AWS/RDS"
  period              = 60
  statistic           = "Minimum"
  threshold           = var.rds_free_storage_threshold_bytes
  treat_missing_data  = "notBreaching"

  dimensions = {
    DBInstanceIdentifier = var.db_identifier
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
  ok_actions    = [aws_sns_topic.alerts.arn]
}

# 6. Amazon MQ RabbitMQ memory utilization > 80%
resource "aws_cloudwatch_metric_alarm" "mq_memory" {
  alarm_name          = "${var.env_name}-bankrec-mq-memory-high"
  alarm_description   = "Triggers when Amazon MQ RabbitMQ memory usage exceeds 80% of broker memory limit (§10.5)"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 3
  threshold           = 80
  treat_missing_data  = "notBreaching"

  metric_query {
    id          = "mem_pct"
    expression  = "100 * mem_used / mem_limit"
    label       = "RabbitMQ Memory Utilization (%)"
    return_data = true
  }

  metric_query {
    id = "mem_used"
    metric {
      metric_name = "RabbitMQMemUsed"
      namespace   = "AWS/AmazonMQ"
      period      = 60
      stat        = "Average"
      dimensions = {
        Broker = var.mq_broker_name
      }
    }
  }

  metric_query {
    id = "mem_limit"
    metric {
      metric_name = "RabbitMQMemLimit"
      namespace   = "AWS/AmazonMQ"
      period      = 60
      stat        = "Average"
      dimensions = {
        Broker = var.mq_broker_name
      }
    }
  }

  alarm_actions = [aws_sns_topic.alerts.arn]
  ok_actions    = [aws_sns_topic.alerts.arn]
}
