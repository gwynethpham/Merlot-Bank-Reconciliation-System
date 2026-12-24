# Dev Environment Deployment Guide (Single VPS — §10.4)

This guide documents the **T3 Dev (VPS)** environment defined in [`infra/terraform/envs/dev`](../infra/terraform/envs/dev/main.tf) and illustrated in [`docs/diagrams/env-dev.md`](./diagrams/env-dev.md).

The dev environment reuses `infra/terraform/modules/runtime_docker` verbatim over SSH so local (`envs/local`) and dev (`envs/dev`) stay in parity while isolating all backing stores behind `127.0.0.1` and terminating public TLS in Caddy.

---

## 1. Manual VPS Prerequisites (Done Once by Hand)

Terraform is provider-agnostic and does not provision the VPS itself (§10.4). Prepare a single Ubuntu LTS host before the first `terraform apply`:

1. **OS & Docker Engine**: Install Ubuntu 24.04 LTS and official Docker Engine (`docker-ce`, `docker-ce-cli`, `containerd.io`).
2. **Deploy user**:
   ```bash
   sudo adduser --disabled-password --gecos "" deploy
   sudo usermod -aG docker deploy
   sudo mkdir -p /home/deploy/.ssh && sudo chmod 700 /home/deploy/.ssh
   # Append the CI/operator Ed25519 public key to /home/deploy/.ssh/authorized_keys (chmod 600)
   ```
3. **SSH hardening**: In `/etc/ssh/sshd_config`, enforce `PasswordAuthentication no` and `PermitRootLogin no`, then reload `sshd`.
4. **Firewall (UFW)**: Allow only SSH (`22`, or your custom sshd port such as `2222`: set Terraform `vps_ssh_port` / repository variable `DEV_VPS_SSH_PORT` to match), HTTP (`80`, ACME challenge + HTTPS redirect), and HTTPS (`443`):
   ```bash
   sudo ufw default deny incoming
   sudo ufw default allow outgoing
   sudo ufw allow 22/tcp
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw enable
   ```
5. **DNS**: Point an `A` record for `var.domain` (e.g. `dev.bankrec.example.com`) to the VPS public IP so Caddy can obtain Let's Encrypt certificates automatically.
6. **Registry login (if GHCR packages are private)**: Authenticate the `deploy` user to `ghcr.io` with a read-only `read:packages` token.
7. **Shared VPS (host nginx already on 80/443)**: Keep the default `behind_host_proxy = true`. Do **not** run the UFW reset above or disable root login without checking the other workloads on the host. Confirm the loopback edge port is free (`sudo ss -ltnp | grep ':8480\b'` must print nothing; otherwise set the `DEV_EDGE_HOST_PORT` repository variable), then install [`infra/nginx/bankrec-dev.conf.example`](../infra/nginx/bankrec-dev.conf.example) as an nginx vhost for `var.domain` and issue the certificate with `certbot --nginx`.

---

## 2. Network & Caddy TLS Routing

- `bind_ip = "127.0.0.1"` keeps PostgreSQL (`5432`), RabbitMQ (`5672` / `15672`), and SeaweedFS (`8333`) bound strictly to loopback.
- SeaweedFS is pinned to `chrislusf/seaweedfs:4.59` and starts fail-closed with `/etc/seaweedfs/s3.json` identities (`import-service` read/write/delete/list and optional dedicated `processing-service` read/list). Never commit credentials; inject via `TF_VAR_s3_*`.
- **Internal TLS (P7-14)**: Set `enable_internal_tls = true` and `internal_tls_cert_dir = "/etc/bankrec/tls"` (host directory provisioned out-of-band with private CA `ca.crt` and service leaf certs/keys `postgres.{crt,key}`, `rabbitmq.{crt,key}`, `seaweedfs.{crt,key}`, `identity-service.{crt,key}`, `import-service.{crt,key}`, `processing-service.{crt,key}`, `chmod 600`) to enable verified TLS on every internal VPS hop (`POSTGRES_SSL=true`, `amqps://:5671`, `https://seaweedfs:8333`, `https://identity-service:3001`, `https://import-service:3002`, `https://processing-service:3003`, `NODE_EXTRA_CA_CERTS=/etc/bankrec/tls/ca.crt`, and Caddy upstream CA trust). Rotate certs by updating the host directory and restarting containers.
- **Edge modes** (`envs/dev` variable `behind_host_proxy`, workflow variable `DEV_BEHIND_HOST_PROXY`):
  - `true` (default, shared VPS): Caddy publishes plain HTTP on `127.0.0.1:${edge_host_port}` (default `8480`, workflow variable `DEV_EDGE_HOST_PORT`) and the host nginx terminates TLS, forwarding every request to it. No container binds `80`/`443`.
  - `false` (dedicated VPS): Caddy publishes `80`/`443` itself and obtains Let's Encrypt certificates automatically.
