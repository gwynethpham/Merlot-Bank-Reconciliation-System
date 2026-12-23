output "kms_key_arn" {
  description = "ARN of the shared data-tier KMS CMK."
  value       = aws_kms_key.data.arn
}

output "db_address" {
  description = "RDS PostgreSQL hostname."
  value       = aws_db_instance.this.address
}

output "db_port" {
  description = "RDS PostgreSQL port."
  value       = aws_db_instance.this.port
}

output "db_identifier" {
  description = "RDS PostgreSQL instance identifier (for CloudWatch alarms)."
  value       = aws_db_instance.this.identifier
}

output "db_master_user_secret_arn" {
  description = "Secrets Manager ARN of the RDS-managed master password."
  value       = aws_db_instance.this.master_user_secret[0].secret_arn
}

output "mq_broker_id" {
  description = "Amazon MQ broker ID."
  value       = aws_mq_broker.this.id
}

output "mq_broker_name" {
  description = "Amazon MQ broker name (for CloudWatch alarms)."
  value       = aws_mq_broker.this.broker_name
}

output "mq_amqp_endpoint" {
  description = "Amazon MQ AMQPS endpoint."
  value       = try(aws_mq_broker.this.instances[0].endpoints[0], "")
}

output "mq_console_url" {
  description = "Amazon MQ RabbitMQ Management HTTPS URL."
  value       = try(aws_mq_broker.this.instances[0].console_url, "")
}

output "mq_secret_arn" {
  description = "Secrets Manager ARN storing Amazon MQ app credentials."
  value       = aws_secretsmanager_secret.mq.arn
}

output "jwt_secret_arn" {
  description = "Secrets Manager ARN storing identity-service RS256 signing key."
  value       = aws_secretsmanager_secret.jwt_signing_key.arn
}

output "internal_token_secret_arn" {
  description = "Secrets Manager ARN storing X-Internal-Token."
  value       = aws_secretsmanager_secret.internal_api_token.arn
}

output "db_role_secret_arns" {
  description = "Map of Secrets Manager ARNs for per-schema DB roles (identity, import, ledger)."
  value = {
    identity = aws_secretsmanager_secret.db_roles["identity"].arn
    import   = aws_secretsmanager_secret.db_roles["import"].arn
    ledger   = aws_secretsmanager_secret.db_roles["ledger"].arn
  }
}

output "imports_bucket_name" {
  description = "S3 imports bucket name."
  value       = aws_s3_bucket.imports.bucket
}

output "imports_bucket_arn" {
  description = "S3 imports bucket ARN."
  value       = aws_s3_bucket.imports.arn
}
