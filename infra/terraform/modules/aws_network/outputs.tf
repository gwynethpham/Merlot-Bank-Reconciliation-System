output "vpc_id" {
  description = "VPC identifier."
  value       = aws_vpc.this.id
}

output "vpc_cidr" {
  description = "VPC CIDR block."
  value       = aws_vpc.this.cidr_block
}

output "public_subnet_ids" {
  description = "Public subnet IDs hosting ALB and NAT Gateways."
  value       = aws_subnet.public[*].id
}

output "app_subnet_ids" {
  description = "Private application subnet IDs hosting ECS Fargate services."
  value       = aws_subnet.app[*].id
}

output "data_subnet_ids" {
  description = "Private data subnet IDs hosting RDS PostgreSQL and Amazon MQ."
  value       = aws_subnet.data[*].id
}

output "s3_vpc_endpoint_id" {
  description = "S3 Gateway VPC Endpoint ID."
  value       = aws_vpc_endpoint.s3.id
}

output "security_group_ids" {
  description = "Map of security group IDs by tier/service."
  value = {
    alb        = aws_security_group.alb.id
    identity   = aws_security_group.identity.id
    import     = aws_security_group.import.id
    processing = aws_security_group.processing.id
    db         = aws_security_group.db.id
    mq         = aws_security_group.mq.id
  }
}
