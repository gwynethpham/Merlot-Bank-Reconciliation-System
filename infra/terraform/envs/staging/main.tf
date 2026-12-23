terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    bucket       = "bankrec-tfstate-<account-id>"
    key          = "staging/terraform.tfstate"
    region       = "ap-southeast-1"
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

module "stack" {
  source = "../../modules/aws_stack"

  env_name            = "staging"
  region              = var.region
  image_tag           = var.image_tag
  acm_certificate_arn = var.acm_certificate_arn

  # Staging parameters per docs/instruction.md §10.5
  nat_gateway_mode    = "single"
  db_instance_class   = "db.t4g.medium"
  db_multi_az         = false
  db_backup_days      = 7
  deletion_protection = false
  mq_deployment_mode  = "SINGLE_INSTANCE"
  mq_instance_type    = "mq.m7g.medium"
  processing_min      = 1
  processing_max      = 3
  enable_waf          = false
  s3_versioning       = false
}
