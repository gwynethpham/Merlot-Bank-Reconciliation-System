# Discovery

- Processing acquires a renewable lease per job and writes its checkpoint in the same transaction as COPY. The shutdown outbox path uses deterministic resume IDs. The existing tests manually expire the lease or cover a single graceful shutdown.
- The AMQP adapter owns the confirm and consumer channels. Application startup owns registration and readiness uses a separate broker probe. The installed amqplib release supports connection recovery.
- XLSX parsing already stages the compressed source, verifies archive size and streams one worksheet at a time. Validate headers before exposing rows to the worker and drain ExcelJS readers to complete their cleanup.
- The CSV report transform owns NDJSON-to-CSV decoding and escaping. The content validator owns trimming and the reversible escape. App package scripts define the host startup commands.
