variable "vps_host" {
  description = "Public IP or DNS hostname of the Ubuntu LTS dev VPS (reached over SSH)."
  type        = string
}

variable "vps_ssh_port" {
  description = "SSH port of the dev VPS used by the Terraform Docker provider (e.g. 2222 when sshd does not listen on 22)."
  type        = number
  default     = 22

  validation {
    condition     = var.vps_ssh_port >= 1 && var.vps_ssh_port <= 65535
    error_message = "vps_ssh_port must be between 1 and 65535."
  }
}

variable "vps_user" {
  description = "SSH deploy user on the dev VPS (member of the docker group, key-only auth)."
  type        = string
  default     = "deploy"
}

variable "ssh_key_path" {
  description = "Path to the SSH private key used by the Terraform Docker provider."
  type        = string
}

variable "domain" {
  description = "Public DNS hostname terminated by Caddy with Let's Encrypt TLS (e.g. dev.bankrec.example.com)."
  type        = string
}

variable "behind_host_proxy" {
  description = "True when the VPS host nginx already owns ports 80/443: Caddy listens on 127.0.0.1:edge_host_port and nginx terminates TLS for var.domain."
  type        = bool
  default     = true
}

variable "edge_host_port" {
  description = "Loopback port the host nginx proxies to (Caddy edge) when behind_host_proxy is true."
  type        = number
  default     = 8480
}

variable "registry" {
  description = "Container image registry prefix (e.g. ghcr.io/<owner>)."
  type        = string
}

variable "registry_username" {
  description = "Registry login user for pulling private images (CI: github.actor). Null skips registry auth."
  type        = string
  default     = null
}

variable "registry_password" {
  description = "Registry token for pulling private images (CI: the job's short-lived GITHUB_TOKEN). Null skips registry auth."
  type        = string
  default     = null
  sensitive   = true
}

variable "image_tag" {
  description = "Immutable git SHA image tag published to GHCR by CI."
  type        = string
}

variable "postgres_password" {
  description = "PostgreSQL 18 superuser password (injected via TF_VAR_postgres_password in CI)."
  type        = string
  sensitive   = true
}

variable "rabbitmq_password" {
  description = "RabbitMQ 4.2 app password (injected via TF_VAR_rabbitmq_password in CI)."
  type        = string
  sensitive   = true
}

variable "s3_access_key" {
  description = "SeaweedFS S3 access key for dev."
  type        = string
  sensitive   = true
}

variable "s3_secret_key" {
  description = "SeaweedFS S3 secret key for dev."
  type        = string
  sensitive   = true
}

variable "s3_processing_access_key" {
  description = "Optional dedicated read-only SeaweedFS S3 access key for processing-service (P7-12)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "s3_processing_secret_key" {
  description = "Optional dedicated read-only SeaweedFS S3 secret key for processing-service (P7-12)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "enable_internal_tls" {
  description = "Enable verified TLS on VPS internal Docker network links (P7-14)."
  type        = bool
  default     = false
}

variable "internal_tls_cert_dir" {
  description = "Host directory on the VPS containing private CA and service certificates when enable_internal_tls is true."
  type        = string
  default     = null
  nullable    = true
}

variable "identity_db_password" {
  description = "Least-privilege PostgreSQL password for identity_svc role."
  type        = string
  sensitive   = true
}

variable "import_db_password" {
  description = "Least-privilege PostgreSQL password for import_svc role."
  type        = string
  sensitive   = true
}

variable "ledger_db_password" {
  description = "Least-privilege PostgreSQL password for ledger_svc role."
  type        = string
  sensitive   = true
}

variable "internal_api_token" {
  description = "Shared X-Internal-Token authenticating import-service -> processing-service calls."
  type        = string
  sensitive   = true
}

variable "jwt_private_key_pem" {
  description = "RS256 PKCS#8 private key PEM for identity-service JWT signing."
  type        = string
  sensitive   = true
}
