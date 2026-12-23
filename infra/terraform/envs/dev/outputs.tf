output "network_name" {
  description = "Docker network isolating dev backing services and application containers."
  value       = module.runtime.network_name
}

output "backing_containers" {
  description = "Provisioned backing-service container names on the dev VPS."
  value       = module.runtime.backing_containers
}

output "app_containers" {
  description = "Provisioned application container names on the dev VPS."
  value       = module.runtime.app_containers
}

output "caddy_container" {
  description = "Caddy TLS reverse proxy container name (only public ports 80/443)."
  value       = module.runtime.caddy_container
}

output "public_base_url" {
  description = "HTTPS base URL served by Caddy for /oauth/* and /v1/* endpoints."
  value       = "https://${var.domain}"
}
