---
task_id: "z8qgvcru1a"
task_url: "https://app.clickup.com/t/z8qgvcru1a"
run: "history/20261223-p2-processing-service"
lang: "en"
branch: "feat/p2-processing-service"
commit: "3fd20bb"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Provide a reusable `MessageBus` port and `amqplib` adapter in `libs/common` that declares the exact RabbitMQ 4.2 quorum-queue topology idempotently across all environments with publisher confirms and manual acks.

**Solution Overview**
Created `libs/common/src/messaging/` containing the `MessageBus` port, `assertBankRecTopology` / `resolveExchangeForRoutingKey`, and `AmqpMessageBusAdapter` (`amqplib@2.4.4`). Topology declares durable exchanges (`import.commands` direct, `import.events` topic, `import.dlx` direct) and quorum queues (`import.commands.q` with `x-delivery-limit = 3` and dead-lettering to `import.dlx`, `import.events.import-service.q`, and `import.commands.dlq`). Publishing uses a dedicated confirm channel setting `persistent: true`, `deliveryMode: 2`, `messageId`, `correlationId`, and `type`. Each consumer gets an isolated channel with configurable `prefetch` (`1` for commands), `noAck: false`, and `cancelConsumer` for graceful shutdown.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Lib | `libs/common/src/messaging/message-bus.port.ts` | `MessageBus` port and message contracts |
| Lib | `libs/common/src/messaging/topology.ts` | Idempotent topology assertions and routing-key exchange resolver |
| Lib | `libs/common/src/messaging/amqp.adapter.ts` | `amqplib` confirm publisher and manual-ack consumer adapter |
| Lib | `libs/common/src/logging/pino-logger.ts`, `http/problem.filter.ts` | Redact PG error detail/where fields and guard `headersSent` |
| Tests | `tests/p2-processing/messaging-outbox.integration.spec.ts` | Live RabbitMQ 4.2 topology, confirm publish, and `prefetch=1` manual-ack tests |

**Contracts**
- **API**: No change
- **Data / DB**: No change
- **UI**: No change
- **Config / Env / Flags**: `RABBITMQ_URL`, `PREFETCH` (default `1`)
- **Dependencies**: Added `@bankrec/contracts` workspace dep to `libs/common` (`amqplib@^2.4.4` already installed)

**Acceptance Criteria → Implementation**
- **AC-1** Topology declared idempotently on every startup — verified via double `assertTopology()` call against live RabbitMQ 4.2 with zero `PRECONDITION_FAILED`.
- **AC-2** `x-delivery-limit = 3` set explicitly — asserted on `import.commands.q` and verified via RabbitMQ Management HTTP API.
- **AC-3** Publish awaits broker confirmation — `ConfirmChannel.publish` wrapped in confirmation callback promise.
- **AC-4** Manual ack only — consumers use `noAck: false` and `prefetch = 1`, verified by holding message 1 unacked while message 2 waits.

**Deployment Notes**
- Ensure RabbitMQ 4.2 runs with `consumer_timeout` above the longest expected import job (`docker/rabbitmq/rabbitmq.conf` sets `3600000` ms).

**Risks, Limitations & Follow-ups**
- `import-service` will reuse `AmqpMessageBusAdapter` in Phase 3 (`P3-04`, `P3-06`).

**Out of Scope**
- Business command/event consumers (`P2-06`, `P3-06`).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Local Docker stack running (`make compose-up` — RabbitMQ 4.2 on `127.0.0.1:5672` and UI on `127.0.0.1:15672`).

### Automated (verified on final code)
- [x] Declare RabbitMQ topology twice idempotently and verify quorum type + `x-delivery-limit = 3` + `import.dlx` via Management API — `messaging-outbox.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Publish confirmed persistent messages with AMQP properties and enforce `prefetch = 1` manual ack — `messaging-outbox.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Run typecheck, lint, and full regression suite (52/52 tests) — `pnpm typecheck && pnpm lint && pnpm test --runInBand` (PASS)

### Manual QA
- [ ] Open RabbitMQ Management UI (`http://127.0.0.1:15672`) → Expected: `import.commands.q`, `import.events.import-service.q`, and `import.commands.dlq` appear as `quorum` with `x-delivery-limit: 3` on `import.commands.q`

### Regression Areas
- [ ] Confirm Phase 1 `HealthModule` RabbitMQ readiness check remains green alongside active consumers

<!-- section:comment -->
✅ Done: [P2-04] RabbitMQ MessageBus adapter + idempotent topology

What I did
• Built the shared MessageBus port, idempotent RabbitMQ topology helper, and AmqpMessageBusAdapter in libs/common so both Processing and Import services reuse the exact same broker abstraction.
• Configured durable exchanges (import.commands, import.events, import.dlx) and quorum queues (import.commands.q with x-delivery-limit=3 and DLX, import.events.import-service.q, import.commands.dlq).
• Implemented publisher confirms with deliveryMode=2 and AMQP messageId/correlationId/type properties, isolated per-consumer channels with prefetch=1, manual ack only, and graceful consumer cancellation.

Verification
• Automated: live RabbitMQ 4.2 integration tests verify double topology assertion, Management API quorum/delivery-limit metadata, confirmed publishing, and prefetch=1 manual ack gating; typecheck, lint, and full regression suite (21/21 suites, 52/52 tests) pass.
• Review: approved (no critical/high/medium/low open issues).

Delivery
• Branch: feat/p2-processing-service · Commit: 3fd20bb
• PR: branch pushed to origin; PR creation pending GitHub CLI/API authentication.

Notes / follow-ups
• Import Service will wire this shared adapter in Phase 3 (P3-04, P3-06).

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
