variable "env_name" {
  description = "Environment identifier used to prefix Docker networks, volumes, and container names (e.g. local, dev)."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9-]+$", var.env_name))
    error_message = "env_name must contain only lowercase alphanumeric characters and hyphens."
  }
}

variable "run_apps_in_containers" {
  description = "When false (local Path B), only backing services run in Docker and apps run natively via pnpm start:dev. When true (VPS dev), apps also run in Docker."
  type        = bool
  default     = false
}

variable "bind_ip" {
  description = "Host IP interface to bind published backing-service ports. Keep 127.0.0.1 so data stores are never exposed publicly."
  type        = string
  default     = "127.0.0.1"

  validation {
    condition     = length(trimspace(var.bind_ip)) > 0
    error_message = "bind_ip must be a non-empty IP address (recommended: 127.0.0.1)."
  }
}

variable "postgres_image" {
  description = "PostgreSQL Docker image (parity with docker-compose.yml and RDS PG 18)."
  type        = string
  default     = "postgres:18"
}

variable "postgres_db" {
  description = "PostgreSQL database name."
  type        = string
  default     = "bankrec"
}

variable "postgres_user" {
  description = "PostgreSQL superuser name."
  type        = string
  default     = "postgres"
}

variable "postgres_password" {
  description = "PostgreSQL superuser password."
  type        = string
  sensitive   = true

  validation {
    condition     = length(var.postgres_password) >= 8
    error_message = "postgres_password must be at least 8 characters long."
  }
}

variable "postgres_port" {
  description = "Host port mapped to PostgreSQL 5432."
  type        = number
  default     = 5432
}

variable "rabbitmq_image" {
  description = "RabbitMQ Docker image pinned to 4.2-management for Amazon MQ 4.2 parity."
  type        = string
  default     = "rabbitmq:4.2-management"
}

variable "rabbitmq_user" {
  description = "RabbitMQ default username."
  type        = string
  default     = "bankrec"
}

variable "rabbitmq_password" {
  description = "RabbitMQ default password."
  type        = string
  sensitive   = true

  validation {
    condition     = length(var.rabbitmq_password) >= 8
    error_message = "rabbitmq_password must be at least 8 characters long."
  }
}

variable "rabbitmq_port" {
  description = "Host port mapped to RabbitMQ AMQP 5672."
  type        = number
  default     = 5672
}

variable "rabbitmq_mgmt_port" {
  description = "Host port mapped to RabbitMQ Management UI 15672."
  type        = number
  default     = 15672
}

variable "rabbitmq_conf_path" {
  description = "Optional absolute host path to docker/rabbitmq/rabbitmq.conf mounted read-only into RabbitMQ for consumer_timeout parity."
  type        = string
  default     = null
  nullable    = true
}

variable "seaweedfs_image" {
  description = "SeaweedFS S3-compatible storage image."
  type        = string
  default     = "chrislusf/seaweedfs:latest"
}

variable "s3_port" {
  description = "Host port mapped to SeaweedFS S3 port 8333."
  type        = number
  default     = 8333
}

variable "s3_access_key" {
  description = "S3 access key used by applications talking to SeaweedFS."
  type        = string
  sensitive   = true
}

variable "s3_secret_key" {
  description = "S3 secret key used by applications talking to SeaweedFS."
  type        = string
  sensitive   = true
}

variable "registry" {
  description = "Container registry prefix (e.g. ghcr.io/<owner>) when run_apps_in_containers is true."
  type        = string
  default     = ""
}

variable "image_tag" {
  description = "Immutable container image tag (e.g. git SHA) when run_apps_in_containers is true."
  type        = string
  default     = "latest"
}

variable "app_env_overrides" {
  description = "Optional per-service environment variable lists (KEY=VALUE) injected when run_apps_in_containers is true."
  type        = map(list(string))
  default     = {}
  sensitive   = true
}

variable "identity_service_port" {
  description = "Port exposed by identity-service."
  type        = number
  default     = 3001
}

variable "import_service_port" {
  description = "Port exposed by import-service."
  type        = number
  default     = 3002
}

variable "processing_service_port" {
  description = "Internal-only port for processing-service (never published to the host)."
  type        = number
  default     = 3003
}

variable "enable_tls" {
  description = "When true (VPS dev), starts Caddy on ports 80/443 with automatic TLS proxying /oauth/* and /v1/*."
  type        = bool
  default     = false
}

variable "domain" {
  description = "Public domain name served by Caddy when enable_tls is true."
  type        = string
  default     = ""
}

variable "caddy_image" {
  description = "Caddy reverse proxy image used when enable_tls is true."
  type        = string
  default     = "caddy:2-alpine"
}
