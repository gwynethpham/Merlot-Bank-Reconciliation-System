output "alb_dns_name" {
  description = "Internal ALB DNS name (resolvable only inside the VPC; CloudFront VPC origin target)."
  value       = aws_lb.origin.dns_name
}

output "alb_arn" {
  description = "Internal ALB ARN."
  value       = aws_lb.origin.arn
}

output "alb_arn_suffix" {
  description = "Internal ALB ARN suffix for CloudWatch ALB alarm dimensions."
  value       = aws_lb.origin.arn_suffix
}

output "cloudfront_distribution_id" {
  description = "CloudFront distribution ID fronting the internal ALB."
  value       = aws_cloudfront_distribution.api.id
}

output "cloudfront_domain_name" {
  description = "AWS-generated CloudFront domain (dxxxx.cloudfront.net) with a valid AWS-managed TLS certificate."
  value       = aws_cloudfront_distribution.api.domain_name
}

output "api_base_url" {
  description = "Public HTTPS base URL for /oauth/*, /.well-known/* and /v1/* (custom domain when configured)."
  value       = "https://${local.custom_domain_enabled ? var.custom_domain : aws_cloudfront_distribution.api.domain_name}"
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
  description = "ARN of the CloudFront-scoped AWS WAFv2 Web ACL (us-east-1) attached to the distribution (null when enable_waf is false)."
  value       = var.enable_waf ? aws_wafv2_web_acl.public[0].arn : null
}
