output "state_bucket_name" {
  description = "Name of the versioned, KMS-encrypted Terraform remote state S3 bucket."
  value       = aws_s3_bucket.tfstate.bucket
}

output "state_kms_key_arn" {
  description = "ARN of the KMS CMK encrypting Terraform state."
  value       = aws_kms_key.tfstate.arn
}

output "github_oidc_provider_arn" {
  description = "ARN of the GitHub Actions OIDC identity provider."
  value       = aws_iam_openid_connect_provider.github.arn
}

output "github_plan_role_arn" {
  description = "IAM role ARN assumed on pull requests for terraform plan."
  value       = aws_iam_role.github_plan.arn
}

output "github_deploy_role_arns" {
  description = "Map of per-environment GitHub Actions OIDC deploy role ARNs."
  value       = { for k, v in aws_iam_role.github_deploy : k => v.arn }
}
