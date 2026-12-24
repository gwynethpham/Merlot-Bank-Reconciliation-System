variable "env_name" {
  description = "Environment name prefix (e.g. staging, production)."
  type        = string
}

variable "region" {
  description = "AWS region (used for CloudWatch Logs KMS key policy)."
  type        = string
}

variable "data_subnet_ids" {
  description = "Private data subnet IDs for RDS and Amazon MQ."
  type        = list(string)
}

variable "db_security_group_id" {
  description = "Security group ID attached to RDS PostgreSQL."
  type        = string
}

variable "mq_security_group_id" {
  description = "Security group ID attached to Amazon MQ RabbitMQ."
  type        = string
}

variable "pg_version" {
  description = "RDS PostgreSQL engine version (§10.5)."
  type        = string
  default     = "18"
}

variable "db_instance_class" {
  description = "RDS instance class (e.g. db.t4g.medium, db.m7g.large)."
  type        = string
}

variable "db_storage_gb" {
  description = "Initial RDS gp3 allocated storage in GiB."
  type        = number
  default     = 50
}

variable "db_max_storage_gb" {
  description = "Maximum RDS autoscaling storage ceiling in GiB; 0 disables storage autoscaling."
  type        = number
  default     = 500
}

variable "db_multi_az" {
  description = "Enable RDS Multi-AZ deployment."
  type        = bool
}

variable "db_backup_days" {
  description = "Automated RDS backup retention period in days."
  type        = number
}

variable "deletion_protection" {
  description = "Enable deletion protection and final snapshot on RDS."
  type        = bool
}

variable "rabbitmq_version" {
  description = "Amazon MQ RabbitMQ engine version (4.2 requires mq.m7g instance types, §10.5)."
  type        = string
  default     = "4.2"
}

variable "mq_deployment_mode" {
  description = "Amazon MQ deployment mode: SINGLE_INSTANCE or CLUSTER_MULTI_AZ."
  type        = string

  validation {
    condition     = contains(["SINGLE_INSTANCE", "CLUSTER_MULTI_AZ"], var.mq_deployment_mode)
    error_message = "mq_deployment_mode must be SINGLE_INSTANCE or CLUSTER_MULTI_AZ."
  }
}

variable "mq_instance_type" {
  description = "Amazon MQ host instance type (mq.m7g.* for RabbitMQ 4.2)."
  type        = string

  validation {
    condition     = startswith(var.mq_instance_type, "mq.m7g.")
    error_message = "RabbitMQ 4.2 on Amazon MQ requires mq.m7g.* instance types (§10.5)."
  }
}

variable "s3_versioning" {
  description = "Enable S3 object versioning on the imports bucket."
  type        = bool
}

variable "s3_expiration_days" {
  description = "Lifecycle retention in days for raw uploaded files under imports/ (§14 assumed 90 days)."
  type        = number
  default     = 90
}
