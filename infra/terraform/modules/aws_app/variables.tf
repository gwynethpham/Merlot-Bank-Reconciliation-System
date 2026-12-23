variable "env_name" {
  description = "Environment name prefix (e.g. staging, production)."
  type        = string
}

variable "region" {
  description = "AWS region."
  type        = string
}

variable "image_tag" {
  description = "Immutable container image tag deployed to ECS services (e.g. git SHA)."
  type        = string
}

variable "vpc_id" {
  description = "VPC ID hosting ECS and ALB."
  type        = string
}

variable "public_subnet_ids" {
  description = "Public subnet IDs for the public ALB."
  type        = list(string)
}

variable "app_subnet_ids" {
  description = "Private application subnet IDs for ECS Fargate services."
  type        = list(string)
}

variable "alb_security_group_id" {
  description = "Security group ID attached to the public ALB."
  type        = string
}

variable "identity_security_group_id" {
  description = "Security group ID attached to identity-service tasks."
  type        = string
}

variable "import_security_group_id" {
  description = "Security group ID attached to import-service tasks."
  type        = string
}

variable "processing_security_group_id" {
  description = "Security group ID attached to processing-service tasks."
  type        = string
}

variable "acm_certificate_arn" {
  description = "ACM TLS certificate ARN attached to the ALB HTTPS listener."
  type        = string
}

variable "alb_idle_timeout" {
  description = "ALB idle timeout in seconds (raised for large streaming uploads, up to 4000 s, §10.5)."
  type        = number
  default     = 3600

  validation {
    condition     = var.alb_idle_timeout >= 60 && var.alb_idle_timeout <= 4000
    error_message = "alb_idle_timeout must be between 60 and 4000 seconds."
  }
}

variable "db_address" {
  description = "RDS PostgreSQL hostname."
  type        = string
}

variable "db_port" {
  description = "RDS PostgreSQL port."
  type        = number
  default     = 5432
}

variable "db_master_user_secret_arn" {
  description = "Secrets Manager ARN for RDS master credentials (used only by one-shot migrate task)."
  type        = string
}

variable "db_role_secret_arns" {
  description = "Map of per-schema DB role Secrets Manager ARNs (identity, import, ledger)."
  type = object({
    identity = string
    import   = string
    ledger   = string
  })
}

variable "mq_secret_arn" {
  description = "Secrets Manager ARN storing Amazon MQ credentials and AMQPS URL."
  type        = string
}

variable "jwt_secret_arn" {
  description = "Secrets Manager ARN storing RS256 JWT private key PEM."
  type        = string
}

variable "internal_token_secret_arn" {
  description = "Secrets Manager ARN storing X-Internal-Token."
  type        = string
}

variable "imports_bucket_name" {
  description = "S3 imports bucket name."
  type        = string
}

variable "imports_bucket_arn" {
  description = "S3 imports bucket ARN."
  type        = string
}

variable "kms_key_arn" {
  description = "Shared KMS CMK ARN for ECR, CloudWatch Logs, S3, and Secrets Manager decryption."
  type        = string
}

variable "processing_min" {
  description = "Minimum ECS Fargate task count for processing-service."
  type        = number
}

variable "processing_max" {
  description = "Maximum ECS Fargate task count for processing-service."
  type        = number
}

variable "enable_waf" {
  description = "Feature flag for AWS WAF association (WAF Web ACL is T3 per §10.5)."
  type        = bool
  default     = false
}

variable "log_retention_days" {
  description = "CloudWatch Logs retention period in days."
  type        = number
  default     = 30
}
