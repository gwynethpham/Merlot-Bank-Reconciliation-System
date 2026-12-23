output "vpc_id" {
  description = "Environment VPC ID."
  value       = module.network.vpc_id
}

output "s3_vpc_endpoint_id" {
  description = "S3 Gateway VPC endpoint ID."
  value       = module.network.s3_vpc_endpoint_id
}

output "alb_dns_name" {
  description = "Internal ALB DNS name (VPC-only; CloudFront VPC origin target)."
  value       = module.app.alb_dns_name
}

output "cloudfront_distribution_id" {
  description = "CloudFront distribution ID fronting the internal ALB."
  value       = module.app.cloudfront_distribution_id
}

output "cloudfront_domain_name" {
  description = "AWS-generated CloudFront domain name (dxxxx.cloudfront.net)."
  value       = module.app.cloudfront_domain_name
}

output "api_base_url" {
  description = "Public HTTPS base URL for API clients."
  value       = module.app.api_base_url
}

output "ecs_cluster_name" {
  description = "ECS Fargate cluster name."
  value       = module.app.ecs_cluster_name
}

output "ecr_repository_urls" {
  description = "ECR repository URLs by service."
  value       = module.app.ecr_repository_urls
}

output "migrate_task_definition_arn" {
  description = "One-shot ECS migration task definition ARN."
  value       = module.app.migrate_task_definition_arn
}

output "imports_bucket_name" {
  description = "S3 imports bucket name."
  value       = module.data.imports_bucket_name
}

output "app_subnet_ids" {
  description = "Private application subnet IDs (for ECS RunTask migration execution)."
  value       = module.network.app_subnet_ids
}

output "migrate_security_group_id" {
  description = "Security group ID for one-shot ECS migration tasks (egress to RDS 5432 + AWS HTTPS 443)."
  value       = module.network.security_group_ids.identity
}

output "queue_metrics_lambda_name" {
  description = "Queue-metrics Lambda function name."
  value       = module.queue_metrics.lambda_function_name
}

output "sns_alerts_topic_arn" {
  description = "KMS-encrypted SNS topic ARN for CloudWatch operational alarms."
  value       = module.queue_metrics.sns_alerts_topic_arn
}

output "waf_web_acl_arn" {
  description = "AWS WAFv2 Web ACL ARN (null when enable_waf is false)."
  value       = module.app.waf_web_acl_arn
}
