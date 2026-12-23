terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"

      # us_east_1 hosts CLOUDFRONT-scoped WAFv2 resources and their log group/KMS key.
      configuration_aliases = [aws.us_east_1]
    }
  }
}
