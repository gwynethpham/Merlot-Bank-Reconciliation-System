variable "region" {
  description = "AWS region for staging (default ap-southeast-1; confirm banking data residency)."
  type        = string
  default     = "ap-southeast-1"
}

variable "image_tag" {
  description = "Immutable container image tag to deploy (e.g. git SHA)."
  type        = string
}

variable "acm_certificate_arn" {
  description = "ACM TLS certificate ARN for the staging ALB."
  type        = string
}
