# Dev Environment Architecture (Single VPS — T3)

> Matches `docs/instruction.md` §10.4: reuses the `runtime_docker` Terraform module over SSH (`deploy` user with key-only auth) with Caddy terminating TLS (`80`/`443` only public ports) and nightly `pg_dump` backups to object storage.

![Dev Environment Architecture](./env-dev.png)

```mermaid
flowchart TB
    Internet["API Clients & Reviewers\n(HTTPS 443)"]
    GHCR["GitHub Container Registry (GHCR)\nImages tagged by git SHA"]
    CI["GitHub Actions (Merge to main)\nTerraform docker provider over SSH (22)"]
    BackupBucket["Off-host Backup S3 Bucket\n(Nightly pg_dump)"]

    subgraph VPS["Single Ubuntu LTS VPS (Firewall: 22, 80, 443 only)"]
        Caddy["Caddy Reverse Proxy\nPorts 80 / 443 (Let's Encrypt TLS)\n/oauth/* -> identity-service\n/v1/* -> import-service"]

        subgraph DevDockerNet["Docker Network (bankrec-dev) — bind_ip 127.0.0.1"]
            IdSvc["identity-service (:3001)"]
            ImSvc["import-service (:3002)"]
            PrSvc["processing-service (:3003 internal)"]
            PG["PostgreSQL 18 + Volume"]
            RMQ["RabbitMQ 4.2 + Volume"]
            S3["SeaweedFS S3 + Volume"]
        end

        Cron["Cron Job (Nightly pg_dump)"]
    end

    Internet -->|"HTTPS (TLS)"| Caddy
    Caddy -->|"/oauth/*"| IdSvc
    Caddy -->|"/v1/*"| ImSvc
    ImSvc -->|"Internal HTTP + X-Internal-Token"| PrSvc

    IdSvc --> PG
    ImSvc --> PG
    ImSvc --> RMQ
    ImSvc --> S3
    PrSvc --> PG
    PrSvc --> RMQ
    PrSvc --> S3

    CI -->|"Pull images + terraform apply\n+ one-shot docker run migrate"| VPS
    VPS -.->|"Pull signed SHA images"| GHCR
    Cron -->|"Dump schemas"| PG
    Cron -->|"Encrypted upload"| BackupBucket
```
