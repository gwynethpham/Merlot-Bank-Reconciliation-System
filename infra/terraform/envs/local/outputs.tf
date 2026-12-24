output "network_name" {
  description = "Local Docker network name."
  value       = module.runtime.network_name
}

output "postgres_endpoint" {
  description = "Local PostgreSQL endpoint."
  value       = module.runtime.postgres_endpoint
}

output "rabbitmq_amqp_endpoint" {
  description = "Local RabbitMQ AMQP endpoint."
  value       = module.runtime.rabbitmq_amqp_endpoint
}

output "rabbitmq_mgmt_endpoint" {
  description = "Local RabbitMQ management UI endpoint."
  value       = module.runtime.rabbitmq_mgmt_endpoint
}

output "s3_endpoint" {
  description = "Local SeaweedFS S3 endpoint."
  value       = module.runtime.s3_endpoint
}
