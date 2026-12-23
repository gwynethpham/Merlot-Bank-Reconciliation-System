variable "postgres_password" {
  description = "Local PostgreSQL superuser password (must match .env POSTGRES_PASSWORD)."
  type        = string
  sensitive   = true
}

variable "rabbitmq_password" {
  description = "Local RabbitMQ password (must match .env RABBITMQ_PASSWORD)."
  type        = string
  sensitive   = true
}

variable "s3_access_key" {
  description = "Local SeaweedFS S3 access key (must match .env S3_ACCESS_KEY)."
  type        = string
  sensitive   = true
}

variable "s3_secret_key" {
  description = "Local SeaweedFS S3 secret key (must match .env S3_SECRET_KEY)."
  type        = string
  sensitive   = true
}
