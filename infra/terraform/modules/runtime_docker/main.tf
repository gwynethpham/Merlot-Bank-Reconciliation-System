locals {
  apps = {
    identity-service = {
      image        = "identity-service"
      port         = var.identity_service_port
      publish_port = true
      env = concat(
        [
          "NODE_ENV=production",
          "IDENTITY_SERVICE_PORT=${var.identity_service_port}",
          "POSTGRES_HOST=postgres",
          "POSTGRES_PORT=5432",
          "POSTGRES_DB=${var.postgres_db}",
        ],
        lookup(var.app_env_overrides, "identity-service", []),
      )
    }
    import-service = {
      image        = "import-service"
      port         = var.import_service_port
      publish_port = true
      env = concat(
        [
          "NODE_ENV=production",
          "IMPORT_SERVICE_PORT=${var.import_service_port}",
          "POSTGRES_HOST=postgres",
          "POSTGRES_PORT=5432",
          "POSTGRES_DB=${var.postgres_db}",
          "RABBITMQ_URL=amqp://${var.rabbitmq_user}:${var.rabbitmq_password}@rabbitmq:5672",
          "S3_ENDPOINT=http://seaweedfs:8333",
          "S3_ACCESS_KEY=${var.s3_access_key}",
          "S3_SECRET_KEY=${var.s3_secret_key}",
          "S3_FORCE_PATH_STYLE=true",
          "JWKS_URI=http://identity-service:${var.identity_service_port}/.well-known/jwks.json",
          "PROCESSING_SERVICE_URL=http://processing-service:${var.processing_service_port}",
        ],
        lookup(var.app_env_overrides, "import-service", []),
      )
    }
    processing-service = {
      image        = "processing-service"
      port         = var.processing_service_port
      publish_port = false # Internal-only service (§3, §10.3)
      env = concat(
        [
          "NODE_ENV=production",
          "PROCESSING_SERVICE_PORT=${var.processing_service_port}",
          "POSTGRES_HOST=postgres",
          "POSTGRES_PORT=5432",
          "POSTGRES_DB=${var.postgres_db}",
          "RABBITMQ_URL=amqp://${var.rabbitmq_user}:${var.rabbitmq_password}@rabbitmq:5672",
          "S3_ENDPOINT=http://seaweedfs:8333",
          "S3_ACCESS_KEY=${var.s3_access_key}",
          "S3_SECRET_KEY=${var.s3_secret_key}",
          "S3_FORCE_PATH_STYLE=true",
        ],
        lookup(var.app_env_overrides, "processing-service", []),
      )
    }
  }

  caddyfile = <<-EOF
    ${var.domain} {
      handle /oauth/* {
        reverse_proxy identity-service:${var.identity_service_port}
      }
      handle /.well-known/* {
        reverse_proxy identity-service:${var.identity_service_port}
      }
      handle /v1/* {
        reverse_proxy import-service:${var.import_service_port}
      }
      respond 404
    }
  EOF
}

resource "docker_network" "this" {
  name = "bankrec-${var.env_name}"
}

# --- PostgreSQL 18 (§10.3) ---------------------------------------------------

resource "docker_image" "postgres" {
  name         = var.postgres_image
  keep_locally = true
}

resource "docker_volume" "pg" {
  name = "bankrec-${var.env_name}-pg"
}

resource "docker_container" "postgres" {
  name    = "bankrec-${var.env_name}-postgres"
  image   = docker_image.postgres.image_id
  restart = "unless-stopped"

  env = [
    "POSTGRES_DB=${var.postgres_db}",
    "POSTGRES_USER=${var.postgres_user}",
    "POSTGRES_PASSWORD=${var.postgres_password}",
  ]

  networks_advanced {
    name    = docker_network.this.name
    aliases = ["postgres"]
  }

  volumes {
    volume_name    = docker_volume.pg.name
    container_path = "/var/lib/postgresql" # PostgreSQL 18 PGDATA mount (§10.3)
  }

  ports {
    internal = 5432
    external = var.postgres_port
    ip       = var.bind_ip
  }

  healthcheck {
    test     = ["CMD-SHELL", "pg_isready -U ${var.postgres_user} -d ${var.postgres_db}"]
    interval = "10s"
    timeout  = "5s"
    retries  = 10
  }
}

# --- RabbitMQ 4.2 Management (§10.3) -----------------------------------------

resource "docker_image" "rabbitmq" {
  name         = var.rabbitmq_image
  keep_locally = true
}

resource "docker_volume" "rabbitmq" {
  name = "bankrec-${var.env_name}-rabbitmq"
}

resource "docker_container" "rabbitmq" {
  name    = "bankrec-${var.env_name}-rabbitmq"
  image   = docker_image.rabbitmq.image_id
  restart = "unless-stopped"

  env = [
    "RABBITMQ_DEFAULT_USER=${var.rabbitmq_user}",
    "RABBITMQ_DEFAULT_PASS=${var.rabbitmq_password}",
  ]

  networks_advanced {
    name    = docker_network.this.name
    aliases = ["rabbitmq"]
  }

  volumes {
    volume_name    = docker_volume.rabbitmq.name
    container_path = "/var/lib/rabbitmq"
  }

  dynamic "volumes" {
    for_each = var.rabbitmq_conf_path != null ? [var.rabbitmq_conf_path] : []
    content {
      host_path      = volumes.value
      container_path = "/etc/rabbitmq/conf.d/20-bankrec.conf"
      read_only      = true
    }
  }

  ports {
    internal = 5672
    external = var.rabbitmq_port
    ip       = var.bind_ip
  }

  ports {
    internal = 15672
    external = var.rabbitmq_mgmt_port
    ip       = var.bind_ip
  }

  healthcheck {
    test     = ["CMD", "rabbitmq-diagnostics", "-q", "ping"]
    interval = "10s"
    timeout  = "5s"
    retries  = 15
  }
}

# --- SeaweedFS S3 (§10.3) ----------------------------------------------------

resource "docker_image" "seaweedfs" {
  name         = var.seaweedfs_image
  keep_locally = true
}

resource "docker_volume" "seaweedfs" {
  name = "bankrec-${var.env_name}-seaweedfs"
}

resource "docker_container" "seaweedfs" {
  name    = "bankrec-${var.env_name}-seaweedfs"
  image   = docker_image.seaweedfs.image_id
  restart = "unless-stopped"
  command = ["server", "-s3", "-dir=/data", "-s3.port=8333"]

  networks_advanced {
    name    = docker_network.this.name
    aliases = ["seaweedfs"]
  }

  volumes {
    volume_name    = docker_volume.seaweedfs.name
    container_path = "/data"
  }

  ports {
    internal = 8333
    external = var.s3_port
    ip       = var.bind_ip
  }

  healthcheck {
    test     = ["CMD-SHELL", "wget -qO- http://127.0.0.1:8333/ >/dev/null 2>&1 || nc -z 127.0.0.1 8333"]
    interval = "10s"
    timeout  = "5s"
    retries  = 15
  }
}

# --- Optional Application Containers (false locally, true on VPS dev) --------

resource "docker_image" "app" {
  for_each     = var.run_apps_in_containers ? local.apps : {}
  name         = "${var.registry}/${each.value.image}:${var.image_tag}"
  keep_locally = true

  lifecycle {
    precondition {
      condition     = length(trimspace(var.registry)) > 0
      error_message = "registry must be set when run_apps_in_containers is true."
    }
  }
}

resource "docker_container" "app" {
  for_each = var.run_apps_in_containers ? local.apps : {}

  name    = "bankrec-${var.env_name}-${each.key}"
  image   = docker_image.app[each.key].image_id
  restart = "unless-stopped"
  env     = each.value.env

  networks_advanced {
    name    = docker_network.this.name
    aliases = [each.key]
  }

  dynamic "ports" {
    for_each = !var.enable_tls && each.value.publish_port ? [each.value.port] : []
    content {
      internal = ports.value
      external = ports.value
      ip       = var.bind_ip
    }
  }

  lifecycle {
    precondition {
      condition     = length(trimspace(var.registry)) > 0
      error_message = "registry must be set when run_apps_in_containers is true."
    }
  }

  depends_on = [
    docker_container.postgres,
    docker_container.rabbitmq,
    docker_container.seaweedfs,
  ]
}

# --- Optional Caddy Reverse Proxy (VPS dev TLS edge, §10.4) ------------------

resource "docker_image" "caddy" {
  count        = var.enable_tls ? 1 : 0
  name         = var.caddy_image
  keep_locally = true
}

resource "docker_volume" "caddy_data" {
  count = var.enable_tls ? 1 : 0
  name  = "bankrec-${var.env_name}-caddy-data"
}

resource "docker_volume" "caddy_config" {
  count = var.enable_tls ? 1 : 0
  name  = "bankrec-${var.env_name}-caddy-config"
}

resource "docker_container" "caddy" {
  count = var.enable_tls ? 1 : 0

  name    = "bankrec-${var.env_name}-caddy"
  image   = docker_image.caddy[0].image_id
  restart = "unless-stopped"

  networks_advanced {
    name = docker_network.this.name
  }

  volumes {
    volume_name    = docker_volume.caddy_data[0].name
    container_path = "/data"
  }

  volumes {
    volume_name    = docker_volume.caddy_config[0].name
    container_path = "/config"
  }

  upload {
    file    = "/etc/caddy/Caddyfile"
    content = local.caddyfile
  }

  ports {
    internal = 80
    external = 80
  }

  ports {
    internal = 443
    external = 443
  }

  lifecycle {
    precondition {
      condition     = length(trimspace(var.domain)) > 0
      error_message = "domain must be non-empty when enable_tls is true."
    }
  }
}
