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
    key          = "staging/terraform.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      project    = "bankrec"
      env        = "staging"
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
      env        = "staging"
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

  env_name                      = "staging"
  region                        = var.region
  image_tag                     = var.image_tag
  custom_domain                 = var.custom_domain
  custom_domain_certificate_arn = var.custom_domain_certificate_arn

  # Staging parameters per docs/instruction.md §10.5
  nat_gateway_mode = "single"
  # Sized for the AWS Free Plan account (db.t3/t4g.micro, short backup retention, 20 GiB);
  # §10.5 sizing is db.t4g.medium / 50 GiB / 7-day backups once the account is on a paid plan.
  db_instance_class   = "db.t4g.micro"
  db_storage_gb       = 20
  db_max_storage_gb   = 0
  db_multi_az         = false
  db_backup_days      = 1
  deletion_protection = false
  mq_deployment_mode  = "SINGLE_INSTANCE"
  mq_instance_type    = "mq.m7g.medium"
  processing_min      = 1
  processing_max      = 3
  enable_waf          = false
  s3_versioning       = false
}