- In both modes `enable_tls = true` starts `caddy:2-alpine` as the **only** container reachable from outside the host, with this routing:
  - `/oauth/*` → `identity-service:3001`
  - `/.well-known/*` → `identity-service:3001`
  - `/v1/*` → `import-service:3002`
  - All other routes (including `/metrics` and `/internal/*`) → `404`
- `processing-service:3003` never publishes a host port and is reachable only on the private `bankrec-dev` Docker bridge network.

---

## 3. Deploy & Migration Order (§10.7)

Deployments run via `.github/workflows/deploy-dev.yml` on every push to `main` or `develop` (or manually with `terraform -chdir=infra/terraform/envs/dev init -backend-config="bucket=<tfstate-bucket>" -backend-config="region=ap-southeast-1"` followed by `apply`):

1. Build and push `identity-service`, `import-service`, `processing-service`, and `migrate` to GHCR tagged with `${GITHUB_SHA}`.
2. Bring up the network and backing stores (`postgres`, `rabbitmq`, `seaweedfs`) via targeted `terraform apply` for `infra/terraform/envs/dev`.
3. Execute the one-shot migration container on the VPS over SSH (`docker run --rm --network bankrec-dev --env-file /dev/stdin ghcr.io/<owner>/migrate:<sha>`) using backward-compatible expand-then-contract SQL migrations **before** rolling out the new application containers.
4. Run full `terraform apply` for `infra/terraform/envs/dev` to roll out the application containers and Caddy TLS edge.
5. Roll back at any time by re-applying with the previous known-good `image_tag`.

---

## 4. Nightly `pg_dump` Off-Host Backup Cron

Configure a nightly cron job on the VPS under `/etc/cron.d/bankrec-pg-backup` (02:00 UTC) that streams a compressed dump out of `bankrec-dev-postgres` and uploads it with server-side encryption to an off-host S3 backup bucket:

```bash
# /usr/local/bin/bankrec-pg-backup.sh (chmod 700, owned by root/deploy)
#!/usr/bin/env bash
set -euo pipefail

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_BUCKET="${BACKUP_BUCKET:?BACKUP_BUCKET is required}"
TMP_FILE="$(mktemp /tmp/bankrec-dev-${STAMP}-XXXXXX.sql.gz)"
trap 'rm -f "${TMP_FILE}"' EXIT

docker exec bankrec-dev-postgres pg_dump -U postgres -d bankrec --format=plain --no-owner \
  | gzip -9 > "${TMP_FILE}"

aws s3 cp "${TMP_FILE}" "s3://${BACKUP_BUCKET}/dev/postgres/bankrec-${STAMP}.sql.gz" \
  --sse aws:kms
```

Cron entry:

```cron
0 2 * * * deploy BACKUP_BUCKET=bankrec-backups-<account-id> /usr/local/bin/bankrec-pg-backup.sh >> /var/log/bankrec-pg-backup.log 2>&1
```

Verify restore quarterly into a disposable PostgreSQL 18 container (`gunzip -c ... | psql`) to confirm backup integrity.
