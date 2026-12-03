# Spec 06 — AWS runtime for the case API
**Priority:** P0 · **Status:** not implemented · **Method:** requirements-first (EARS).
References: `docs/backend-contract.md`, `docs/backend-handoff.md` (tickets #20 to #24), `backend/docs/ARCHITECTURE.md`.

**AWS-1:** WHEN the infrastructure is synthesized, THE SYSTEM SHALL define, in CDK v2 TypeScript, an HTTP API with Lambda handlers for `POST /cases`, `GET /cases/{id}` and `POST /cases/{id}/commands`, a DynamoDB table for customer records, a replica table, a case-state table, and a versioned S3 bucket for export and snapshot objects.

**AWS-2:** WHEN `POST /cases` is received, THE SYSTEM SHALL create an isolated case with a new random ID, seed four stores with fictional data, and return the full `CaseFile` with all findings `unchecked`.

**AWS-3:** THE SYSTEM SHALL set and read no cookies and SHALL store no IP address, user agent or visitor identifier. A case SHALL be reachable only through its random case ID, and an unknown or expired ID SHALL return 404 (ADR-0008).

**AWS-4:** THE SYSTEM SHALL allow CORS only for the exact configured frontend origin, methods GET, POST and OPTIONS, and the `Content-Type` header, and SHALL answer `Access-Control-Allow-Credentials: true` while the frontend still sends credentials.

**AWS-5:** WHEN the DynamoDB stream delivers a primary insert, modify or remove, THE SYSTEM SHALL apply it to the analytics replica idempotently, so a redelivered record does not corrupt state and a restored record can appear in the replica.

**AWS-6:** THE SYSTEM SHALL scope every Lambda role to the case tables and the bucket prefix `cases/` with no wildcard actions, and SHALL keep verifier read permissions separate from writer permissions.

**AWS-7:** THE SYSTEM SHALL expire every case item with a short TTL (default 1 hour after the last write), reject reads of expired items, enforce a request size limit, apply API throttling and a global cap on active cases (429 when reached), and log only short codes and a truncated case ID hash.

**AWS-8:** WHEN a command takes longer than the browser's 15 second wait, THE SYSTEM SHALL still leave the case consistent so a reload shows a valid revision.

**AWS-9:** IF deployment, `cdk bootstrap`, IAM changes or paid services are proposed, THEN the owner SHALL approve them explicitly first, and the CDK diff SHALL be reviewed before any deploy.

**AWS-10 (frontend change, needs the frontend owner's approval in the PR):** WHEN the page is loaded or reloaded, THE FRONTEND SHALL open a new case with `POST /cases` and SHALL keep the case ID in memory only. It SHALL NOT write the case ID or case snapshot to `sessionStorage`, `localStorage` or cookies, in connected mode or in browser demo mode. The in-page "Reload case" action SHALL keep working by calling `GET /cases/{id}` with the in-memory ID. WHEN that call returns 404 (expired case), THE FRONTEND SHALL tell the visitor and offer to open a new case.

**AWS-11:** WHEN the frontend is published, THE SYSTEM SHALL serve the Next.js static export from a private S3 bucket through CloudFront with origin access control, SHALL route `/cases` and `/cases/*` on the same address to the HTTP API with caching disabled, forwarding only the `Origin` and `Content-Type` headers and no cookies or query strings, SHALL write no CloudFront access logs, and SHALL use no hosting outside AWS.

## Acceptance
`cdk synth` and diff reviewed. Integration tests run against a real sandbox: erase/scan/restore end to end, replay of a command, 409, two cases isolated by ID, one denied read gives `unreachable`. The CloudFront site, built with `NEXT_PUBLIC_AFTERIMAGE_API_BASE` set to its own URL, connects to the API on the same address and shows the Connected label. Cost, quotas, cleanup and teardown are documented in `docs/BUILD_LOG.md`.