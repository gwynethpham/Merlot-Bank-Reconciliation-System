output "alb_dns_name" {
  description = "Public ALB DNS name."
  value       = aws_lb.public.dns_name
}

output "ecs_cluster_name" {
  description = "ECS cluster name."
  value       = aws_ecs_cluster.this.name
}

output "ecr_repository_urls" {
  description = "ECR repository URLs keyed by service name."
  value       = { for k, v in aws_ecr_repository.services : k => v.repository_url }
}

output "service_names" {
  description = "ECS service names."
  value = {
    identity   = aws_ecs_service.identity.name
    import     = aws_ecs_service.import.name
    processing = aws_ecs_service.processing.name
  }
}

output "migrate_task_definition_arn" {
  description = "One-shot ECS migration task definition ARN."
  value       = aws_ecs_task_definition.migrate.arn
}

output "service_connect_namespace" {
  description = "Private Service Connect DNS namespace for internal traffic."
  value       = aws_service_discovery_private_dns_namespace.internal.name
}

output "waf_enabled" {
  description = "Indicates whether WAF protection is requested for this environment (T3 module hook)."
  value       = var.enable_waf
}
