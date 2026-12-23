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
