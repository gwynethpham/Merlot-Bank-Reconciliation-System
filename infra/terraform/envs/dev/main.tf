terraform {
  required_version = ">= 1.10"

  required_providers {
    docker = {
      source  = "kreuzwerker/docker"
      version = "~> 3.0"
    }
  }

  backend "s3" {
    # Bucket and region supplied via -backend-config at terraform init (P7-19).
    key          = "dev/terraform.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}

provider "docker" {
  host     = "ssh://${var.vps_user}@${var.vps_host}:${var.vps_ssh_port}"
  ssh_opts = ["-o", "StrictHostKeyChecking=accept-new", "-i", var.ssh_key_path]

  # GHCR packages are private: the VPS daemon pulls app images with these
  # credentials (sent per pull, never written to state or the VPS disk).
  dynamic "registry_auth" {
    for_each = var.registry_password == null ? [] : [1]
    content {
      address  = split("/", var.registry)[0]
      username = var.registry_username
      password = var.registry_password
    }
  }
}

module "runtime" {
  source = "../../modules/runtime_docker"

  env_name               = "dev"
  run_apps_in_containers = true
  registry               = var.registry
  image_tag              = var.image_tag
  bind_ip                = "127.0.0.1" # Only Caddy publishes ports 80/443 publicly (§10.4)
  enable_tls             = true
  domain                 = var.domain
  tls_behind_host_proxy  = var.behind_host_proxy
  edge_host_port         = var.edge_host_port

  postgres_password        = var.postgres_password
  rabbitmq_password        = var.rabbitmq_password
  s3_access_key            = var.s3_access_key
  s3_secret_key            = var.s3_secret_key
  s3_processing_access_key = var.s3_processing_access_key
  s3_processing_secret_key = var.s3_processing_secret_key
  enable_internal_tls      = var.enable_internal_tls
  internal_tls_cert_dir    = var.internal_tls_cert_dir

  app_env_overrides = {
    identity-service = [
      "IDENTITY_DB_USER=identity_svc",
      "IDENTITY_DB_PASSWORD=${var.identity_db_password}",
      "JWT_PRIVATE_KEY_PEM=${var.jwt_private_key_pem}",
      "JWT_ISSUER=bankrec-identity",
      "JWT_AUDIENCE=bankrec-api",
    ]
    import-service = [
      "IMPORT_DB_USER=import_svc",
      "IMPORT_DB_PASSWORD=${var.import_db_password}",
      "INTERNAL_API_TOKEN=${var.internal_api_token}",
      "JWT_ISSUER=bankrec-identity",
      "JWT_AUDIENCE=bankrec-api",
    ]
    processing-service = [
      "LEDGER_DB_USER=ledger_svc",
      "LEDGER_DB_PASSWORD=${var.ledger_db_password}",
      "INTERNAL_API_TOKEN=${var.internal_api_token}",
      "BATCH_SIZE=10000",
      "PREFETCH=1",
    ]
  }
}
