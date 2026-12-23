# Component Architecture

> Matches `docs/instruction.md` §3–§6: three NestJS microservices, strict per-schema PostgreSQL isolation (`identity_svc`, `import_svc`, `ledger_svc`), asynchronous RabbitMQ 4.2 quorum-queue messaging with transactional outbox/inbox, and synchronous internal HTTP streaming for error reports.

![Component Architecture](./component-architecture.png)

```mermaid
flowchart TB
    Client["API Client (Back Office)"]

    subgraph IdentitySvc["Identity Service (:3001)"]
        TokenAPI["POST /oauth/token\nGET /.well-known/jwks.json"]
        IdRepo["OAuth Client Repo\n(bcryptjs + RS256)"]
    end

    subgraph ImportSvc["Import Service (:3002)"]
        PublicAPI["Public REST API (/v1/imports)\nJwtAuthGuard (RS256/JWKS)\nPer-Client Rate Limiter"]
        UploadStream["busboy Streaming Upload\nMagic-Byte Sniffer + SHA-256"]
        ImportOutbox["Outbox Relay\n(SKIP LOCKED)"]
        EventConsumer["Events Consumer\n(import.inbox + seq guard)"]
        Reaper["Import Reaper\n(UPLOAD_ABORTED + 24h key TTL)"]
        ErrProxy["Error Report Proxy\n(Paged JSON + Formula-Guarded CSV)"]
    end

    subgraph ProcessingSvc["Processing Service (internal :3003)"]
        CmdConsumer["Command Consumer (prefetch=1)\nLease + Graceful SIGTERM"]
        DlqConsumer["DLQ Consumer\n(DELIVERY_LIMIT_EXCEEDED)"]
        Parsers["Strategy Parsers\n(csv-parse / exceljs stream)\n+ Zip-Bomb Guard"]
        Validator["Domain Row Validator (§6.1)\nPure TS, Collects All Errors"]
        BatchWriter["Fenced Batch Writer (10k rows)\nUPDATE fence + pg-copy-streams"]
        LedgerOutbox["Outbox Relay\n(SKIP LOCKED)"]
        InternalAPI["Internal HTTP API\nGET /internal/jobs/:id/errors\n(X-Internal-Token + pg-cursor)"]
    end

    subgraph Storage["Data & Messaging Infrastructure"]
        S3["Object Storage\n(SeaweedFS / Amazon S3)\nimports/{jobId}/source"]
        RMQ["RabbitMQ 4.2 (Quorum Queues)\nimport.commands.q (x-delivery-limit=3)\nimport.commands.dlq\nimport.events.import-service.q"]
        subgraph PG["PostgreSQL 18 (Strict Schema Isolation)"]
            IdDB[("schema: identity\nrole: identity_svc\noauth_clients")]
            ImDB[("schema: import\nrole: import_svc\njobs, outbox, inbox")]
            LeDB[("schema: ledger\nrole: ledger_svc\nprocessing_jobs, transactions,\nrow_errors, outbox")]
        end
    end

    Client -->|"1. Client Credentials"| TokenAPI
    TokenAPI --> IdRepo --> IdDB
    Client -->|"2. Bearer RS256 JWT + Multipart"| PublicAPI
    PublicAPI -.->|"JWKS fetch"| TokenAPI
    PublicAPI --> UploadStream
    UploadStream -->|"3. Stream PutObject"| S3
    PublicAPI -->|"4. Job + Outbox (1 Tx)"| ImDB
    ImportOutbox -->|"Poll unpublished"| ImDB
    ImportOutbox -->|"5. import.process.requested"| RMQ
    RMQ -->|"6. Deliver command"| CmdConsumer
    RMQ -->|"Dead-letter (>3)"| DlqConsumer
    CmdConsumer -->|"7. Stream GetObject"| S3
    CmdConsumer --> Parsers --> Validator --> BatchWriter
    BatchWriter -->|"8. Fenced COPY + Checkpoint"| LeDB
    DlqConsumer --> LeDB
    LedgerOutbox -->|"Poll unpublished"| LeDB
    LedgerOutbox -->|"9. progressed/completed/failed"| RMQ
    RMQ -->|"10. Deliver events"| EventConsumer
    EventConsumer -->|"11. Inbox dedupe + seq CAS"| ImDB
    Reaper -->|"Stale UPLOADING + 24h TTL"| ImDB
    Reaper -->|"Delete partial object"| S3
    Client -->|"12. GET /v1/imports/:id/errors"| ErrProxy
    ErrProxy -->|"Synchronous Internal HTTP\n(X-Internal-Token, NDJSON stream)"| InternalAPI
    InternalAPI -->|"pg-cursor stream"| LeDB
```
