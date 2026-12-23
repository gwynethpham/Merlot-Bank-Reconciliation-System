output "api_base_url" {
  description = "Staging public HTTPS API base URL (CloudFront default domain or custom_domain)."
  value       = module.stack.api_base_url
}

output "cloudfront_domain_name" {
  description = "Staging AWS-generated CloudFront domain (point an optional custom-domain CNAME here)."
  value       = module.stack.cloudfront_domain_name
}

output "cloudfront_distribution_id" {
  description = "Staging CloudFront distribution ID."
  value       = module.stack.cloudfront_distribution_id
}

output "alb_dns_name" {
  description = "Staging internal ALB DNS name (VPC-only CloudFront VPC origin)."
  value       = module.stack.alb_dns_name
}

output "ecs_cluster_name" {
  description = "Staging ECS cluster name."
  value       = module.stack.ecs_cluster_name
}

output "ecr_repository_urls" {
  description = "Staging ECR repository URLs."
  value       = module.stack.ecr_repository_urls
}

output "migrate_task_definition_arn" {
  description = "Staging one-shot migration task definition ARN."
  value       = module.stack.migrate_task_definition_arn
}

output "imports_bucket_name" {
  description = "Staging S3 imports bucket name."
  value       = module.stack.imports_bucket_name
}

output "app_subnet_ids" {
  description = "Staging private app subnet IDs (used by ECS RunTask migrate)."
  value       = module.stack.app_subnet_ids
}

output "migrate_security_group_id" {
  description = "Staging security group ID for one-shot ECS migration tasks."
  value       = module.stack.migrate_security_group_id
}

output "queue_metrics_lambda_name" {
  description = "Staging queue-metrics Lambda function name."
  value       = module.stack.queue_metrics_lambda_name
}

output "sns_alerts_topic_arn" {
  description = "Staging CloudWatch alerts SNS topic ARN."
  value       = module.stack.sns_alerts_topic_arn
}

output "waf_web_acl_arn" {
  description = "Staging WAFv2 Web ACL ARN (null because enable_waf is false)."
  value       = module.stack.waf_web_acl_arn
}
