output "alb_dns_name" {
  description = "Public ALB DNS name."
  value       = aws_lb.public.dns_name
}

output "alb_arn" {
  description = "Public ALB ARN."
  value       = aws_lb.public.arn
}

output "alb_arn_suffix" {
  description = "Public ALB ARN suffix for CloudWatch ALB alarm dimensions."
  value       = aws_lb.public.arn_suffix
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

output "processing_autoscaling_target" {
  description = "Processing ECS AppAutoScaling target metadata for QueueReady scaling policy."
  value = {
    resource_id        = aws_appautoscaling_target.processing.resource_id
    scalable_dimension = aws_appautoscaling_target.processing.scalable_dimension
    service_namespace  = aws_appautoscaling_target.processing.service_namespace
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
  description = "Indicates whether AWS WAFv2 protection is enabled for this environment."
  value       = var.enable_waf
}

output "waf_web_acl_arn" {
  description = "ARN of the AWS WAFv2 Web ACL attached to the public ALB (null when enable_waf is false)."
  value       = var.enable_waf ? aws_wafv2_web_acl.public[0].arn : null
}
