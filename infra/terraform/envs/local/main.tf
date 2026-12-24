terraform {
  required_version = ">= 1.10"

  required_providers {
    docker = {
      source  = "kreuzwerker/docker"
      version = "~> 3.0"
    }
  }

  backend "local" {
    path = "terraform.tfstate"
  }
}

provider "docker" {}

module "runtime" {
  source = "../../modules/runtime_docker"

  env_name               = "local"
  run_apps_in_containers = false
  bind_ip                = "127.0.0.1"

  postgres_password  = var.postgres_password
  rabbitmq_password  = var.rabbitmq_password
  rabbitmq_conf_path = abspath("${path.module}/../../../../docker/rabbitmq/rabbitmq.conf")
  s3_access_key      = var.s3_access_key
  s3_secret_key      = var.s3_secret_key
}
