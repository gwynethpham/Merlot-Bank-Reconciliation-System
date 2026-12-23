variable "region" {
  description = "AWS region for production (default ap-southeast-1; confirm banking data residency)."
  type        = string
  default     = "ap-southeast-1"
}

variable "image_tag" {
  description = "Immutable container image tag to deploy (e.g. release tag v* or git SHA)."
  type        = string
}

variable "custom_domain" {
  description = "Optional custom API hostname for the production CloudFront distribution. Leave empty to use the AWS-generated *.cloudfront.net domain (no Route 53 / external DNS needed)."
  type        = string
  default     = ""
  nullable    = false
}

variable "custom_domain_certificate_arn" {
  description = "ACM certificate ARN in us-east-1 for custom_domain (DNS-validated via a CNAME at any DNS provider). Only used when custom_domain is set."
  type        = string
  default     = ""
  nullable    = false
}
