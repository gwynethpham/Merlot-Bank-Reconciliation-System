---
task_id: "z8qgvcru2k"
task_url: "https://app.clickup.com/t/z8qgvcru2k"
run: "history/20261223-p6-could-have"
lang: "en"
branch: "feat/p6-could-have"
commit: "7240122"
pr_url: "https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/6"
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Document the architecture and trade-offs for bypassing the API via S3 presigned multipart uploads if production bank files grow past direct streaming limits (`docs/instruction.md` §10.5 ALB note, §14).

**Solution Overview**
Authored `docs/presigned-multipart-upload.md` and linked it from `README.md`. The design specifies concrete implementation trigger thresholds (`> 1 GB` files, `> 50` concurrent large uploads, or resumable chunk upload requirements), an end-to-end Mermaid sequence diagram, proposed REST contracts (`POST /v1/imports/multipart/init`, `/complete`, `/abort`, and `/presign` URL refresh), a comparison of three SHA-256 checksum & duplicate-detection strategies (recommending a hybrid S3 per-part `ChecksumSHA256` + server-side VPC S3 Gateway stream verification to preserve synchronous `AWAITING_CONFIRMATION` UX without trusting client-supplied hashes), staging prefix isolation (`staging/{jobId}/*`), signed KMS headers, CORS policy, orphan cleanup (Import Reaper + existing 7-day S3 lifecycle rule), and a direct-stream vs presigned-multipart trade-off matrix.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Docs | `docs/presigned-multipart-upload.md` | Complete architecture design note, sequence diagram, API contracts, checksum/security analysis, and trade-offs |
| Docs | `README.md` | Added Section 11 cross-links to `docs/presigned-multipart-upload.md` and other T3 artifacts |
| Tests | `tests/p6-could-have/phase6-infra-and-docs.spec.ts` | Contract test verifying design document sections and README cross-links |

**Contracts**
- **API**: No change (proposed `/v1/imports/multipart/*` endpoints are documented for future implementation only)
- **Data / DB**: No change (deferred additive migration fields documented in §7)
- **UI**: No change
- **Config / Env / Flags**: No change
- **Dependencies**: No change

**Acceptance Criteria → Implementation**
- **AC-1** Design documented in `docs/presigned-multipart-upload.md` and cross-linked in `README.md`, verified by `tests/p6-could-have/phase6-infra-and-docs.spec.ts`.

**Deployment Notes**
- None (design-only deliverable; current streaming `POST /v1/imports` remains unchanged).

**Risks, Limitations & Follow-ups**
- Implement only after product confirms expected max file sizes (`> 1 GB`) and client direct-to-S3 HTTPS/CORS reachability (§14).

**Out of Scope**
- Implementing presigned multipart upload endpoints, S3 CORS rules, or DB migrations.

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p6-could-have` (PR #6).

### Automated (verified on final code)
- [x] Verify `docs/presigned-multipart-upload.md` includes Mermaid sequence diagram, multipart API contracts, checksum/duplicate design, security controls, trade-offs, and `README.md` links — `tests/p6-could-have/phase6-infra-and-docs.spec.ts` (PASS)
- [x] Markdown formatting passes Prettier check (PASS)

### Manual QA
- [ ] Review the design note with the team
- [ ] Verify the Mermaid sequence diagram in `docs/presigned-multipart-upload.md` renders cleanly on GitHub Web UI → Expected: diagram displays with no syntax errors

<!-- section:comment -->
✅ Done: [P6-05] Presigned multipart upload flow (design)

What I did
• Authored docs/presigned-multipart-upload.md covering implementation trigger thresholds, end-to-end Mermaid sequence diagram, proposed REST contracts (/v1/imports/multipart/init, complete, abort, presign), SHA-256 checksum and duplicate-detection strategy comparison (recommending hybrid staging + S3 Gateway VPC verification), KMS/CORS/reaper security controls, deferred schema impact, and a direct-streaming vs presigned-multipart trade-off matrix
• Linked the design note and all Phase 6 T3 operational artifacts from README.md Section 11

Verification
• Automated: tests/p6-could-have/phase6-infra-and-docs.spec.ts and Prettier formatting check pass (61/61 total unit/contract tests)
• Review: independent code and security review approved (no critical/high issues)

Delivery
• Branch: feat/p6-could-have · Commit: 7240122 (HEAD f66bc3a)
• PR: https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/6

Notes / follow-ups
• Design-only per ticket scope; implement only if real bank file sizes exceed direct streaming limits (§14)

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
