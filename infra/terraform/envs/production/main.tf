terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    # Bucket and region supplied via -backend-config at terraform init (P7-19).
    key          = "production/terraform.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      project    = "bankrec"
      env        = "production"
      managed_by = "terraform"
    }
  }
}

# CloudFront-scoped WAFv2 resources (Web ACL, log group, log KMS key) must be created in us-east-1.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = {
      project    = "bankrec"
      env        = "production"
      managed_by = "terraform"
    }
  }
}

module "stack" {
  source = "../../modules/aws_stack"

  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  env_name                      = "production"
  region                        = var.region
  image_tag                     = var.image_tag
  custom_domain                 = var.custom_domain
  custom_domain_certificate_arn = var.custom_domain_certificate_arn

  # Production parameters per docs/instruction.md §10.5
  nat_gateway_mode    = "per_az"
  db_instance_class   = "db.m7g.large"
  db_multi_az         = true
  db_backup_days      = 35
  deletion_protection = true
  mq_deployment_mode  = "CLUSTER_MULTI_AZ"
  mq_instance_type    = "mq.m7g.large"
  processing_min      = 2
  processing_max      = 10
  enable_waf          = true
  s3_versioning       = true
}
