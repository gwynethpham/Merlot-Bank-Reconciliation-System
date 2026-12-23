output "network_name" {
  description = "Docker network created for the environment."
  value       = docker_network.this.name
}

output "postgres_endpoint" {
  description = "PostgreSQL connection endpoint on bind_ip."
  value       = "${var.bind_ip}:${var.postgres_port}"
}

output "rabbitmq_amqp_endpoint" {
  description = "RabbitMQ AMQP endpoint on bind_ip."
  value       = "${var.bind_ip}:${var.rabbitmq_port}"
}

output "rabbitmq_mgmt_endpoint" {
  description = "RabbitMQ management UI endpoint on bind_ip."
  value       = "http://${var.bind_ip}:${var.rabbitmq_mgmt_port}"
}

output "s3_endpoint" {
  description = "SeaweedFS S3 endpoint on bind_ip."
  value       = "http://${var.bind_ip}:${var.s3_port}"
}

output "backing_containers" {
  description = "Names of the backing service containers managed by this module."
  value = {
    postgres  = docker_container.postgres.name
    rabbitmq  = docker_container.rabbitmq.name
    seaweedfs = docker_container.seaweedfs.name
  }
}

output "app_containers" {
  description = "Map of application container names when run_apps_in_containers is true."
  value       = { for k, v in docker_container.app : k => v.name }
}

output "caddy_container" {
  description = "Caddy TLS reverse proxy container name when enable_tls is true (null otherwise)."
  value       = var.enable_tls ? docker_container.caddy[0].name : null
}
