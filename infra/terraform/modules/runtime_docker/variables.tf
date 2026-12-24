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
  description = "Pinned SeaweedFS S3-compatible storage image (P7-12; never :latest)."
  type        = string
  default     = "chrislusf/seaweedfs:4.59"

  validation {
    condition     = !endswith(var.seaweedfs_image, ":latest")
    error_message = "seaweedfs_image must use a pinned version tag rather than :latest."
  }
}

variable "s3_port" {
  description = "Host port mapped to SeaweedFS S3 port 8333."
  type        = number
  default     = 8333
}

variable "s3_access_key" {
  description = "S3 access key for import-service (read/write/delete/list on imports bucket)."
  type        = string
  sensitive   = true

  validation {
    condition     = length(trimspace(var.s3_access_key)) > 0
    error_message = "s3_access_key must be non-empty so SeaweedFS starts fail-closed."
  }
}

variable "s3_secret_key" {
  description = "S3 secret key for import-service."
  type        = string
  sensitive   = true

  validation {
    condition     = length(trimspace(var.s3_secret_key)) > 0
    error_message = "s3_secret_key must be non-empty so SeaweedFS starts fail-closed."
  }
}

variable "s3_processing_access_key" {
  description = "Optional dedicated read-only S3 access key for processing-service (defaults to s3_access_key)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "s3_processing_secret_key" {
  description = "Optional dedicated read-only S3 secret key for processing-service (defaults to s3_secret_key)."
  type        = string
  default     = ""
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

variable "tls_behind_host_proxy" {
  description = "When true (shared VPS whose host nginx already owns 80/443), Caddy serves plain HTTP on bind_ip:edge_host_port and the host proxy terminates public TLS. When false, Caddy publishes 80/443 and manages TLS itself."
  type        = bool
  default     = false
}

variable "edge_host_port" {
  description = "Loopback host port Caddy publishes when tls_behind_host_proxy is true. Must not collide with other services on the host."
  type        = number
  default     = 8480

  validation {
    condition     = var.edge_host_port >= 1024 && var.edge_host_port <= 65535
    error_message = "edge_host_port must be an unprivileged port between 1024 and 65535."
  }
}

variable "caddy_image" {
  description = "Caddy reverse proxy image used when enable_tls is true."
  type        = string
  default     = "caddy:2-alpine"
}

variable "enable_internal_tls" {
  description = "Enable verified TLS on internal Docker network links (VPS non-local deployments, P7-14)."
  type        = bool
  default     = false
}

variable "internal_tls_cert_dir" {
  description = "Host directory containing private CA and service TLS certs mounted read-only when enable_internal_tls is true."
  type        = string
  default     = null
  nullable    = true
}
