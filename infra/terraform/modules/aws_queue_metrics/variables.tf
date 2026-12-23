variable "env_name" {
  description = "Environment identifier (staging or production)."
  type        = string
}

variable "vpc_id" {
  description = "VPC ID hosting the Lambda function and Amazon MQ broker."
  type        = string
}

variable "app_subnet_ids" {
  description = "Private application subnet IDs for the queue-metrics Lambda."
  type        = list(string)
}

variable "mq_security_group_id" {
  description = "Security group ID protecting the Amazon MQ RabbitMQ broker."
  type        = string
}

variable "mq_console_url" {
  description = "HTTPS Management API base URL of the Amazon MQ RabbitMQ 4.2 broker."
  type        = string
}

variable "mq_broker_name" {
  description = "Amazon MQ broker name used for CloudWatch memory alarm dimensions."
  type        = string
}

variable "mq_secret_arn" {
  description = "Secrets Manager ARN containing the Amazon MQ app username and password."
  type        = string
}

variable "kms_key_arn" {
  description = "Shared KMS CMK ARN encrypting secrets, SNS alerts, and Lambda CloudWatch logs."
  type        = string
}

variable "alb_arn_suffix" {
  description = "ALB ARN suffix (app/<name>/<id>) used for ALB 5xx CloudWatch alarm dimensions."
  type        = string
}

variable "ecs_cluster_name" {
  description = "ECS cluster name used for task restart/deficit alarms."
  type        = string
}

variable "ecs_service_names" {
  description = "Map of ECS service names (identity, import, processing) monitored for task restarts/deficits (§10.5, R-11)."
  type        = map(string)
}

variable "processing_autoscaling_target" {
  description = "ECS AppAutoScaling target identifiers for attaching the QueueReady target-tracking policy."
  type = object({
    resource_id        = string
    scalable_dimension = string
    service_namespace  = string
  })
}

variable "db_identifier" {
  description = "RDS PostgreSQL instance identifier used for CPU and FreeStorageSpace alarms."
  type        = string
}

variable "metric_namespace" {
  description = "Custom CloudWatch metric namespace for QueueReady and DlqReady."
  type        = string
  default     = "BankRec/RabbitMQ"
}

variable "commands_queue" {
  description = "RabbitMQ quorum queue name holding import processing commands (§4, libs/contracts/src/topology.ts)."
  type        = string
  default     = "import.commands.q"
}

variable "dlq_queue" {
  description = "RabbitMQ dead-letter queue name (§4)."
  type        = string
  default     = "import.commands.dlq"
}

variable "queue_ready_target_per_task" {
  description = "Target QueueReady depth per ECS processing worker for autoscaling."
  type        = number
  default     = 5
}

variable "log_retention_days" {
  description = "CloudWatch log retention in days for the queue-metrics Lambda."
  type        = number
  default     = 30
}

variable "rds_free_storage_threshold_bytes" {
  description = "Minimum RDS free storage in bytes before alarming (default 5 GiB)."
  type        = number
  default     = 5368709120
}
