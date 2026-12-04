# Architecture
Source of truth for behavior: `../../docs/backend-contract.md`, `../../docs/backend-handoff.md` and `../../lib/case.ts`. Detailed design is in the specs under `.kiro/specs/` (01, 02, 03, 05, 06). The stack below, `AfterimageDev`, is deployed to a sandbox AWS account in `ap-southeast-1` (spec 06 tasks 8.4 and 10.2), with the site at https://afterimage.web.id (a custom domain on the CloudFront distribution; the `*.cloudfront.net` address still works). `BUILD_LOG.md` records what has been checked there, including the browser check through CloudFront (task 10.3, 2026-12-02 and 2026-12-03).

```text
Browser -> CloudFront, optional custom domain (Next.js static export from S3; /cases and /cases/* to the API; spec 06 task 10)
   |  POST /cases, GET /cases/{id}, POST /cases/{id}/commands   (no cookies; case ID is the credential)
   v
API Gateway HTTP API  ->  Lambda handlers  ->  engine (pure command logic)
                                              |
        +-------------------+-----------------+------------------+
        v                   v                                    v
 DynamoDB customers   DynamoDB customer-analytics         S3 (versioned)
 (primary store)      (filled by a stream Lambda)         export object + backup snapshot
        ^
        |  DynamoDB Streams
   cases table: case state, revision, events, command log, restore journal, TTL
```

## Packages (`backend/`)
- `packages/contracts`: request and response shapes, runtime parsers, the `CaseFile` contract.
- `packages/engine`: pure logic and in-memory adapters for tests.
- `packages/aws-adapters`: DynamoDB and S3 store adapters (spec 06 task 4, tested against fakes and run on AWS in task 9). Keys come from the case ID: `pk` = `CASE#{caseId}`, `sk` = `SUBJECT#CUS-0713` in Customers and CustomerAnalytics; `cases/{caseId}/exports/customers.csv` and `cases/{caseId}/snapshots/SNP-0042.json` in the one versioned bucket. The writer uses the Lambda role; the reader's clients sign with the assumed `VerifierRole`. The backup is read by the `VersionId` recorded at seed. The `StoreReader`/`StoreWriter` interfaces are in `packages/contracts`.
- `apps/api`: the request handler (`handler.ts`, `case-service.ts`) and a local Fastify dev shell serving the same routes with in-memory adapters. `elevenlabs.ts` is a local tool for the demo voiceover; the deployed app does not import it.
- `apps/lambdas`: Lambda entry points. The three routes run the same handler as the local shell (`@afterimage/api/handler`) with the AWS adapters as ports: case state for GET only, the seed writer and active-case cap for create, and writer, verifier-role reader, journal and cap for commands (spec 06 task 8.2, tested against in-process fakes and run on AWS in task 9). Bundled with `@aws-sdk/*` external, so they use the runtime's AWS SDK v3.
- `infra/`: CDK v2 app (spec 06). Deployed as the stack `AfterimageDev` to a sandbox account (tasks 8.4 and 10.2). An optional custom domain (`afterimage:siteDomain` plus an existing us-east-1 ACM certificate ARN, `lib/site-domain.ts`) adds an alias to the distribution; the stack creates no certificate and no DNS records, and CORS follows the same origin. One IAM role per Lambda; the commands Lambda reads stores only through a read-only verifier role it assumes. Role table in `infra/README.md`.

## Rules
- A finding comes only from a direct read of its store. A failed read is `unreachable`.
- A `return` event is added only after a new read of primary matches the backup version and import reference.
- Every key is derived on the server from the case ID. Clients never send keys, ARNs or paths.
- No cookies or visitor identifiers (ADR-0008). Cases expire by TTL.
- Deploy, IAM changes and spend need the owner's approval.
