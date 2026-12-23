variable "region" {
  description = "AWS region hosting the Terraform state bucket (default ap-southeast-1 per §10.5)."
  type        = string
  default     = "ap-southeast-1"
}

variable "github_repository" {
  description = "GitHub repository allowed to assume OIDC roles, in '<owner>/<repo>' format."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.github_repository))
    error_message = "github_repository must be formatted as '<owner>/<repo>'."
  }
}

variable "state_bucket_prefix" {
  description = "Prefix for the global Terraform state S3 bucket (account ID is appended)."
  type        = string
  default     = "bankrec-tfstate"
}

variable "noncurrent_version_expiration_days" {
  description = "Number of days to retain superseded Terraform state object versions."
  type        = number
  default     = 90
}

variable "github_oidc_thumbprints" {
  description = "TLS root CA thumbprints for GitHub Actions OIDC provider."
  type        = list(string)
  default = [
    "6938fd4d98bab03faadb97b34396831e3780aea1",
    "1c58a3a8518e8759bf075b76b750d4f2df264fcd",
  ]
}

variable "provision_permissions_boundary_arn" {
  description = "Optional IAM permissions boundary ARN attached to per-environment Terraform provisioning roles (P7-19)."
  type        = string
  default     = null
  nullable    = true
}
