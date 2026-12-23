output "vpc_id" {
  description = "Environment VPC ID."
  value       = module.network.vpc_id
}

output "s3_vpc_endpoint_id" {
  description = "S3 Gateway VPC endpoint ID."
  value       = module.network.s3_vpc_endpoint_id
}

output "alb_dns_name" {
  description = "Public ALB DNS name."
  value       = module.app.alb_dns_name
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
