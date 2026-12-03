---
inclusion: always
---
# AWS target architecture

- Source of truth for the flow is `docs/backend-handoff.md` and `docs/backend-contract.md` (repo root). `backend/docs/ARCHITECTURE.md` summarizes it. Local Fastify (`backend/apps/api`) is a dev shell; never represent this kit as already deployed.
- Prefer AWS CDK v2 in TypeScript, API Gateway HTTP API, Lambda Node.js 22+, DynamoDB, S3 with versioning, CloudWatch Logs. The frontend is hosted on AWS as a static export in a private S3 bucket behind CloudFront, on the same address as the API (spec 06 task 10, AWS-11); no Vercel, Amplify or other non-AWS host. Avoid services the flow does not need (no Step Functions, SQS or Bedrock unless a spec justifies them).
- The browser API is `POST /cases`, `GET /cases/{id}`, `POST /cases/{id}/commands`. Responses are synchronous and return the full `CaseFile`. Commands are deduplicated by `commandId`; a stale `expectedRevision` returns 409. There are no cookies (ADR-0008): the unguessable case ID is the access credential, unknown or expired IDs return 404, case data has a short TTL, and the backend stores no visitor identifiers. CORS allows the exact frontend origin and also answers `Access-Control-Allow-Credentials: true` while the frontend still sends credentials.
- Every AWS action needs minimal scoped IAM and a per-case key prefix. Never accept resource names, ARNs, keys or paths from the client.
- Never deploy, bootstrap CDK, configure account credentials, change IAM or spend money without explicit owner approval.
- DynamoDB reads that prove state use `ConsistentRead=true` on the base table. S3 verification must name the bucket versioning scope: a delete marker can hide an object while older versions remain.
- No production data. Record real deployments and tests in `backend/docs/BUILD_LOG.md` for Kiroween evidence.