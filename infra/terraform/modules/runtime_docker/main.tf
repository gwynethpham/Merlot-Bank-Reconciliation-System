locals {
  has_processing_s3_access = length(trimspace(var.s3_processing_access_key)) > 0
  has_processing_s3_secret = length(trimspace(var.s3_processing_secret_key)) > 0
  has_separate_processing_s3 = (
    local.has_processing_s3_access &&
    local.has_processing_s3_secret &&
    var.s3_processing_access_key != var.s3_access_key
  )
  processing_s3_access_key = local.has_separate_processing_s3 ? var.s3_processing_access_key : var.s3_access_key
  processing_s3_secret_key = local.has_separate_processing_s3 ? var.s3_processing_secret_key : var.s3_secret_key

  seaweedfs_s3_config = sensitive(jsonencode({
    identities = concat(
      [
        {
          name = "import-service"
          credentials = [
            {
              accessKey = var.s3_access_key
              secretKey = var.s3_secret_key
            }
          ]
          actions = ["Admin", "Read", "List", "Tagging", "Write"]
        }
      ],
      local.has_separate_processing_s3 ? [
        {
          name = "processing-service"
          credentials = [
            {
              accessKey = local.processing_s3_access_key
              secretKey = local.processing_s3_secret_key
            }
          ]
          actions = ["Read", "List"]
        }
      ] : [],
    )
  }))

  internal_http_scheme = var.enable_internal_tls ? "https" : "http"
  internal_amqp_scheme = var.enable_internal_tls ? "amqps" : "amqp"
  internal_amqp_port   = var.enable_internal_tls ? 5671 : 5672
  internal_tls_env = var.enable_internal_tls ? [
    "POSTGRES_SSL=true",
    "POSTGRES_SSL_CA_PATH=/etc/bankrec/tls/ca.crt",
    "NODE_EXTRA_CA_CERTS=/etc/bankrec/tls/ca.crt",
  ] : ["POSTGRES_SSL=false"]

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
        var.enable_internal_tls ? [
          "TLS_CERT_PATH=/etc/bankrec/tls/identity-service.crt",
          "TLS_KEY_PATH=/etc/bankrec/tls/identity-service.key",
        ] : [],
        local.internal_tls_env,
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
          "RABBITMQ_URL=${local.internal_amqp_scheme}://${var.rabbitmq_user}:${var.rabbitmq_password}@rabbitmq:${local.internal_amqp_port}",
          "S3_ENDPOINT=${local.internal_http_scheme}://seaweedfs:8333",
          "S3_ACCESS_KEY=${var.s3_access_key}",
          "S3_SECRET_KEY=${var.s3_secret_key}",
          "S3_FORCE_PATH_STYLE=true",
          "JWKS_URI=${local.internal_http_scheme}://identity-service:${var.identity_service_port}/.well-known/jwks.json",
          "PROCESSING_SERVICE_URL=${local.internal_http_scheme}://processing-service:${var.processing_service_port}",
        ],
        var.enable_internal_tls ? [
          "TLS_CERT_PATH=/etc/bankrec/tls/import-service.crt",
          "TLS_KEY_PATH=/etc/bankrec/tls/import-service.key",
        ] : [],
        local.internal_tls_env,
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
          "RABBITMQ_URL=${local.internal_amqp_scheme}://${var.rabbitmq_user}:${var.rabbitmq_password}@rabbitmq:${local.internal_amqp_port}",
          "S3_ENDPOINT=${local.internal_http_scheme}://seaweedfs:8333",
          "S3_ACCESS_KEY=${local.processing_s3_access_key}",
          "S3_SECRET_KEY=${local.processing_s3_secret_key}",
          "S3_FORCE_PATH_STYLE=true",
        ],
        var.enable_internal_tls ? [
          "TLS_CERT_PATH=/etc/bankrec/tls/processing-service.crt",
          "TLS_KEY_PATH=/etc/bankrec/tls/processing-service.key",
        ] : [],
        local.internal_tls_env,
        lookup(var.app_env_overrides, "processing-service", []),
      )
    }
  }

  rabbitmq_tls_conf = <<-EOF
    listeners.ssl.default = 5671
    ssl_options.cacertfile = /etc/bankrec/tls/ca.crt
    ssl_options.certfile = /etc/bankrec/tls/rabbitmq.crt
    ssl_options.keyfile = /etc/bankrec/tls/rabbitmq.key
    ssl_options.verify = verify_peer
    ssl_options.fail_if_no_peer_cert = false
  EOF

  # Behind a host reverse proxy (shared VPS whose nginx already owns 80/443), Caddy serves plain
  # HTTP on a loopback port and the host proxy terminates public TLS (§10.4).
  caddy_site_address = var.tls_behind_host_proxy ? "http://${var.domain}" : var.domain
  caddy_global_options = var.tls_behind_host_proxy ? join("\n", [
    "{",
    "  servers {",
    "    trusted_proxies static private_ranges",
    "  }",
    "}",
    "",
  ]) : ""

  caddyfile_tls = <<-EOF
    ${local.caddy_site_address} {
      handle /oauth/* {
        reverse_proxy https://identity-service:${var.identity_service_port} {
          transport http {
            tls_trusted_ca_certs /etc/bankrec/tls/ca.crt
          }
        }
      }
      handle /.well-known/* {
        reverse_proxy https://identity-service:${var.identity_service_port} {
          transport http {
            tls_trusted_ca_certs /etc/bankrec/tls/ca.crt
          }
        }
      }
      handle /v1/* {
        reverse_proxy https://import-service:${var.import_service_port} {
          transport http {
            tls_trusted_ca_certs /etc/bankrec/tls/ca.crt
          }
        }
      }
      respond 404
    }
  EOF

  caddyfile_plain = <<-EOF
    ${local.caddy_site_address} {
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

  caddyfile = "${local.caddy_global_options}${var.enable_internal_tls ? local.caddyfile_tls : local.caddyfile_plain}"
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
  command = var.enable_internal_tls ? [
    "-c", "ssl=on",
    "-c", "ssl_cert_file=/etc/bankrec/tls/postgres.crt",
    "-c", "ssl_key_file=/etc/bankrec/tls/postgres.key",
    "-c", "ssl_ca_file=/etc/bankrec/tls/ca.crt",
  ] : []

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

  dynamic "volumes" {
    for_each = var.enable_internal_tls && var.internal_tls_cert_dir != null ? [var.internal_tls_cert_dir] : []
    content {
      host_path      = volumes.value
      container_path = "/etc/bankrec/tls"
      read_only      = true
    }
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

  dynamic "volumes" {
    for_each = var.enable_internal_tls && var.internal_tls_cert_dir != null ? [var.internal_tls_cert_dir] : []
    content {
      host_path      = volumes.value
      container_path = "/etc/bankrec/tls"
      read_only      = true
    }
  }

  dynamic "upload" {
    for_each = var.enable_internal_tls ? [1] : []
    content {
      file    = "/etc/rabbitmq/conf.d/30-bankrec-tls.conf"
      content = local.rabbitmq_tls_conf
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
  command = concat(
    ["server", "-s3", "-dir=/data", "-s3.port=8333", "-s3.config=/etc/seaweedfs/s3.json"],
    var.enable_internal_tls ? [
      "-s3.cert.file=/etc/bankrec/tls/seaweedfs.crt",
      "-s3.key.file=/etc/bankrec/tls/seaweedfs.key",
      "-s3.cacert.file=/etc/bankrec/tls/ca.crt",
    ] : [],
  )

  networks_advanced {
    name    = docker_network.this.name
    aliases = ["seaweedfs"]
  }

  upload {
    file    = "/etc/seaweedfs/s3.json"
    content = local.seaweedfs_s3_config
  }

  volumes {
    volume_name    = docker_volume.seaweedfs.name
    container_path = "/data"
  }

  dynamic "volumes" {
    for_each = var.enable_internal_tls && var.internal_tls_cert_dir != null ? [var.internal_tls_cert_dir] : []
    content {
      host_path      = volumes.value
      container_path = "/etc/bankrec/tls"
      read_only      = true
    }
  }

  ports {
    internal = 8333
    external = var.s3_port
    ip       = var.bind_ip
  }

  lifecycle {
    precondition {
      condition     = !var.enable_internal_tls || (var.internal_tls_cert_dir == null ? false : length(trimspace(var.internal_tls_cert_dir)) > 0)
      error_message = "internal_tls_cert_dir must be set when enable_internal_tls is true."
    }

    precondition {
      condition     = local.has_processing_s3_access == local.has_processing_s3_secret
      error_message = "s3_processing_access_key and s3_processing_secret_key must both be set or both omitted (R-10)."
    }
  }

  healthcheck {
    test     = ["CMD-SHELL", "nc -z 127.0.0.1 8333"]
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

  dynamic "volumes" {
    for_each = var.enable_internal_tls && var.internal_tls_cert_dir != null ? [var.internal_tls_cert_dir] : []
    content {
      host_path      = volumes.value
      container_path = "/etc/bankrec/tls"
      read_only      = true
    }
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

  dynamic "volumes" {
    for_each = var.enable_internal_tls && var.internal_tls_cert_dir != null ? [var.internal_tls_cert_dir] : []
    content {
      host_path      = volumes.value
      container_path = "/etc/bankrec/tls"
      read_only      = true
    }
  }

  # Public edge: Caddy owns 80/443 and obtains Let's Encrypt certificates itself.
  dynamic "ports" {
    for_each = var.tls_behind_host_proxy ? [] : [80, 443]
    content {
      internal = ports.value
      external = ports.value
    }
  }

  # Behind host proxy: plain HTTP on loopback only; the host nginx terminates TLS.
  dynamic "ports" {
    for_each = var.tls_behind_host_proxy ? [var.edge_host_port] : []
    content {
      internal = 80
      external = ports.value
      ip       = var.bind_ip
    }
  }

  lifecycle {
    precondition {
      condition     = length(trimspace(var.domain)) > 0
      error_message = "domain must be non-empty when enable_tls is true."
    }
  }
}
