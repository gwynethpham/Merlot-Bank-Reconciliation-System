# Local Environment Architecture (T1 Compose & T2 Developer Path)

> Matches `docs/instruction.md` §10.3: Path A runs the complete stack with a single `docker compose up --build -d --wait` command (only Docker required); Path B runs backing containers via Compose or Terraform (`runtime_docker`) and runs the three NestJS services natively on the host with hot reload (`pnpm start:dev`).

![Local Environment Architecture](./env-local.png)

```mermaid
flowchart TB
    Dev["Developer / Reviewer Workstation\n(curl, scripts/demo.sh, Browser)"]

    subgraph PathA["Path A (T1 Primary): One-Command Docker Compose"]
        subgraph DockerNet["Docker Bridge Network (bankrec-local)"]
            Migrate["migrate (one-shot)\nscripts/migrate.ts\nCreates schemas + least-privilege roles"]
            IdApp["identity-service\nNode 24 Alpine (USER node)\n127.0.0.1:3001 -> :3001"]
            ImApp["import-service\nNode 24 Alpine (USER node)\n127.0.0.1:3002 -> :3002"]
            PrApp["processing-service\nNode 24 Alpine (USER node)\nINTERNAL ONLY (:3003, no host port)"]

            PG["postgres:18\n127.0.0.1:5432 -> :5432\nVolume: bankrec_local_pg"]
            RMQ["rabbitmq:4.2-management\n127.0.0.1:5672 (AMQP)\n127.0.0.1:15672 (UI)\nVolume: bankrec_local_rabbitmq"]
            S3["chrislusf/seaweedfs\n127.0.0.1:8333 (S3 API)\nVolume: bankrec_local_seaweedfs"]
        end
    end

    subgraph PathB["Path B (T2 Developer): Host Apps + Containerized Infra"]
        HostApps["Host OS (pnpm start:dev)\nidentity :3001 | import :3002 | processing :3003"]
        TfLocal["Terraform envs/local\n(modules/runtime_docker, run_apps_in_containers=false)"]
    end

    Dev -->|"HTTP :3001 /oauth/token"| IdApp
    Dev -->|"HTTP :3002 /v1/imports"| ImApp
    Dev -.->|"RabbitMQ UI :15672"| RMQ

    Migrate -->|"Runs before apps start"| PG
    IdApp --> PG
    ImApp --> PG
    ImApp --> RMQ
    ImApp --> S3
    ImApp -->|"Internal HTTP :3003\nX-Internal-Token"| PrApp
    PrApp --> PG
    PrApp --> RMQ
    PrApp --> S3

    TfLocal -.->|"Provisions PG / RMQ / S3 only"| DockerNet
    HostApps -.->|"Connects via 127.0.0.1 ports"| PG
    HostApps -.->|"Connects via 127.0.0.1 ports"| RMQ
    HostApps -.->|"Connects via 127.0.0.1 ports"| S3
```
