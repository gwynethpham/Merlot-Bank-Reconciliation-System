output "alb_dns_name" {
  description = "Staging ALB DNS name."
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
