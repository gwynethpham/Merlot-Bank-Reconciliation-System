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

variable "app_subnet_ids" {
  description = "Private application subnet IDs for ECS Fargate services and the internal ALB."
  type        = list(string)
}

variable "alb_security_group_id" {
  description = "Security group ID attached to the internal ALB (CloudFront VPC origin ingress only)."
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

variable "custom_domain" {
  description = "Optional public hostname (e.g. api.example.vn) served by CloudFront. Empty uses the default *.cloudfront.net domain."
  type        = string
  default     = ""
  nullable    = false

  validation {
    condition     = var.custom_domain == "" || can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$", var.custom_domain))
    error_message = "custom_domain must be empty or a lowercase DNS hostname such as api.example.vn."
  }
}

variable "custom_domain_certificate_arn" {
  description = "ACM certificate ARN in us-east-1 covering custom_domain (required only when custom_domain is set)."
  type        = string
  default     = ""
  nullable    = false
}

variable "cloudfront_origin_read_timeout" {
  description = "Seconds CloudFront waits for the internal ALB response (1-60 by default; up to 180 after a CloudFront quota increase)."
  type        = number
  default     = 60

  validation {
    condition     = var.cloudfront_origin_read_timeout >= 1 && var.cloudfront_origin_read_timeout <= 180
    error_message = "cloudfront_origin_read_timeout must be between 1 and 180 seconds."
  }
}

variable "cloudfront_price_class" {
  description = "CloudFront price class (PriceClass_200 includes Asia edge locations incl. Vietnam/Singapore)."
  type        = string
  default     = "PriceClass_200"

  validation {
    condition     = contains(["PriceClass_100", "PriceClass_200", "PriceClass_All"], var.cloudfront_price_class)
    error_message = "cloudfront_price_class must be PriceClass_100, PriceClass_200 or PriceClass_All."
  }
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

variable "service_connect_tls_pca_arn" {
  description = "Optional AWS Private CA ARN enabling native ECS Service Connect mTLS between internal services (P7-14)."
  type        = string
  default     = null
  nullable    = true
}

variable "service_connect_tls_role_arn" {
  description = "Optional IAM role ARN authorizing ECS Service Connect to issue TLS certificates from Private CA (P7-14)."
  type        = string
  default     = null
  nullable    = true
}
