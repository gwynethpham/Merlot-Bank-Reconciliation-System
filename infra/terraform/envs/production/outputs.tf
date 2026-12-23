output "alb_dns_name" {
  description = "Production ALB DNS name."
  value       = module.stack.alb_dns_name
}

output "ecs_cluster_name" {
  description = "Production ECS cluster name."
  value       = module.stack.ecs_cluster_name
}

output "ecr_repository_urls" {
  description = "Production ECR repository URLs."
  value       = module.stack.ecr_repository_urls
}

output "migrate_task_definition_arn" {
  description = "Production one-shot migration task definition ARN."
  value       = module.stack.migrate_task_definition_arn
}

output "imports_bucket_name" {
  description = "Production S3 imports bucket name."
  value       = module.stack.imports_bucket_name
}
