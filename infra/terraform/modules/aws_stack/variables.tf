variable "env_name" {
  description = "Environment identifier (staging or production)."
  type        = string

  validation {
    condition     = contains(["staging", "production"], var.env_name)
    error_message = "env_name must be 'staging' or 'production'."
  }
}

variable "region" {
  description = "AWS region (default ap-southeast-1 per §10.5)."
  type        = string
  default     = "ap-southeast-1"
}

variable "azs" {
  description = "Availability zones for VPC subnets."
  type        = list(string)
  default     = ["ap-southeast-1a", "ap-southeast-1b"]
}

variable "vpc_cidr" {
  description = "CIDR block for the environment VPC."
  type        = string
  default     = "10.20.0.0/16"
}

variable "image_tag" {
  description = "Container image tag deployed to ECS services (e.g. git SHA or v* tag)."
  type        = string
}

variable "acm_certificate_arn" {
  description = "ACM TLS certificate ARN for the public ALB HTTPS listener."
  type        = string
}

variable "nat_gateway_mode" {
  description = "NAT Gateway mode: 'single' (staging) or 'per_az' (production)."
  type        = string
}

variable "db_instance_class" {
  description = "RDS PostgreSQL instance class."
  type        = string
}

variable "db_multi_az" {
  description = "Enable RDS Multi-AZ."
  type        = bool
}

variable "db_backup_days" {
  description = "RDS automated backup retention in days."
  type        = number
}

variable "deletion_protection" {
  description = "Enable deletion protection for RDS."
  type        = bool
}

variable "mq_deployment_mode" {
  description = "Amazon MQ deployment mode: SINGLE_INSTANCE or CLUSTER_MULTI_AZ."
  type        = string
}

variable "mq_instance_type" {
  description = "Amazon MQ instance type (mq.m7g.* for RabbitMQ 4.2)."
  type        = string
}

variable "processing_min" {
  description = "Minimum processing-service ECS Fargate tasks."
  type        = number
}

variable "processing_max" {
  description = "Maximum processing-service ECS Fargate tasks."
  type        = number
}

variable "enable_waf" {
  description = "Enable AWS WAF (T3 module hook; false in staging, true in production)."
  type        = bool
}

variable "s3_versioning" {
  description = "Enable S3 versioning on the imports bucket."
  type        = bool
}

variable "alb_idle_timeout" {
  description = "ALB idle timeout in seconds (up to 4000 s for streaming uploads)."
  type        = number
  default     = 3600
}
