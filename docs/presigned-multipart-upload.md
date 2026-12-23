# Presigned Multipart Upload Flow (Design Note — §10.5 & §14)

> **Status**: Design-only (`P6-05`, Tier T3). Current production-ready ingestion uses streaming multipart upload through `import-service` with raised ALB `idle_timeout` (`3600` s) and `MAX_FILE_SIZE` (`500 MB`). Implement this design only when real bank workloads exceed the trigger thresholds in §1.

---

## 1. Problem Statement & Implementation Triggers

Today, `POST /v1/imports` streams bytes from the client through the public ALB → `import-service` (busboy) → S3 (`@aws-sdk/lib-storage` multipart upload) while computing SHA-256 on the fly. That design keeps client integration trivial (a single `curl -F file=@...` call) and computes the exact SHA-256 before returning `202 Accepted` or `201 AWAITING_CONFIRMATION`.

However, routing multi-gigabyte uploads through `import-service` hits structural limits at scale:

| Trigger Threshold | Symptom Under Direct API Streaming |
| ----------------- | ---------------------------------- |
| Individual files `> 1 GB` (or `> 5M` rows) | Uploads approach ALB `idle_timeout` (4000 s ceiling) on slow bank links; network blips restart the entire transfer from byte 0 |
| `> 50` concurrent large uploads | `import-service` ECS tasks saturate network I/O and memory buffers even though ingestion is purely pass-through |
| Multi-part resume required by bank SFTP/portal clients | Direct single-HTTP streaming cannot resume failed 50 MB chunks independently |

When any of the above becomes a confirmed requirement (§14), add the presigned multipart upload flow alongside `POST /v1/imports` (keep `POST /v1/imports` for smaller files to preserve backward compatibility).

---

## 2. End-to-End Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor Client as Bank Client
    participant API as import-service (/v1)
    participant DB as Postgres (import)
    participant S3 as Amazon S3 (KMS)
    participant MQ as RabbitMQ
    participant Worker as processing-service

    Client->>API: POST /v1/imports/multipart/init (Idempotency-Key, fileName, fileSize, partSize, sha256?)
    API->>DB: INSERT import.jobs (status=UPLOADING, upload_mode=MULTIPART)
    API->>S3: CreateMultipartUpload (staging/{jobId}/{fileName}, SSE-KMS)
    S3-->>API: uploadId
    API-->>Client: 201 { jobId, uploadId, parts: [{ partNumber, presignedUrl, expiresAt }] }

    loop For each part (parallel, resumable)
        Client->>S3: PUT part N directly to S3 (with x-amz-checksum-sha256)
        S3-->>Client: 200 ETag + ChecksumSHA256
    end

    Client->>API: POST /v1/imports/{jobId}/multipart/complete ({ uploadId, parts: [{ partNumber, etag }], expectedSha256? })
    API->>S3: CompleteMultipartUpload (staging/{jobId}/{fileName})
    API->>S3: HeadObject (verify size <= MAX_FILE_SIZE & magic bytes / KMS)
    API->>DB: Verify checksum (or mark VERIFYING for async worker check) + pg_advisory_xact_lock duplicate check
    alt Duplicate file detected
        API->>DB: CAS UPLOADING -> AWAITING_CONFIRMATION
        API-->>Client: 201 { jobId, status: AWAITING_CONFIRMATION, duplicateOfJobId }
    else Unique file
        API->>DB: TX: CAS UPLOADING -> QUEUED + INSERT import.outbox (import.process.requested)
        API-->>Client: 202 { jobId, status: QUEUED }
        API->>MQ: Outbox relay publishes import.process.requested
        MQ->>Worker: Consume, stream-verify SHA-256 if deferred, parse & COPY
    end
