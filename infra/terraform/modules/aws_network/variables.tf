variable "env_name" {
  description = "Environment name prefix (e.g. staging, production)."
  type        = string
}

variable "region" {
  description = "AWS region for VPC endpoints (e.g. ap-southeast-1)."
  type        = string
}

variable "vpc_cidr" {
  description = "CIDR block for the VPC."
  type        = string
  default     = "10.20.0.0/16"
}

variable "azs" {
  description = "Availability Zones to span across public, app, and data tiers (at least 2)."
  type        = list(string)

  validation {
    condition     = length(var.azs) >= 2 && length(var.azs) <= 3
    error_message = "azs must specify 2 or 3 availability zones."
  }
}

variable "nat_gateway_mode" {
  description = "NAT Gateway topology: 'single' (cost-saving staging) or 'per_az' (HA production)."
  type        = string
  default     = "single"

  validation {
    condition     = contains(["single", "per_az"], var.nat_gateway_mode)
    error_message = "nat_gateway_mode must be either 'single' or 'per_az'."
  }
}

variable "flow_log_retention_days" {
  description = "CloudWatch Logs retention in days for VPC Flow Logs."
  type        = number
  default     = 30
}
