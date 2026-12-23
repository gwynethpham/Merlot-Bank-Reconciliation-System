# End-to-End Import Sequence

> Illustrates the full lifecycle from OAuth2 token issuance through streaming upload, idempotent outbox/inbox delivery, fenced 10,000-row `COPY` batches, and end-to-end streamed error CSV download (`docs/instruction.md` §3.2, §5.1, §7).

![End-to-End Import Sequence](./import-sequence.png)

```mermaid
sequenceDiagram
    autonumber
    actor Client as API Client
    participant ID as Identity Service
    participant IM as Import Service
    participant S3 as SeaweedFS / S3
    participant RMQ as RabbitMQ 4.2
    participant PR as Processing Service
    participant PG as PostgreSQL 18

    Client->>ID: POST /oauth/token (client_credentials)
    ID-->>Client: 200 OK { access_token (RS256 JWT) }

    Client->>IM: POST /v1/imports (Bearer JWT, Idempotency-Key, multipart file)
    IM->>IM: Verify RS256 JWT via JWKS & scope imports:write
    IM->>PG: Check (uploaded_by, idempotency_key) & reserve UPLOADING
    IM->>IM: busboy sniff first 64B (magic bytes) + SHA-256 + MAX_FILE_SIZE
    IM->>S3: Stream multipart upload -> imports/{jobId}/source
    S3-->>IM: Upload complete (ETag)

    rect rgb(240, 248, 255)
        Note over IM,PG: Atomic Transaction under pg_advisory_xact_lock(hashtext(checksum))
        IM->>PG: Check prior completed/failed-with-rows checksum
        alt Duplicate checksum detected
            IM->>PG: UPDATE import.jobs SET status = 'AWAITING_CONFIRMATION', duplicate_of = origId
            IM-->>Client: 201 Created { status: AWAITING_CONFIRMATION, duplicateOf }
        else New unique file
            IM->>PG: UPDATE import.jobs SET status = 'QUEUED' + INSERT import.outbox (uuidv5 msgId)
            IM-->>Client: 202 Accepted { jobId, status: QUEUED }
        end
    end

    loop Outbox Relay (SKIP LOCKED)
        IM->>PG: SELECT unpublished FROM import.outbox FOR UPDATE SKIP LOCKED
        IM->>RMQ: Publish import.process.requested (confirm, persistent)
        IM->>PG: UPDATE import.outbox SET published_at = now()
    end

    RMQ->>PR: Deliver import.process.requested (prefetch=1)
    PR->>PG: Upsert ledger.processing_jobs & acquire lease (2 min)
    PR->>S3: GetObject stream imports/{jobId}/source

    loop Every 10,000 rows (streaming CSV / multi-sheet XLSX)
        PR->>PR: Validate rows (§6.1) -> valid[] + errors[]
        rect rgb(245, 255, 245)
            Note over PR,PG: Fenced Batch Transaction
            PR->>PG: UPDATE processing_jobs SET checkpoint, counts, lease WHERE locked_by = worker AND checkpoint = expected
            PR->>PG: COPY ledger.transactions (valid rows)
            PR->>PG: COPY ledger.row_errors (invalid rows)
            PR->>PG: INSERT ledger.outbox (throttled <=1/s progressed event)
        end
    end

    PR->>PG: Mark COMPLETED / COMPLETED_WITH_ERRORS + INSERT terminal event in ledger.outbox
    PR->>RMQ: Manual ACK original command

    loop Outbox Relay (ledger.outbox -> import.events)
        PR->>RMQ: Publish import.process.progressed / completed / failed
    end

    RMQ->>IM: Deliver event on import.events.import-service.q
    IM->>PG: INSERT import.inbox(message_id) ON CONFLICT DO NOTHING + UPDATE import.jobs WHERE seq > last_event_seq
    IM->>RMQ: Manual ACK event

    Client->>IM: GET /v1/imports/{jobId}/errors?format=csv
    IM->>PR: GET /internal/jobs/{jobId}/errors?stream=ndjson (X-Internal-Token)
    PR->>PG: Open pg-cursor on ledger.row_errors ORDER BY sheet_no, row_no
    PR-->>IM: Stream NDJSON chunks
    IM-->>Client: Stream formula-guarded CSV (prefix ' on = + - @ in content, raw amount preserved)
```