```

---

## 3. Proposed REST API Contracts

All endpoints sit behind existing RS256 JWT authentication (`imports:write` scope) and RFC 9457 `application/problem+json` error responses.

### 3.1 `POST /v1/imports/multipart/init`

- **Headers**: `Authorization: Bearer <jwt>`, `Idempotency-Key: <uuid>` (required).
- **Request Body**:
  ```json
  {
    "fileName": "transactions-2026-12.csv",
    "contentType": "text/csv",
    "fileSizeBytes": 2147483648,
    "partSizeBytes": 67108864,
    "clientSha256": "optional-64-hex-chars"
  }
  ```
- **Validation**:
  - Extension must be `.csv` or `.xlsx`.
  - `partSizeBytes` must be between `5 MiB` (S3 minimum) and `100 MiB`; total parts `<= 10000` (S3 maximum).
  - `fileSizeBytes <= MAX_MULTIPART_FILE_SIZE` (configurable, e.g. `10 GiB`).
- **Response (`201 Created`)**:
  ```json
  {
    "jobId": "uuid",
    "status": "UPLOADING",
    "uploadId": "s3-multipart-upload-id",
    "expiresAt": "2026-12-23T11:00:00Z",
    "parts": [
      { "partNumber": 1, "url": "https://s3.../...", "headers": { "x-amz-server-side-encryption": "aws:kms" } }
    ]
  }
  ```
- **URL Refresh (`POST /v1/imports/{jobId}/multipart/presign`)**: Allows refreshing expired 15-minute presigned URLs for remaining un-uploaded part numbers on slow connections without restarting the upload.

### 3.2 `POST /v1/imports/{jobId}/multipart/complete`

- **Headers**: `Authorization: Bearer <jwt>`.
- **Request Body**:
  ```json
  {
    "uploadId": "s3-multipart-upload-id",
    "parts": [
      { "partNumber": 1, "etag": "\"...\"" },
      { "partNumber": 2, "etag": "\"...\"" }
    ]
  }
  ```
- **Behavior**:
  1. Verifies job ownership (`uploaded_by = principal.clientId`) and current status `UPLOADING`.
  2. Calls S3 `CompleteMultipartUpload` on `staging/{jobId}/{fileName}`.
  3. Performs `HeadObject` size validation and range-read magic-byte check (`bytes=0-15`) to reject non-CSV/non-ZIP payloads before queueing.
  4. Runs checksum verification (§4) and duplicate detection under `pg_advisory_xact_lock(hashtext(file_sha256))`, transitioning via CAS to either `AWAITING_CONFIRMATION` (`201`) or `QUEUED` (`202` + outbox row in the same transaction).
  5. Idempotent replay: calling `complete` again once the job has left `UPLOADING` returns the current job status rather than re-running S3 completion.

### 3.3 `POST /v1/imports/{jobId}/multipart/abort`

- Calls S3 `AbortMultipartUpload`, transitions `UPLOADING` → `CANCELLED` via CAS, and returns `200 OK`.

---

## 4. Checksum & Duplicate Detection Strategy

Because bytes bypass `import-service`, SHA-256 cannot be computed inline during upload. Three options exist:

| Strategy | How It Works | Pros | Cons |
| -------- | ------------ | ---- | ---- |
| **Option A — Client-provided SHA-256 only** | Client sends `clientSha256` at `init`; server trusts it for duplicate check | Zero server I/O at `complete`; synchronous `201 AWAITING_CONFIRMATION` | Untrusted client could spoof SHA-256 to bypass duplicate guard or poison cache |
| **Option B — Server-side stream hash in `processing-service`** | `complete` queues immediately (`QUEUED`); `processing-service` hashes the stream on read, checks duplicates before writing rows | Zero extra S3 reads; cannot be spoofed | Duplicate detection becomes asynchronous (client cannot get synchronous `201 AWAITING_CONFIRMATION` at upload time); requires cross-service duplicate feedback |
| **Option C — Hybrid (Recommended)** | Client uploads parts with S3 `ChecksumSHA256` integrity headers; at `complete`, `import-service` (or a dedicated lightweight S3-read verifier over the S3 Gateway VPC Endpoint) streams `staging/{jobId}` once to compute canonical full-file SHA-256, verifies against optional `clientSha256`, checks magic bytes, copies/moves to `imports/{jobId}`, and executes the existing `pg_advisory_xact_lock` duplicate check | Preserves 100% of existing §5 duplicate UX (`AWAITING_CONFIRMATION`), prevents client hash spoofing, zero NAT cost via S3 Gateway VPC Endpoint | Adds a fast S3-to-VPC streaming read at `complete` (~2–4 s per GB inside AWS region) |

**Recommendation**: Use **Option C (Hybrid)** for files up to ~5 GB so the synchronous `AWAITING_CONFIRMATION` contract and idempotency invariants (§5) remain unchanged. For `> 5 GB` files, transition `UPLOADING` → `VERIFYING` asynchronously and surface `AWAITING_CONFIRMATION` via `GET /v1/imports/{id}`.

---

## 5. Security, Storage & Orphan Cleanup

1. **Staging Prefix Isolation**: Presigned URLs target `staging/{jobId}/*` (not `imports/{jobId}/*`). Only verified objects are promoted to `imports/`, preventing unvalidated or oversized objects from entering the processing prefix.
2. **Signed KMS & Size Constraints**: Every presigned `UploadPart` URL signs `x-amz-server-side-encryption: aws:kms`, `x-amz-server-side-encryption-aws-kms-key-id`, and `Content-Length` (exact part size) with a short **15-minute TTL**.
3. **S3 CORS Policy**: Restrict `AllowedOrigins` to explicit bank portal domains, `AllowedMethods: ["PUT"]`, and `ExposeHeaders: ["ETag", "x-amz-checksum-sha256"]`.
4. **IAM Least Privilege**: `import-service` task role already includes `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject`, and `s3:AbortMultipartUpload` (extend resource ARN to include `staging/*` if implemented). `processing-service` remains strictly read-only on `imports/*`.
5. **Orphan Multipart Cleanup**:
   - **Import Reaper** (`ImportReaperJob`): Reaps `UPLOADING` jobs older than `UPLOAD_TIMEOUT_MS`, calls `AbortMultipartUpload(uploadId)` (storing `s3_upload_id` on `import.jobs`), and marks the job `FAILED` (`UPLOAD_ABORTED`).
   - **S3 Lifecycle Safety Net**: `aws_data` already configures `abort_incomplete_multipart_upload` after `7 days`, guaranteeing zero orphaned S3 multipart storage charges even if a reaper invocation fails.

---

## 6. Direct API Streaming vs Presigned Multipart Trade-Offs

| Dimension | Direct API Streaming (Current) | Presigned Multipart Upload (Future T3) |
| --------- | ------------------------------ | -------------------------------------- |
| **Client complexity** | Minimal — single `POST /v1/imports` (`curl -F`) | Higher — 3-step client orchestration + part retry logic |
| **Max practical file size** | ~500 MB–1 GB (bounded by ALB `idle_timeout` & single TCP stream) | Up to 5 TB (S3 limit), resumable per-part |
| **Duplicate detection UX** | Synchronous (`201 AWAITING_CONFIRMATION` immediately) | Synchronous up to ~5 GB (Hybrid Option C) or async `VERIFYING` |
| **API server bandwidth load** | Proportional to total uploaded bytes | Near zero (control plane JSON only; bytes go straight to S3) |
| **S3 CORS & client network** | Not required (client only talks to ALB) | Client must have direct HTTPS reachability to S3 endpoints + CORS |
| **Idempotency guarantees** | Identical — `Idempotency-Key` + `pg_advisory_xact_lock` + deterministic `uuidv5` | Identical — `Idempotency-Key` on `init` + idempotent `complete` + same downstream invariants |

---

## 7. Schema Impact (Deferred Until Implementation)

No database migration is created now. When triggered, add one backward-compatible migration in `apps/import-service/migrations/`:
- `upload_mode TEXT NOT NULL DEFAULT 'DIRECT'` (`DIRECT` | `MULTIPART`)
- `s3_upload_id TEXT NULL` (used by `complete`, `abort`, and `ImportReaperJob`)
- `expected_parts INTEGER NULL`
