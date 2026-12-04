# AWS CDK infrastructure (deployed to the sandbox account and exercised in task 9)

This is the AWS CDK v2 TypeScript app for the case API (spec 06 task 3). `cdk synth` passes locally. **`AfterimageDev` is deployed to the sandbox account** (spec 06 task 8.4, see "Deploy" and `docs/BUILD_LOG.md`) **and exercised on AWS in task 9**: the evaluation table in `../docs/backend-handoff.md` was run through the deployed API with direct store reads (part A, 2026-12-01) and through the local frontend in a browser (part B, 2026-12-02); see the task 9 entries in `docs/BUILD_LOG.md`. The stack contains a budget alarm and 7-day log retention (task 8; see "Budget alarm" and "Deploy"). The three route Lambdas in `apps/lambdas` serve `POST /cases`, `GET /cases/{id}` and `POST /cases/{id}/commands` with the local shell's handler over the DynamoDB and S3 store adapters (task 4), the case-state store (task 5) and the active-case cap (task 7) in `packages/aws-adapters` (task 8.2, see "Route Lambdas" below). The stream replica Lambda fills the analytics table (task 6, see "Analytics replica"). All of it is tested against in-process fakes, and task 9 ran it on AWS, apart from the checks the task 9 entries list as not tested (a failed read, expiry, the active-case cap, concurrent commands and a command longer than 15 s).

Task 10.1 added the frontend hosting resources: a private site bucket and a CloudFront distribution that serves the site and the API on one address (see "Frontend hosting"). They are template-tested, and task 10.2 deployed them to `AfterimageDev` and uploaded the site (`docs/BUILD_LOG.md`, task 10.2 gates 2 and 3). Task 10.3, the browser check, has not run.

Never run `cdk bootstrap`, `cdk deploy` or `cdk destroy` without the owner's explicit approval and a reviewed `cdk diff` (AWS-9).

## Commands (run from `backend/`)

| Command | What it does |
|---|---|
| `npm test -w @afterimage/infra` | Template tests with `aws-cdk-lib/assertions`. Bundling is skipped in tests. |
| `npm run typecheck -w @afterimage/infra` | Strict TypeScript check of `bin/`, `lib/` and `test/`. |
| `npm run synth -w @afterimage/infra -- --quiet -c afterimage:budgetEmail=owner@example.com` | Compiles to `dist/`, bundles the four Lambda entries with local esbuild and writes `cdk.out/`. Without the email, synth fails on purpose (see "Budget alarm"). Run `npm run build` from `backend/` first, because the bundles import workspace packages through their `dist/`. |

The stack sets no `env`, so synthesis needs no account, region or context lookup. The CLI still tries to find a default account from your local AWS credential chain; to keep a run fully offline, run it in a shell with no AWS credentials or profile (and `AWS_EC2_METADATA_DISABLED=true`). Since the owner's `aws login` (task 8.4) there is a `~/.aws/config`; task 10.1 kept synth offline by pointing `AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE` at files that do not exist, for that one command only. `cdk.json` turns off CLI telemetry, notices and version reporting.

Context values (`cdk.json`, or `-c key=value`, which arrives as a string):

| Key | Default | Rule |
|---|---|---|
| `afterimage:frontendOrigin` | `https://d3gqz5mr2cdh01.cloudfront.net` in `cdk.json`, the `SiteUrl` of the deployed distribution (since task 10.5; `http://localhost:3000` before) | One exact origin (scheme, host, optional port), HTTPS unless it is localhost, with no wildcard, path or trailing slash. A test checks that the `cdk.json` default is an exact HTTPS origin. Used for CORS and passed to the three route functions as `FRONTEND_ORIGIN`. `cdk.json` still holds the old `*.cloudfront.net` origin, so with the custom domain `cdk diff` and `cdk deploy` need all three of `-c afterimage:frontendOrigin=https://<domain>`, `-c afterimage:siteDomain=<domain>` and `-c afterimage:siteCertificateArn=<arn>`, or `cdk.json` must be updated first (see "Custom domain"). Without a domain, no `-c` is needed for it. A `-c afterimage:frontendOrigin=<origin>` with any other origin moves CORS and `FRONTEND_ORIGIN` away from the site, and `POST /cases` and every command from the site then get 403 `ORIGIN_NOT_ALLOWED` (see "Frontend hosting") |
| `afterimage:budgetUsd` | `5` in `cdk.json` | Monthly budget in USD, above 0 and at most 100, at most 2 decimal places (`lib/budget.ts`) |
| `afterimage:siteDomain` | none (unset) | Optional custom domain: one exact lowercase host name such as `afterimage.web.id`, no wildcard, scheme or path (`lib/site-domain.ts`). Set it together with `afterimage:siteCertificateArn`; setting only one fails synthesis. When set, `afterimage:frontendOrigin` must be exactly `https://<domain>` or the stack throws. See "Custom domain" |
| `afterimage:siteCertificateArn` | none (unset) | ARN of an existing ACM certificate in `us-east-1` for that domain (CloudFront requirement, whatever Region the stack uses). The stack imports it and never requests one |
| `afterimage:budgetEmail` | none, required | One plain address `local@host.tld`, passed with `-c` only. Never commit a real address; tests and docs use `owner@example.com`. Errors do not repeat the value |

## Files

- `bin/afterimage.ts`: the entry point. It calls `defineAfterimageApp` in `lib/app.ts`, which reads the context and builds the one stack `AfterimageDev`.
- `lib/afterimage-stack.ts`: all resources and IAM.
- `lib/budget.ts`: budget amount and email validation and the notification list. `lib/frontend-origin.ts`: origin validation. `lib/site-domain.ts`: custom domain and certificate validation. `lib/paths.ts`: finds `apps/lambdas/src`.
- `test/afterimage-stack.test.ts`: resource, CORS, IAM, log retention, budget, frontend hosting and custom domain tests, including the exact permission list of each role, the site bucket policy and the missing-email refusal.

## Resources

| Resource | Settings |
|---|---|
| `Customers` table (primary) | `pk` = `CASE#{caseId}`, `sk` = `SUBJECT#{subjectId}`, on demand, TTL attribute `expiresAt`, stream `NEW_AND_OLD_IMAGES` |
| `CustomerAnalytics` table (replica) | Same keys, on demand, TTL. Written only by the replica Lambda (conditional `PutItem`); the commands Lambda can only delete the item (analytics erase) |
| `Cases` table | Case state, revision, events, command log, restore journal. On demand, TTL |
| `CaseObjects` bucket | Versioning on, all public access blocked, SSE-S3, TLS-only bucket policy, owner-enforced object ownership. Keys `cases/{caseId}/exports/...` and `cases/{caseId}/snapshots/...` |
| HTTP API `CaseApi` | `POST /cases`, `GET /cases/{id}`, `POST /cases/{id}/commands`, one Lambda each, payload format 2.0 |
| Stage `$default` | Auto deploy, throttling 10 requests per second with bursts of 10 (see "Abuse limits and expiry"). No access logs, because the default formats record caller IP addresses (AWS-3) |
| 4 Lambda functions | Node.js 22, arm64, 256 MB. API routes time out after 10 s, the replica after 30 s. Each logs to its own log group with 7-day retention, removed with the stack. These four are the only log resources in the template: no LogRetention custom resource, and no role has `logs:CreateLogGroup`, so Lambda cannot create a `/aws/lambda/<name>` group of its own, which would have no retention (pinned by a test, task 8). Bundled with esbuild (`LAMBDA_BUNDLING`): minified, target `node22`, `@aws-sdk/*` external, so the functions use the AWS SDK v3 that ships with the runtime, not the version pinned in `packages/aws-adapters` |
| Stream mapping | Customers stream to the replica Lambda, `TRIM_HORIZON`, batch 10, 2 retries, bisect on error, records older than 1 hour skipped, `ReportBatchItemFailures` on (task 6) |
| `MonthlyCostBudget` (`AWS::Budgets::Budget`, task 8) | Monthly COST budget of `afterimage:budgetUsd` USD (default 5) for the whole account, credits not subtracted. Email alerts to `afterimage:budgetEmail` at 80% and 100% of actual cost and 100% of forecast cost. Notification only: no budget action, no SNS topic. Output `BudgetName` gives the generated name. Details in "Budget alarm" |
| `SiteBucket` (task 10.1) | Holds the Next.js static export `out/`. All public access blocked, SSE-S3, TLS-only bucket policy, owner-enforced object ownership, no versioning, no lifecycle rules, retained. The bucket policy allows only `s3:GetObject` for CloudFront from this distribution. Output `SiteBucketName`. Details in "Frontend hosting" |
| `SiteDistribution` (CloudFront, task 10.1) | Default behavior to `SiteBucket` through origin access control; `/cases` and `/cases/*` to `CaseApi` over HTTPS, uncached, forwarding only `Origin` and `Content-Type` (`ApiOriginRequestPolicy`). No logs. Outputs `SiteUrl` and `SiteDistributionId`. Details in "Frontend hosting" |

CORS: exactly the configured origin, methods `GET`, `POST`, `OPTIONS`, header `Content-Type`, `allowCredentials: true` while the frontend still sends credentials, max age 10 minutes. API Gateway answers preflight and adds the headers to Lambda responses; with CORS configured it ignores CORS headers from the integration ([Configure CORS for HTTP APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-cors.html)). The route Lambdas return none. They get the same origin as `FRONTEND_ORIGIN` and answer 403 `{"code":"ORIGIN_NOT_ALLOWED"}` to a request whose `Origin` header names another origin, as the local shell does. No cookies are set anywhere (ADR-0008).

Not included on purpose: Step Functions, SQS, SNS, Bedrock, Amplify, KMS keys, custom resources (so no `BucketDeployment` and no `autoDeleteObjects`), budget actions, CloudFront logs, WAF, a certificate request or DNS records (the custom domain is optional and imports an existing certificate), Lambda reserved concurrency (new accounts can have a concurrency limit of 10, and reserving it can fail the deploy). CloudWatch alarms on Lambda errors, throttles and duration (`docs/AWS-COST-AND-SAFETY.md`) are not in the stack yet: without SNS they could not notify anyone, so they need an owner decision.

## Abuse limits and expiry (task 7, AWS-3, AWS-7)

None of these uses visitor identity: no IP address, user agent or cookie is read or stored.

| Limit | Where | Value | Answer |
|---|---|---|---|
| Rate | Stage `$default` default route throttling (`API_THROTTLE`) | 10 requests per second, burst 10, for the whole API. HTTP API throttling is best-effort ([Throttle requests to your HTTP APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-throttling.html)), so the stage can pass more requests at once than the burst. The account's Lambda concurrency limit is 10, shared by the four functions, so above about 10 concurrent requests most answers are 503 from Lambda throttling, not 429. Probes of 60 concurrent `GET /cases/{unknown ID}` (task 9): with burst 20 (2026-12-01) 12 × 404, 0 × 429, 48 × 503; with burst 10 (2026-12-02) 10 × 404, 1 × 429, 49 × 503, and the GetCase metrics show 10 invocations and 49 throttles | API Gateway's own 429 when the stage throttles; 503 `{"message":"Service Unavailable"}` when Lambda throttles |
| Request size | Each route Lambda (`apps/lambdas/src/http.ts`) and the local handler. HTTP APIs have a fixed 10 MB payload limit and no lower setting | 16 KiB (`MAX_REQUEST_BODY_BYTES`), counted in UTF-8 bytes, or decoded bytes for a base64 body | 413 `{"code":"BODY_TOO_LARGE"}`. The contract does not name a status for this; 413 is the HTTP status for an oversized body |
| Active cases | Lease item on the Cases table (`packages/aws-adapters/src/active-cases.ts`). The create-case function gets `MAX_ACTIVE_CASES` | 100 (stack prop `maxActiveCases`, 1 to 2000) | 429 `{"code":"CASE_LIMIT_REACHED"}` on `POST /cases`, before any store write |
| Expiry | `expiresAt` TTL attribute on all three tables; reads check it | 1 hour after the last write of each item | 404 `{"code":"CASE_NOT_FOUND"}` on GET and commands |

Active-case cap design: one item, `pk` = `ACTIVE_CASES`, `sk` = `LEASES`, holds a `leases` map from the first 12 hex characters of the SHA-256 of each case ID to its lease expiry, plus a `version` number. A claim (before the seed) or refresh (before every case save) reads the item with `ConsistentRead: true`, drops expired leases, counts, and writes the whole item back with `version` one higher under `#version = :version` (or `attribute_not_exists(#pk)` for the first write). A writer that loses the race reads again, up to 5 times, then fails with `ACTIVE_CASES_CONTENDED`. A lease lasts 1 hour plus 60 seconds after its last claim or refresh, so it covers the case it counts; a case kept alive by commands keeps counting, and an expired case stops counting when its lease ends, even if TTL deletion lags. The item's own `expiresAt` is its latest lease. The item holds no case ID. The create-case role can read only this item's partition (`dynamodb:LeadingKeys` condition).

TTL scope: case-state, command-log and journal items get a new `expiresAt` on every write. The primary item gets one at seed and at restore, and each replica item at each replica write. A case kept alive by commands for more than an hour can therefore outlive its primary item; a read then reports what the store holds. S3 objects expire through the 1-day lifecycle rules below, because S3 lifecycle works in days.

## Route Lambdas (task 8.2; AWS-1 to AWS-4, AWS-7, AWS-8)

`apps/lambdas/src/create-case.ts`, `get-case.ts` and `post-command.ts` each build one handler per container through `route.ts`. The route logic is `createHandler` from `apps/api/src/handler.ts`, imported as `@afterimage/api/handler` (the only export of that package). Status codes, error codes, the envelope parser, `CaseService`, the `Verifier` and the log lines are therefore the same code as in the local shell. Tested against in-process fakes (`apps/lambdas/src/routes.test.ts`) and run on AWS in task 9 (`docs/BUILD_LOG.md`).

| Function | Role | Ports (AWS adapters) | Passed as unavailable |
|---|---|---|---|
| CreateCase | CreateCaseRole | active-case cap (claim, release), store writer (seed), case state (create) | store reader, journal |
| GetCase | GetCaseRole | case state (read) | store reader and writer, journal, active-case cap |
| Commands | CommandsRole | case state and restore journal, store writer (own role), store reader (assumed VerifierRole), active-case cap (refresh) | none |

An unavailable port throws `PORT_NOT_AVAILABLE` and is not on that route's code path. The wrapper requires all four ports, so the handler's in-memory defaults are never used on Lambda.

Per request:
- Order: size check (413 `BODY_TOO_LARGE`), config, then `routeKey`. A function serves only its own route; any other `routeKey` gets 404 `{"code":"NOT_FOUND"}` with no store call.
- The handler gets the route's method, a path built from the route template and the URL-encoded `pathParameters.id`, the `Origin` header and the body (decoded if base64). Nothing else from the event is read: no source IP, user agent, cookie or other header.
- The response keeps the handler's status, its `{ code }` or `CaseFile` body and its `content-type`, `cache-control: no-store` and `vary` headers. It drops `access-control-*` headers and has no `cookies` field.
- Anything the handler throws gives 500 `{"code":"INTERNAL_ERROR"}`, and the handler logs the error's short code (for example `ValidationException` or `ACTIVE_CASES_CONTENDED`). Store errors are still not mapped to specific statuses (VERIFY-6). The local Fastify shell answers the same errors with Fastify's default 500 body.
- Config is read once per container. A missing or invalid `FRONTEND_ORIGIN`, table name, bucket name, `VERIFIER_ROLE_ARN` or `MAX_ACTIVE_CASES` makes every request answer 500 `{"code":"CONFIG_INVALID"}` before any AWS call. The log line names the variable (`INVALID_CASES_TABLE`), never its value.
- Logs: one JSON line per request on stdout with `method`, `route`, `status`, `code`, `command` and `case` (the first 12 hex characters of the SHA-256 of the case ID), as in the local shell.

The tests run the real AWS SDK v3 clients against an in-process HTTP fake of DynamoDB, S3 and STS (`apps/lambdas/src/testing/fake-aws.ts`). Each function signs with its own fake key, the verifier's key exists only as the fake `AssumeRole` answer, and every request is checked against a hand copy of the role table below; a request outside it gets an access-denied error. The full demo (create, get, erase-primary, scan, restore, inspect, with the replica Lambda fed from the fake Customers stream) makes no request outside that table, and every evidence read is signed by VerifierRole. No IAM permission was added for task 8.2.

The bundles (34.5 KB create, 26.7 KB get, 39.2 KB commands, minified) contain no Fastify code. They do contain the local shell's in-memory fakes, because `handler.ts` imports them for its defaults; the Lambdas never construct them.

What the sandbox showed in task 9 (`docs/BUILD_LOG.md`, part A of 2026-12-01 and part B of 2026-12-02):
- Payload format 2.0: real events and responses work with the handlers as the tests assume; all three routes served the evaluation, from a script and from the frontend in a browser.
- CORS: API Gateway added `Access-Control-Allow-Origin` (the exact origin) and `Access-Control-Allow-Credentials: true` to every answer from the allowed origin: 201, 200, 404, 409, 413 and 422 from the Lambdas, and the 503 that Lambda throttling produces. No answer had `Set-Cookie`. A Lambda 500 was not observed.
- Cold start of the commands function: Init Duration 320.4 ms, then 997.1 ms for the first command, against the 10 s timeout.
- A full scan took 246 to 714 ms of Lambda time; restores 339 and 409 ms.
- S3 under the real policies: a read of an erased export is 404 `NoSuchKey` without a delete marker and a read of a deleted backup version is `NoSuchVersion`; both read as absent, not 403.
- The Node.js 22 runtime's AWS SDK v3 includes the `lib-dynamodb` package: no import or runtime error in the Lambda logs.

## IAM roles (AWS-6)

No Allow statement uses a wildcard action. No role has an AWS managed policy. The tests in `test/afterimage-stack.test.ts` hold the exact list below, so any permission change in tasks 4 to 8 shows up as a test change in review. No role has `dynamodb:UpdateItem`: task 8.3 removed it from `CreateCaseRole` and `CommandsRole`, where no code used it, and a test checks that no Allow statement in the template grants it.

| Role | Used by | Allowed actions |
|---|---|---|
| `CreateCaseRole` | `POST /cases` (writer: seed) | `dynamodb:PutItem` on Customers. `dynamodb:PutItem` on Cases. `dynamodb:GetItem` on Cases only where the partition key is `ACTIVE_CASES` (task 7: the active-case lease item; `ForAllValues:StringEquals` on `dynamodb:LeadingKeys`). `s3:PutObject` on `cases/*/exports/*` and `cases/*/snapshots/*`. Logs |
| `GetCaseRole` | `GET /cases/{id}` (read only) | `dynamodb:GetItem` on Cases. Logs |
| `CommandsRole` | `POST /cases/{id}/commands` (writer: erase and restore) | `dynamodb:GetItem`, `PutItem` on Cases. `dynamodb:DeleteItem`, `PutItem` on Customers. `dynamodb:DeleteItem` on CustomerAnalytics. `s3:DeleteObject`, `s3:DeleteObjectVersion` on `cases/*/exports/*`. `s3:GetObjectVersion`, `s3:DeleteObjectVersion` on `cases/*/snapshots/*`. `sts:AssumeRole` on VerifierRole. Logs |
| `VerifierRole` | Assumed by `CommandsRole` for every evidence read (read only) | `dynamodb:GetItem` on Customers and CustomerAnalytics. `s3:GetObject`, `s3:GetObjectVersion` on `cases/*`. `s3:ListBucket`, `s3:ListBucketVersions` on the bucket if `s3:prefix` matches `cases/*` |
| `ReplicaRole` | Stream Lambda | `dynamodb:DescribeStream`, `GetRecords`, `GetShardIterator` on the Customers stream. `dynamodb:ListStreams` on `Customers/stream/*`. `dynamodb:PutItem` on CustomerAnalytics (task 6 removed `DeleteItem`: a REMOVE is written as a tombstone). Logs |

"Logs" means `logs:CreateLogStream` and `logs:PutLogEvents` on that function's own log group.

Task 10.1 added no role, role permission or Lambda permission. Its one new Allow is in the site bucket's resource policy: `s3:GetObject` on `SiteBucket/*` for the service principal `cloudfront.amazonaws.com`, only when `AWS:SourceArn` is this distribution (see "Frontend hosting").

Verifier separation: the commands Lambda is the only writer of erasures and restores. Its own role has no `GetItem` on customer stores and no `s3:GetObject`. For evidence reads (scan, inspect, restore preconditions and the verifying read) it must assume `VerifierRole`, which can only read. `GetObjectVersion` on snapshots stays with the writer because the restore import reads the named snapshot version before it writes the primary record. In `packages/aws-adapters`, `createAwsStoreReader` builds the reader's DynamoDB and S3 clients with credentials from STS `AssumeRole` on `VERIFIER_ROLE_ARN` (15-minute session, fixed session name `afterimage-verifier`), and `createAwsStoreWriter` builds separate clients with the Lambda's own role.

How the adapters use these permissions (task 4, not yet run on AWS):

| Store | Writer (Lambda role) | Reader (VerifierRole) |
|---|---|---|
| primary | Seed: `PutItem` with `attribute_not_exists(pk)` and `expiresAt`. Erase: `DeleteItem`. Restore import: `PutItem` with `attribute_not_exists(pk)` | `GetItem`, `ConsistentRead: true` |
| analytics | Erase: `DeleteItem`. No seed write: the replica Lambda copies the primary item from the stream (task 6, below) | `GetItem`, `ConsistentRead: true`. An exact replica tombstone reads as `ABSENT` |
| export | Seed: `PutObject`, keeps the returned `VersionId`. Erase: `DeleteObject` with that `VersionId` (permanent, no delete marker) | `GetObject` of the current version. A 404 is `ABSENT` only without `x-amz-delete-marker: true`; a delete marker is `UNKNOWN` |
| backup | Seed: `PutObject`, keeps the returned `VersionId`; no `VersionId` fails the seed. Erase: `DeleteObject` with that `VersionId`. Restore import: `GetObject` with that `VersionId` | `GetObject` with the seeded `VersionId`. `NoSuchVersion` is `ABSENT` |

The seeded `VersionId`s and the record tag (the `SeedRecord`) are kept by the server with the case, in the Cases table `STATE` item (task 5). They never come from a request.

How the case-state store uses the Cases table (task 5, `packages/aws-adapters/src/case-state.ts`, tested against fakes only, not yet run on AWS). It signs with the calling Lambda's own role and uses only `GetItem` and `PutItem`, which all three API roles have as needed: `GetCaseRole` only reads, `CreateCaseRole` only writes the new case, `CommandsRole` does both. No `Query`, `UpdateItem` or `TransactWriteItems` is used, and since task 8.3 no role is allowed `UpdateItem`.

| Item (`pk` = `CASE#{caseId}`) | Contents | Write condition |
|---|---|---|
| `sk` = `STATE` | `revision`, `file` (CaseFile JSON), `seed`, `lastCommandId`, `lastFingerprint` | create: `attribute_not_exists(#pk)`. Save: `#revision = :expected AND #expiresAt > :now` |
| `sk` = `COMMAND#{commandId}` | `fingerprint`, `response` (CaseFile JSON) of a command that a later command replaced as `lastCommand` | `attribute_not_exists(#pk)` (first entry stays) |
| `sk` = `RESTORE#{commandId}` | Restore journal: `phase`, `snapshotRef`, `writtenAt` | none |
| `pk` = `ACTIVE_CASES`, `sk` = `LEASES` (task 7, one item for the whole table) | `leases` (12-hex case hash to lease expiry), `version` | first write: `attribute_not_exists(#pk)`. Later: `#version = :version` |

Every case item has `expiresAt` 1 hour after its write; the lease item's `expiresAt` is its latest lease. Reads use `ConsistentRead: true` and treat an item past `expiresAt` as absent, because TTL deletion is lazy. Items above an estimated 350 KB are refused before the call (`CASE_STATE_TOO_LARGE`).

## Analytics replica (task 6, AWS-5)

`apps/lambdas/src/replica.ts` calls `createAwsReplica` (`packages/aws-adapters/src/replica.ts`). Tested against a fake table and the real SDK client with a fake HTTP handler only, not on AWS.

- Each record, in stream order, is one `PutItem` on `ANALYTICS_TABLE` with the same `pk` and `sk`. INSERT and MODIFY write the new image as delivered (AttributeValue form, no number conversion) plus `replicaSeq` and the replica's own `expiresAt`. REMOVE writes a tombstone: `pk`, `sk`, `replicaSeq`, `replicaRemoved: true`, `expiresAt`, and nothing else.
- Every put has `attribute_not_exists(#seq) OR #seq < :seq`. A redelivered record (same sequence number) or an older record after a newer one fails the condition, which counts as a successful no-op. Because a REMOVE keeps the guard in its tombstone, an older INSERT replayed by a retried batch cannot bring the copy back. A restore import is a newer INSERT, so the copy reappears.
- `replicaSeq` is the stream sequence number zero-padded to 40 digits, stored as a string. Sequence numbers have 21 to 40 digits: past `Number.MAX_SAFE_INTEGER`, and longer than the 38 significant digits a DynamoDB number keeps. DynamoDB compares strings byte by byte, which for equal-length digit strings is numeric order.
- Every replica item, tombstones included, expires 1 hour after its write. The mapping drops records older than 1 hour, so a tombstone outlives every older record that could still be delivered.
- Records that are malformed, use another key layout or another subject are skipped with a short log code (a retry cannot fix them; the verifier reads analytics directly either way). Any other write error stops the batch and returns that record's sequence number in `batchItemFailures`, so Lambda retries from it in order. An event without a record list throws.
- The reader (`VerifierRole`) treats an exact tombstone in analytics as `ABSENT`; anything else at that key that lacks the record is `UNKNOWN RECORD_MISMATCH`.
- Logs: one JSON line per record with a short code, the event name and the first 12 hex characters of the SHA-256 of the case ID. No case ID, record attribute, sequence number or error message.

Limits to know:
- While a tombstone lives (up to 1 hour, longer until TTL deletion runs), its key names the case and the fictional subject ID `CUS-0713`, though no record attribute. The analytics finding `clear` means no attribute of the record is stored, not that no key mentions the subject.
- The commands Lambda's analytics erase is an unconditional `DeleteItem`, which removes the guard too. A stream record that is still in flight (for example the seed INSERT, if the replica lags) can then write the copy again after the erase. The verifier would read that copy as present.
- On AWS, erasing the primary record also makes the replica write a tombstone, so a scan after the stream catches up reads analytics as absent even without an analytics erase. The in-memory shell does not model the stream.
- Ordering relies on DynamoDB Streams delivering the records of one item in modification order with rising sequence numbers, and on Lambda processing one shard at a time (`ParallelizationFactor` 1). Check on a sandbox in task 9.

Wildcards that remain, all in resources or Deny statements:
- Object ARNs under `cases/*`, as the per-case key layout requires.
- `Customers/stream/*` for `ListStreams`, the form the DynamoDB documentation uses.
- Log group ARNs end in `:*` (CloudFormation's `Arn` attribute of a log group covers its streams).
- The Lambda invoke permissions for API Gateway use `execute-api` source ARNs with `*` for stage and method, scoped to this API.
- Both bucket policies (case bucket and site bucket) deny `s3:*` when `aws:SecureTransport` is false. That is the only wildcard action, and it only restricts.
- The site bucket's CloudFront Allow covers `SiteBucket/*`, every object of the static export.

To check on a real sandbox in task 9: whether `s3:ListBucket` with the `s3:prefix` condition is enough for S3 to answer 404 instead of 403 for a missing key. If it is not, a missing export or backup read comes back as 403 and the verifier must report `unreachable`, never `clear`. Then the owner can decide whether to drop the condition (the bucket holds only `cases/` keys).

## Budget alarm (task 8, AWS-9)

`lib/afterimage-stack.ts` creates one `AWS::Budgets::Budget` (`aws_budgets.CfnBudget`, part of `aws-cdk-lib`, no new dependency). Since the `AfterimageDev` deploy (spec 06 task 8.4 step 4, `docs/BUILD_LOG.md`) it exists in the sandbox account as part of that stack.

| Setting | Value | Why |
|---|---|---|
| Type, period | `COST`, `MONTHLY`, no `TimePeriod` | Recurs every month from the start of the current month |
| Amount | `afterimage:budgetUsd`, default 5 USD, accepted range above 0 to 100 | A one-visitor synthetic demo should stay far below this. The bound stops a typo such as 500 |
| Notifications | `ACTUAL` above 80%, `ACTUAL` above 100%, `FORECASTED` above 100%, all `PERCENTAGE` | Early warning, the limit itself, and a warning before the month ends |
| Subscribers | One `EMAIL` subscriber per notification, the `afterimage:budgetEmail` address | Email needs no SNS topic, which the stack tests forbid |
| Cost types | `IncludeCredit: false`, other cost types at their defaults | Credits (for example hackathon credits) would otherwise offset the cost, and no alert would fire until they run out |
| Scope | No cost filter: the whole account | See "Scope" below |
| Name | None set; AWS Budgets generates one, shown in the `BudgetName` output | Changing a notification replaces the budget, and a fixed name would make that replacement fail on a duplicate name |
| Tags | `project=afterimage`, `data=synthetic` (stack tags) | Finding the budget in the console |
| Removal | Deleted with the stack | |

Missing email (decision for task 8): synthesis fails with `Invalid budget alert email: missing. Pass -c afterimage:budgetEmail=<your address> ...` and exit code 1. `cdk deploy` synthesizes first, so a deploy without an alert address is not possible, and there is no opt-out. Nothing in `cdk.json` or `package.json` holds an address; a test checks that `cdk.json` contains no `@`. The offline synth and the tests pass the fictional `owner@example.com` explicitly. Synth then prints a warning (`afterimage:budgetEmailReserved`), because example.com, example.net, example.org and the `.example`, `.test`, `.invalid` and `.localhost` names are reserved and receive no mail (RFC 2606, RFC 6761). A deploy must use a real address.

The address is in the synthesized template (three times, once per notification) and therefore in `cdk.out/` (gitignored), in the CDK assets (staging) bucket of the account, where the change-set `cdk diff` after bootstrap and the deploy uploaded the template (spec 06 task 8.4 steps 3 and 4, `docs/BUILD_LOG.md`), and in the deployed `AfterimageDev` CloudFormation stack (its template and the budget's notification subscribers). It is the owner's own alert address, not visitor data.

What the AWS documentation says (checked 2026-11-30):

- Price: monitoring budgets and receiving their notifications is free of charge; only action-enabled budgets cost money after the first two ([AWS Budgets pricing](https://aws.amazon.com/aws-cost-management/aws-budgets/pricing/)). This budget has no action.
- Limits: each notification can have one SNS subscriber and up to 10 email subscribers. The [resource page](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-budgets-budget.html) says a budget can have up to five notifications; the [Notification page](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-budgets-budget-notification.html) says ten. This stack uses three, within both. `NotificationsWithSubscribers` and `BudgetName` changes require replacement.
- Region: the resource pages name no required Region. The Budgets API has one global endpoint, `budgets.amazonaws.com` ([endpoints](https://docs.aws.amazon.com/general/latest/gr/billing.html)), and a budget ARN has no Region part, `arn:aws:budgets::AccountId:budget/budgetName` ([BudgetData](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-budgets-budget-budgetdata.html)). CloudFormation resource support still differs by Region ([resource specification](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/cfn-resource-specification.html)). On 2026-11-30 the published specifications (version 273.0.0) listed `AWS::Budgets::Budget` for us-east-1, us-west-2, eu-west-1 and ap-southeast-1, and did **not** list it, or any `AWS::Budgets::` type, for ap-southeast-3 (Jakarta). A deploy to a Region without the type would fail. Before a deploy, check the specification of the chosen Region, or use one of the four above. Other Regions were not checked.
- Timing: AWS Budgets updates up to three times a day, and a charge can arrive after the threshold was crossed ([Managing your costs with AWS Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html)). An ACTUAL alert is sent once per budget period. Forecast alerts need about 5 weeks of usage data, so in a new account the FORECASTED alert stays silent at first ([Best practices](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-best-practices.html)). A budget only notifies; it does not stop spend.
- Cost types: `IncludeCredit` defaults to `true` ([CostTypes](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-budgets-budget-costtypes.html)), hence the explicit `false`.

Scope: budgets work on billing data, and user-defined tags only appear in billing data after they are activated as cost allocation tags in the Billing and Cost Management console, which can take up to 24 hours after the tags appear plus up to 24 hours to activate ([Activating cost allocation tags](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/activating-tags.html)). That is account-level setup outside this stack, so the budget has no filter and tracks **all** cost of the account it is deployed to, not only this stack. Deploy to a sandbox account with nothing else in it, so the alerts are about this demo.

## Frontend hosting (task 10.1, AWS-11)

Template-tested in `test/afterimage-stack.test.ts` ("frontend hosting") and deployed in task 10.2, with the site uploaded (`docs/BUILD_LOG.md`, task 10.2 gates 2 and 3). Task 10.3 checked it in a browser on 2026-12-02 and 2026-12-03 (`docs/BUILD_LOG.md`). The site is hosted on AWS only, and its URL is the judge URL.

One address, `https://<id>.cloudfront.net` (output `SiteUrl`):

| Path | Origin | Settings |
|---|---|---|
| Default | `SiteBucket` through origin access control (OAC) | `GET` and `HEAD` only, HTTP redirected to HTTPS, managed `CachingOptimized` cache policy, no origin request policy, default root object `index.html` |
| `/cases` and `/cases/*` | The HTTP API's own host name (taken from its `ApiEndpoint` attribute), HTTPS only, TLS 1.2 | All methods, HTTP redirected to HTTPS, managed `CachingDisabled` cache policy (`4135ea2d-6df8-44a3-9df3-4b5a84be39ad`), origin request policy `ApiOriginRequestPolicy`. The `$default` stage has no path prefix, so `/cases/{id}/commands` reaches the same route as on the direct `ApiUrl` |

Resources, all in `AfterimageDev`:
- `SiteBucket`: see the "Resources" table. The bucket policy has the TLS deny and one Allow: `s3:GetObject` on `SiteBucket/*` for `cloudfront.amazonaws.com` when `AWS:SourceArn` is `arn:<partition>:cloudfront::<account>:distribution/<this distribution>`. CDK's `S3BucketOrigin.withOriginAccessControl` writes that statement (its default access level, `READ`). There is no `s3:ListBucket`, so S3 answers 403, not 404, for a key that is not in the bucket.
- Origin access control: origin type `s3`, signing `always`, protocol `sigv4`. No legacy origin access identity.
- `ApiOriginRequestPolicy`: headers `Origin` and `Content-Type` only, no cookies, no query strings. The viewer's `Host` is not forwarded; CloudFront sets `Host` to the API's host name, which API Gateway needs.
- `SiteDistribution`: price class `PriceClass_200`, HTTP/2, IPv6 on, the default `*.cloudfront.net` certificate unless a custom domain is set (see "Custom domain"). No Route 53 record, WAF, CloudFront function, Lambda@Edge, custom error response, standard log or real-time log.
- Outputs: `SiteUrl` (`https://` plus the custom domain when one is set, otherwise the distribution domain, with no trailing slash, which is the exact form `afterimage:frontendOrigin` accepts), `SiteBucketName`, `SiteDistributionId`.
- No new Lambda, Lambda permission or IAM role (see "IAM roles"). No custom resource: the stack tests fail on any `Custom::` or `AWS::CloudFormation::CustomResource` type.

Left out on purpose:
- CloudFront logs: standard and real-time logs record viewer IP addresses (AWS-3).
- Custom error responses: they apply to every behavior, so a 404 page would replace the API's JSON `{"code":"CASE_NOT_FOUND"}`, which the frontend shows as "This case has expired". A path that is not in the bucket therefore answers S3's XML `AccessDenied` with status 403.
- `BucketDeployment` and `autoDeleteObjects`: both add a custom-resource Lambda. The owner uploads the build by hand (below) and empties the bucket by hand at teardown.

What reaches the API through CloudFront: `Origin` and `Content-Type` from the viewer. CloudFront sets `Host`, replaces `User-Agent` with `Amazon CloudFront`, removes `Cookie`, and adds headers of its own, among them `X-Forwarded-For` with the viewer's IP address ([Request and response behavior for custom origins](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RequestAndResponseBehaviorCustomOrigin.html)). The route Lambdas read only the method, path, `Origin` header and body (see "Route Lambdas"), and the stage writes no access logs, so the address is not stored.

Why the origin still matters on one address: under the Fetch standard, browsers send `Origin` on a same-origin `POST` (not on a same-origin `GET`); task 10.3 checks this in a real browser. The route Lambdas answer 403 `ORIGIN_NOT_ALLOWED` when `Origin` names another origin than `FRONTEND_ORIGIN`, and allow a request with no `Origin`. So `POST /cases` and every command from the site fail until the API allows the site's own origin. The distribution depends on the API, so the API cannot take the site's domain from the distribution in the same deploy without a cycle. Two deploys solve this without an SSM parameter or a custom resource.

### Publish (task 10.2; every step only after the owner approves)

Long commands: Kiro's command tool can return early, showing only `^C` and exit code -1, while the command keeps running (task 10.2 gate 3, `docs/BUILD_LOG.md`). So long AWS and CDK commands (`cdk diff`, `cdk deploy`, `aws s3 sync`, `aws cloudfront create-invalidation`) write their output to a file in `backend/tmp/` (gitignored), masked for the budget address and the account ID before it is written, and the file is deleted after review. After an early return, wait for the file with local process checks only, and never repeat the command.

1. From `backend/infra/`: `cdk diff`, stop for review, then `cdk deploy` with the origin the stack had then (`http://localhost:3000`, passed explicitly; it was also the `cdk.json` default until task 10.5). In another account, pass the origin explicitly as below, because the `cdk.json` default now names this distribution's domain. This creates the site bucket, OAC, origin request policy and distribution, and prints `SiteUrl`, `SiteBucketName` and `SiteDistributionId`. CORS and `FRONTEND_ORIGIN` do not change in this deploy.

   ```sh
   npx cdk diff AfterimageDev -c afterimage:budgetEmail=<owner-address> -c afterimage:frontendOrigin=http://localhost:3000
   npx cdk deploy AfterimageDev -c afterimage:budgetEmail=<owner-address> -c afterimage:frontendOrigin=http://localhost:3000
   ```

2. From the repository root (not `backend/`), build the static export with the site's own URL as the API base, so every case request is same-origin. `next.config.mjs` sets `output: 'export'`, so the build writes `out/`. `NEXT_PUBLIC_*` values are fixed at build time: a build without the variable runs in demo mode, so rebuild whenever `SiteUrl` changes.

   ```sh
   NEXT_PUBLIC_AFTERIMAGE_API_BASE=<SiteUrl> npm run build
   ```

   ```powershell
   $env:NEXT_PUBLIC_AFTERIMAGE_API_BASE = "<SiteUrl>"
   npm run build
   Remove-Item Env:NEXT_PUBLIC_AFTERIMAGE_API_BASE
   ```

3. From `backend/infra/`: a second `cdk diff` with the site origin. It should show only `CorsConfiguration.AllowOrigins` of `CaseApi` and `FRONTEND_ORIGIN` of the three route functions. Stop for review, then deploy. Task 10.2 passed the origin with `-c` as below. Since task 10.5 `cdk.json` holds this distribution's `SiteUrl`, so the flag is optional for it; for a new distribution, put its `SiteUrl` in `cdk.json` instead.

   ```sh
   npx cdk diff AfterimageDev -c afterimage:budgetEmail=<owner-address> -c afterimage:frontendOrigin=<SiteUrl>
   npx cdk deploy AfterimageDev -c afterimage:budgetEmail=<owner-address> -c afterimage:frontendOrigin=<SiteUrl>
   ```

4. From the repository root, with the owner's IAM user: upload the build and clear CloudFront's copies. `--delete` removes files of an older build from the bucket. The default behavior's `CachingOptimized` policy keeps an object without `Cache-Control` for up to 24 hours, so the invalidation is needed after every upload.

   ```sh
   aws s3 sync out/ s3://<SiteBucketName>/ --delete
   aws cloudfront create-invalidation --distribution-id <SiteDistributionId> --paths "/*"
   ```

After step 3:
- `http://localhost:3000` can no longer call the deployed API. Local frontend work uses the Fastify shell (`apps/api`).
- Since task 10.5, `cdk.json` sets `afterimage:frontendOrigin` to `https://d3gqz5mr2cdh01.cloudfront.net`, the `SiteUrl`, so later `cdk diff` and `cdk deploy` runs keep the site origin without `-c afterimage:frontendOrigin`. A `cdk diff` without the flag showed no differences against the deployed stack on 2026-12-02 (task 10.5, `docs/BUILD_LOG.md`). A `-c` with any other origin, `http://localhost:3000` included, moves CORS and `FRONTEND_ORIGIN` away from the site.

Not known until task 10.3: whether the site shows the Connected label and completes erase, scan and restore through CloudFront, and whether a foreign origin gets 403 through CloudFront. For the cost, task 10.4 recorded the owner's Cost Explorer export, with 0 USD for every listed service, and its limits (see "Cost"). No cost estimate has been made.

## Custom domain (optional, AWS-11)

Code and template tests: `lib/site-domain.ts`, `lib/afterimage-stack.ts`, `test/afterimage-stack.test.ts`. The owner reports that `https://afterimage.web.id` was deployed on 2026-12-04 (`docs/BUILD_LOG.md`, entry of that date); no agent re-checked it.

- **Inputs:** `afterimage:siteDomain` and `afterimage:siteCertificateArn` (see the context table). Both come from CDK context, never from a client. Neither or both must be set. The domain is one lowercase host name, the certificate an ACM ARN in `us-east-1`.
- **What the stack does:** adds the domain as an alias on `SiteDistribution`, imports the certificate by ARN, sets the minimum viewer protocol to TLS 1.2 (2021 policy) and shows the domain in `SiteUrl`. It requests no certificate and creates no DNS record.
- **Origin rule:** `afterimage:frontendOrigin` must equal `https://<domain>`. CORS and `FRONTEND_ORIGIN` then match the address visitors use, and the route Lambdas keep answering 403 `ORIGIN_NOT_ALLOWED` for any other origin.
- **Outside the stack (owner steps):** request and validate the certificate in ACM `us-east-1`, and point DNS at the distribution. For a bare root domain, a CNAME is not allowed at some DNS hosts; an ALIAS or ANAME record, or Route 53 (a new paid service, needs the owner's approval), is required.
- **Deploy keys:** run from `backend/infra` after `npm run build` in `backend/`, and add `-c afterimage:siteDomain=<domain> -c afterimage:siteCertificateArn=<arn> -c afterimage:frontendOrigin=https://<domain>` to every `cdk diff` and `cdk deploy`, or write the three values into `cdk.json`. A deploy without them moves CORS back to the old origin and removes the alias.
- **Frontend build:** `NEXT_PUBLIC_AFTERIMAGE_API_BASE` is fixed at build time. Rebuild with it set to `https://<domain>`, upload `out/` and invalidate CloudFront (see "Publish"). A build made for the old `*.cloudfront.net` address fails with "Failed to fetch" on the domain because CORS blocks the cross-origin call.
## Deploy (owner approval required)

**Steps 1 to 4 are done.** The owner signed in (step 1), Kiro ran `cdk diff` (step 2) and, after approval, `cdk bootstrap` (step 3), followed by a second `cdk diff` that created a change set. After a second approval, Kiro ran a guard `cdk diff` that matched the reviewed one and then `cdk deploy` (step 4); `AfterimageDev` is `CREATE_COMPLETE` in the sandbox account. No request has been sent to the deployed API yet (task 9). Each step is recorded in `docs/BUILD_LOG.md` (spec 06 task 8.4). The commands are listed so the owner can review them. Run them only after explicit approval, with credentials for the sandbox account (AWS-9). The route Lambdas are wired to the adapters (task 8.2), but they have run only against in-process fakes. Whether they serve cases on AWS is first known after a deploy (task 9; see "Route Lambdas" for what only a sandbox can show). No cost estimate has been made for this stack.

Target (owner decision): a new, empty AWS account used only for Afterimage, in Region `ap-southeast-1` (Singapore). Jakarta (`ap-southeast-3`) is not used because its CloudFormation resource specification does not list `AWS::Budgets::Budget` (see "Budget alarm"). The deploy is spec 06 task 8.4. Its two code prerequisites are in place, tested against fakes and synth only: task 8.2 (route Lambdas connected to the store adapters) and task 8.3 (unused `dynamodb:UpdateItem` removed from `CreateCaseRole` and `CommandsRole`).

Order (owner decision). Record each step in `docs/BUILD_LOG.md`, with no account ID or address:

1. The owner signs in to the Afterimage account with `aws login` and sets the Region of the shell to `ap-southeast-1`.
2. Kiro runs `cdk diff` and stops. The owner reviews every change, IAM included.
3. Only after the owner approves: Kiro runs `cdk bootstrap`.
4. Only after the owner approves again: Kiro runs `cdk deploy`.

From `backend/`:

```sh
npm ci
npm run build                     # the Lambda bundles import workspace packages through dist/
cd infra
# 1. Owner: sign in to the new Afterimage-only account and pin the Region for this shell.
aws login
export AWS_REGION=ap-southeast-1  # PowerShell: $env:AWS_REGION = "ap-southeast-1"
# 2. Review every change, IAM included. Stop here until the owner approves.
npx cdk diff AfterimageDev -c afterimage:budgetEmail=<owner-address>
# 3. Only after approval. Once per account and Region. Creates the CDKToolkit stack: an S3 assets bucket, an ECR repository and IAM roles.
npx cdk bootstrap aws://<SANDBOX_ACCOUNT_ID>/ap-southeast-1
# 4. Only after a second approval. Keep the default IAM approval prompt (do not pass --require-approval never).
#    From a shell without a TTY the IAM prompt cannot be answered: the CLI stops with TtyNotAttached and deploys nothing.
#    For task 8.4 the owner approved --require-approval never, after a guard cdk diff matched the reviewed one.
npx cdk deploy AfterimageDev -c afterimage:budgetEmail=<owner-address>
```

- Add `-c afterimage:budgetUsd=<amount>` to change the budget from 5 USD.
- The origin comes from `cdk.json`, which since task 10.5 holds the site URL `https://d3gqz5mr2cdh01.cloudfront.net`. Task 8.4 ran before the site existed and passed `-c afterimage:frontendOrigin=http://localhost:3000`. Add `-c afterimage:frontendOrigin=<origin>` only to change the origin; any other origin moves CORS and `FRONTEND_ORIGIN` away from the site (see "Frontend hosting").
- The stack has no `env`, so the account and Region come from the credentials and `AWS_REGION` of that shell. Before step 2, the owner checks that the credentials belong to the new Afterimage account (`aws sts get-caller-identity`) and that `AWS_REGION` is `ap-southeast-1`. If either is wrong, stop. Do not record the account ID.
- `aws login`: the CDK guide does not mention it. It says the CDK CLI follows the AWS CLI's configuration and credential precedence ([Configure security credentials](https://docs.aws.amazon.com/cdk/v2/guide/configure-access.html)). The [SDK reference](https://docs.aws.amazon.com/sdkref/latest/guide/feature-login-credentials.html) lists the AWS SDK for JavaScript 3.x among the SDKs that read `aws login` credentials; the CDK guide does not say which SDK its CLI uses. Observed (entry "task 8.4 step 1 (retry)" in `docs/BUILD_LOG.md`): CDK CLI 2.1149.0 read the `aws login` session of the default profile. If a different CLI version does not, stop and ask the owner.
- Bootstrap resources are described in [AWS CDK bootstrapping](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping.html). The bootstrap stack is not removed by `cdk destroy`.
- After a deploy, record the result in `docs/BUILD_LOG.md` (task 9), with no account ID or address.

What the AWS CDK v2 guide says about this order (checked 2026-11-30):

- `cdk diff` before `cdk bootstrap`: the guide does not say what `cdk diff` does in an environment that has not been bootstrapped. The observed behavior is at the end of this bullet. What the guide does say: the default `--method auto` creates a CloudFormation change set with the deploy role and, if the change set cannot be created (for example because of missing permissions), falls back to a template-only diff; `--method template` compares templates and uses the lookup role ([cdk diff](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-diff.html)). Both roles are created by bootstrapping ([IAM roles created during bootstrapping](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html#bootstrapping-env-roles)), so before step 3 neither exists. The guide names no fallback to the caller's own credentials when the lookup role is missing. The example output on the `cdk diff` page shows assets being built and published before the change set is created; the guide does not say whether that upload is tried before bootstrap. If step 2 fails, record the error in `docs/BUILD_LOG.md` and stop. The owner then decides whether to review the offline synth template `cdk.out/AfterimageDev.template.json` instead. Observed with CDK CLI 2.1149.0, not stated in the guide (entries "task 8.4 step 1 (retry)" and "task 8.4 step 3" in `docs/BUILD_LOG.md`): before bootstrap, the CLI could not assume the lookup and deploy roles, proceeded with the default credentials and fell back to a template-only diff, with no asset published. After bootstrap, the default method created a real change set with the bootstrap roles. For a stack that does not exist yet, that run uploaded the synthesized template to the staging bucket (no Lambda code asset), created a change set and deleted it again, which left an `AfterimageDev` entry in `DELETE_COMPLETE` in `list-stacks`. That CloudFormation first creates an empty `AfterimageDev` stack in `REVIEW_IN_PROGRESS` for the change set, and that the CLI deletes this empty stack with the change set, was read in the installed CLI source (`node_modules/aws-cdk/lib/index.js`); only the `DELETE_COMPLETE` entry was seen in the account.
- A deploy into an environment that has not been bootstrapped fails with an error that the SSM parameter `/cdk-bootstrap/hnb659fds/version` was not found ([When to bootstrap your environment](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html#bootstrapping-env-when)). That is why step 3 comes before step 4.
- The bootstrap stack is not in the diff. `cdk diff` takes "the construct ID of the CDK stack from your app" and compares the app's stacks with deployed stacks ([cdk diff](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-diff.html)). The bootstrap stack `CDKToolkit` is not part of this app: `cdk bootstrap` deploys it from a separate template that the CDK team manages ([AWS CDK bootstrapping](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping.html)). So `cdk diff AfterimageDev` does not show the bootstrap roles (`CloudFormationExecutionRole`, `DeploymentActionRole`, `FilePublishingRole`, `ImagePublishingRole`, `LookupRole`). The guide does not say this in one sentence; it follows from those two pages.
- To review the bootstrap template, `cdk bootstrap --show-template` prints it to standard output instead of bootstrapping ([cdk bootstrap](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-bootstrap.html)). On Windows the guide uses PowerShell to keep the encoding: `powershell "cdk bootstrap --show-template | Out-File -encoding utf8 bootstrap-template.yaml"` ([Bootstrap your environment](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html)); here, use `npx cdk`. The guide does not say whether `--show-template` needs credentials. Showing this template in step 2 lets the owner review both stacks before approving step 3.
- By default the bootstrap stack's CloudFormation execution role has the `AdministratorAccess` managed policy (`--cloudformation-execution-policies`, [cdk bootstrap](https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-bootstrap.html)), and the identity that runs bootstrap needs at least `cloudformation:*`, `ecr:*`, `ssm:*`, `s3:*` and `iam:*` ([Permissions to use when bootstrapping](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html#bootstrapping-env-permissions)). These are bootstrap permissions, separate from the Lambda roles in "IAM roles" above.
- The guide does not say whether `cdk bootstrap` synthesizes the app when it runs inside a CDK project directory. If step 3 stops with the missing-email error, rerun it with `-c afterimage:budgetEmail=<owner-address>`.

## Teardown (task 10.4)

**Nothing in this section has been run.** Every step needs the owner's explicit approval first, the read-only checks included, because each one calls AWS (AWS-9). Do not tear down before judging ends (Jan 29, 2027). The steps come from the offline synth of `AfterimageDev`, the bootstrap template and the source of the installed CDK CLI and the AWS pages linked below (`docs/BUILD_LOG.md`, spec 06 task 10.4 part 1), not from a run, so the first real teardown may still find a gap. Record each step in `docs/BUILD_LOG.md` with no account ID, address or resource name.

Why the buckets are retained: CloudFormation cannot delete a bucket that still holds objects, and `autoDeleteObjects` would add a custom-resource Lambda with wildcard S3 actions, which the stack tests forbid.

### What `cdk destroy` deletes and what it leaves

`AfterimageDev`, 41 resources in the synthesized template (`cdk.out/AfterimageDev.template.json`):

| Resources | `DeletionPolicy` | After `cdk destroy` |
|---|---|---|
| `CaseObjects` bucket (logical ID `CaseObjects2EE656B1`), versioning `Enabled` | `Retain` (`UpdateReplacePolicy` `Retain` too) | **Left** with every object version, every delete marker and its lifecycle rules. Its bucket policy (the TLS-only deny) is a separate resource and is deleted |
| `SiteBucket` (logical ID `SiteBucket397A1860`), versioning never enabled, no lifecycle rules | `Retain` (`UpdateReplacePolicy` `Retain` too) | **Left** with the uploaded site. Its bucket policy (TLS-only deny, CloudFront read) is deleted |
| `Customers`, `CustomerAnalytics` and `Cases` tables | `Delete`, no deletion protection | Deleted with their items and the Customers stream |
| 4 Lambda log groups | `Delete` | Deleted with their log events. Copy any log line still needed as evidence first |
| `MonthlyCostBudget` (`AWS::Budgets::Budget`) | none, so CloudFormation deletes it | Deleted. Budget email alerts stop here |
| `SiteDistribution`, its origin access control, `ApiOriginRequestPolicy` | none | Deleted |
| `CaseApi`, its stage, 3 routes and 3 integrations, 4 functions, the stream mapping, 3 Lambda permissions, 5 roles with their 5 policies, the 2 bucket policies | none | Deleted |

No resource has `Snapshot`, and there is no custom resource. Task 9 listed the account's log groups and found only these four, none under `/aws/lambda/` (`docs/BUILD_LOG.md`). So the two buckets are the only `AfterimageDev` resources that `cdk destroy` leaves. Retained resources keep being billed until they are deleted ([`DeletionPolicy` attribute](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html)).

Order inside the stack deletion, from the template's references: the site bucket policy names the distribution, so it goes first, and from then on CloudFront can no longer read the site bucket (edge locations may still serve copies they cached). The distribution names `CaseApi`, the site bucket, the origin access control and the origin request policy, so those wait for it. CloudFront deletes a distribution only once it is disabled ([Delete a distribution](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/HowToDeleteDistribution.html)). The CloudFormation pages read for this section do not describe how a stack deletion handles that step. AWS re:Post lists `AWS::CloudFront::Distribution` among resources whose deletion can take more than an hour, and CloudFormation reports `DELETE_COMPLETE` only when the deletion has finished ([stack stuck in cleanup](https://repost.aws/knowledge-center/cloudformation-stack-cleanup-stuck)). Expect `cdk destroy` to wait mostly on the distribution.

`CDKToolkit`, from the bootstrap template version 34 that ships with CDK CLI 2.1149.0 (`backend/node_modules/aws-cdk/lib/api/bootstrap/bootstrap-template.yaml`). That CLI created the stack, and the account's `/cdk-bootstrap/hnb659fds/version` parameter read 34 (task 8.4 step 3):

| Resource | `DeletionPolicy` | When `CDKToolkit` is deleted |
|---|---|---|
| `StagingBucket`, `cdk-hnb659fds-assets-<account-id>-ap-southeast-1`, versioning `Enabled`. Lifecycle: noncurrent versions expire after 30 days, incomplete uploads after 1 day; current versions never expire | `Retain` (`UpdateReplacePolicy` `Retain` too) | **Left** with every version. It holds the templates uploaded by the diffs and deploys, which contain the budget address, and the Lambda code assets |
| `ContainerAssetsRepository` (ECR), `cdk-hnb659fds-container-assets-<account-id>-ap-southeast-1`. `EmptyOnDelete` not set | none | Deleted only if it holds no image ([`AWS::ECR::Repository`](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-ecr-repository.html)). This app has no container image asset (the synthesized `AfterimageDev.assets.json` lists 5 file assets and 0 Docker images), so it should be empty |
| 5 roles `cdk-hnb659fds-{cfn-exec,deploy,file-publishing,image-publishing,lookup}-role-<account-id>-ap-southeast-1`, 2 role policies, the staging bucket policy, the SSM parameter `/cdk-bootstrap/hnb659fds/version` | none | Deleted |
| KMS key and alias, permissions boundary policy | conditional | Not created here: `FileAssetsBucketKmsKeyId` is `AWS_MANAGED_KEY` and no permissions boundary was chosen (task 8.4 step 3) |

`cdk destroy AfterimageDev` does not touch `CDKToolkit`, which is not part of this app.

### Order

**(a) The judge URL.** The root `README.md` (line 3) and `docs/backend-handoff.md` (line 5), both frontend-owned, link to `https://d3gqz5mr2cdh01.cloudfront.net`. Step (b) deletes the API and the site bucket's read permission for CloudFront early, so the site stops working while the stack is being deleted, and once the distribution is deleted the address stops answering. The frontend owner updates those links. A later deploy creates a distribution with a new domain, while `cdk.json` still names this one, so that first deploy needs an explicit `-c afterimage:frontendOrigin=<origin>` (see "Publish").

**(b) `cdk destroy AfterimageDev`.**

1. Shell as in the task 10.2 entries of `docs/BUILD_LOG.md`: the owner's `aws login`, Region `ap-southeast-1`, and `aws sts get-caller-identity` showing an IAM user (not root) of the Afterimage account. The stack sets no `env`, so CDK takes the account and Region from the shell. Read in the source of CDK CLI 2.1149.0, not observed: when it finds no `AfterimageDev` stack in that account and Region, it skips `DeleteStack` and still prints that the stack was destroyed (`destroyStack` and `_destroy` in `backend/node_modules/aws-cdk/lib/index.js`). Only the check in step 4 shows the difference.
2. Save the physical names before they disappear from CloudFormation. Write the output to a file in `backend/tmp/` (gitignored); never commit it or copy names into the repository. The `PhysicalResourceId` of `CaseObjects2EE656B1` is `<case-objects-bucket>` and of `SiteBucket397A1860` is `<site-bucket>`; the `CDKToolkit` output `BucketName` is `<staging-bucket>`.

   ```sh
   aws cloudformation describe-stack-resources --stack-name AfterimageDev --query "StackResources[].[LogicalResourceId,ResourceType,PhysicalResourceId]" --output text
   aws cloudformation describe-stacks --stack-name AfterimageDev --query "Stacks[0].Outputs" --output text
   aws cloudformation describe-stacks --stack-name CDKToolkit --query "Stacks[0].Outputs[?OutputKey=='BucketName'].OutputValue" --output text
   ```

3. From `backend/`, run `npm run build` (the Lambda bundles that synth builds import workspace packages through their `dist/`), then from `backend/infra/`:

   ```sh
   npx --no-install cdk destroy AfterimageDev -c afterimage:budgetEmail=owner@example.com
   ```

   - Context: destroy synthesizes the app first, and synth fails without `afterimage:budgetEmail`. The reserved example address is enough here, and keeps the real one out of the command line. CDK CLI 2.1149.0 uses the synthesized app only to select the stack and read its name and the bootstrap role ARNs; it then calls CloudFormation `DeleteStack` on the deployed stack with the `cdk-hnb659fds-cfn-exec-role`, and uploads no template and creates no change set (`destroyStack` and the toolkit `destroyStack` in `backend/node_modules/aws-cdk/lib/index.js`). CloudFormation deletes the deployed resources, the budget with its real subscriber included. Synth prints the `afterimage:budgetEmailReserved` warning, which is expected. `afterimage:frontendOrigin` and `afterimage:budgetUsd` come from `cdk.json` and do not affect a destroy.
   - Prompt: in an interactive terminal the CLI asks `Are you sure you want to delete: AfterimageDev (y/n)`. Kiro's shell has no TTY, so there the question fails with `TtyNotAttached` and nothing is deleted (`CliIoHost.resolveRequest` in the same file). `--force` answers yes without asking and needs its own approval.
   - Output: write it to a masked file in `backend/tmp/` and never repeat the command after an early return (see "Publish").
   - `CDKToolkit` must still exist: the CLI assumes the bootstrap deploy role, and CloudFormation deletes the stack with the bootstrap execution role.
   - If the stack ends in `DELETE_FAILED`, stop, read `aws cloudformation describe-stack-events --stack-name AfterimageDev` and ask the owner. Neither `RetainResources` nor the `FORCE_DELETE_STACK` deletion mode of `DeleteStack` ([DeleteStack](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DeleteStack.html)) is approved.
4. Check: `aws cloudformation describe-stacks --stack-name AfterimageDev` must fail with a `ValidationError` saying the stack does not exist. A completed deletion no longer shows up in `DescribeStacks` ([DeleteStack](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DeleteStack.html)).

**(c) The two retained buckets**, by the names saved in (b) step 2, only after `AfterimageDev` is gone. CloudFront's guide also says to delete a distribution that uses OAC before its S3 origin ([Delete a distribution with an OAC](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html#delete-oac-distribution-s3)). First read the versioning scope of each bucket:

```sh
aws s3api get-bucket-versioning --bucket <case-objects-bucket>   # expected: "Status": "Enabled"
aws s3api get-bucket-versioning --bucket <site-bucket>           # expected: no Status, versioning never enabled
```

`<case-objects-bucket>` has versioning `Enabled`, so emptying it means deleting **every version and every delete marker of every key in the bucket**, not only the current objects. `aws s3 rm --recursive` on a versioned bucket only adds delete markers and leaves every version ([Emptying a bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/empty-bucket.html)), and `aws s3 rb --force` then fails because the bucket is not empty ([Deleting a bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/delete-bucket.html)). Each version has to be deleted by its version ID ([Deleting object versions](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DeletingObjectVersions.html)). The lifecycle rules stay on the retained bucket and keep draining `cases/`: a delete marker for each current object 1 day after it was written, noncurrent versions removed 1 day after they became noncurrent, expired delete markers removed, incomplete uploads aborted after 1 day. Lifecycle runs asynchronously and can take days ([Emptying a bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/empty-bucket.html)), so the bucket may already be empty or nearly so; only the count below shows it.

1. Count the versions and delete markers in the whole bucket. With `--output json` the CLI applies `--query` once, to the full listing after all pages are read ([Filtering output](https://docs.aws.amazon.com/cli/latest/userguide/cli-usage-filter.html)). The same command works in POSIX shells and PowerShell.

   ```sh
   aws s3api list-object-versions --bucket <case-objects-bucket> --output json --query '{versions: length(Versions || `[]`), deleteMarkers: length(DeleteMarkers || `[]`)}'
   ```

   One `delete-objects` call takes at most 1,000 keys ([DeleteObjects](https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObjects.html)). If either count is above 1,000, use the S3 console's **Empty** action instead, which deletes all versions and delete markers of a versioned bucket ([Emptying a bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/empty-bucket.html)).
2. Delete the versions (skip if `versions` is 0), then the delete markers (skip if `deleteMarkers` is 0). Run this from `backend/tmp/`: the two files list keys under `cases/<case-id>/`, so delete them afterwards. `Quiet` makes S3 report only failed keys.

   POSIX:

   ```sh
   aws s3api list-object-versions --bucket <case-objects-bucket> --output json --query '{Objects: Versions[].{Key: Key, VersionId: VersionId}, Quiet: `true`}' > versions.json
   aws s3api delete-objects --bucket <case-objects-bucket> --delete file://versions.json
   aws s3api list-object-versions --bucket <case-objects-bucket> --output json --query '{Objects: DeleteMarkers[].{Key: Key, VersionId: VersionId}, Quiet: `true`}' > markers.json
   aws s3api delete-objects --bucket <case-objects-bucket> --delete file://markers.json
   ```

   PowerShell (Windows PowerShell 5.1 writes `>` output as UTF-16, so the files are written as ASCII; every key in these buckets is ASCII):

   ```powershell
   aws s3api list-object-versions --bucket <case-objects-bucket> --output json --query '{Objects: Versions[].{Key: Key, VersionId: VersionId}, Quiet: `true`}' | Set-Content -Encoding ascii versions.json
   aws s3api delete-objects --bucket <case-objects-bucket> --delete file://versions.json
   aws s3api list-object-versions --bucket <case-objects-bucket> --output json --query '{Objects: DeleteMarkers[].{Key: Key, VersionId: VersionId}, Quiet: `true`}' | Set-Content -Encoding ascii markers.json
   aws s3api delete-objects --bucket <case-objects-bucket> --delete file://markers.json
   ```

3. Run the count from step 1 again: both must be 0. `aws s3api list-multipart-uploads --bucket <case-objects-bucket>` must list no `Uploads`; if it lists any, stop and ask the owner (the app makes no multipart upload, and the lifecycle rule aborts one after 1 day). Then delete the bucket:

   ```sh
   aws s3api delete-bucket --bucket <case-objects-bucket>
   ```

`<site-bucket>` was never versioned, so it holds only current objects and no delete markers, and `aws s3 rm --recursive` deletes them permanently ([Emptying a bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/empty-bucket.html)):

```sh
aws s3 rm s3://<site-bucket> --recursive
aws s3api delete-bucket --bucket <site-bucket>
```

After a bucket is deleted, another AWS account can create a bucket with the same name ([Deleting a bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/delete-bucket.html)). Both names were generated by CloudFormation, and after step (b) nothing in the account refers to them.

**(d) Other retained resources: none.** No other `AfterimageDev` resource has `Retain` or `Snapshot`; the tables and log groups are deleted in step (b). What stays visible after teardown is records, not resources: `aws cloudformation list-stacks` keeps listing `AfterimageDev` (and the change-set stacks of the diffs) as `DELETE_COMPLETE`, and CloudFormation still returns a deleted stack's template, by its stack ID, for up to 90 days ([GetTemplate](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_GetTemplate.html)). That template contains the budget address. The gitignored `infra/cdk.out/` and Kiro's local session history also hold it (task 8.4 entries in `docs/BUILD_LOG.md`).

**(e) `CDKToolkit`**, only after step (b) step 4 shows `AfterimageDev` is gone.

1. ECR: `aws ecr list-images --repository-name cdk-hnb659fds-container-assets-<account-id>-ap-southeast-1` should print an empty `imageIds` list. If it lists an image, stop and ask the owner: this app pushes none.
2. Empty `<staging-bucket>`. Its versioning is `Enabled` (check with `get-bucket-versioning` as in (c)), so the scope is again every version and every delete marker in the whole bucket, and its lifecycle never expires current versions. Use the count, the delete pair and the recount of (c) steps 1 to 3 with `<staging-bucket>`, without the `delete-bucket` call. This removes the uploaded templates that hold the budget address.
3. Delete the stack with the owner's IAM user. Termination protection is off (task 8.4 step 3).

   ```sh
   aws cloudformation delete-stack --stack-name CDKToolkit
   aws cloudformation wait stack-delete-complete --stack-name CDKToolkit
   ```

4. The stack leaves `<staging-bucket>` behind (`Retain`). Run the count again (both 0; versions could only reappear if something deployed in between), then `aws s3api delete-bucket --bucket <staging-bucket>`. Delete this bucket only after the stack and its roles are gone: its name follows the fixed pattern `cdk-hnb659fds-assets-<account-id>-<region>`, and the risk AWS described in [aws/aws-cdk#31885](https://github.com/aws/aws-cdk/issues/31885) concerns a staging bucket that was deleted while the bootstrap roles still existed. Since bootstrap version 21 (this account has 34), the file publishing role can only write to a bucket in the same account. A later `cdk bootstrap` in this account and Region would create a bucket with the same name again.

The CDK guide advises against deleting a bootstrap stack while CDK apps still deploy into the environment ([Bootstrap your environment](https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html)). Here it is deleted on purpose, after the only app stack is gone.

**(f) The budget.** `MonthlyCostBudget` is a stack resource with no `DeletionPolicy`, so step (b) deletes it, and from then on no budget alert covers the account. The buckets and bootstrap resources that remain until steps (c) and (e) are billed without any budget email. Only if the check in (g) still lists the budget, delete it by hand: `aws budgets delete-budget --account-id <account-id> --budget-name <budget-name>`, with the name from the `BudgetName` output saved in (b) step 2. Charges can be reported after teardown; read the Billing console afterwards (see "Cost").

**(g) Final check.** Read-only, but it still calls AWS and needs approval. Read the account ID into a variable for the budget command and do not record it: POSIX `acct=$(aws sts get-caller-identity --query Account --output text)`, PowerShell `$acct = aws sts get-caller-identity --query Account --output text`. Compare against the names saved in (b) step 2.

| Check | Command | Expected |
|---|---|---|
| Stacks | `aws cloudformation describe-stacks --stack-name AfterimageDev`, then `--stack-name CDKToolkit` | A `ValidationError` that the stack does not exist, for both |
| Buckets | `aws s3api head-bucket --bucket <name>` for `<case-objects-bucket>`, `<site-bucket>` and `<staging-bucket>` | An error with 404 (`NoSuchBucket`) for each. A 400 or 403 does not prove the bucket is gone; S3 gives those for a missing permission too ([HeadBucket](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadBucket.html)), so stop and ask |
| CloudFront | `aws cloudfront list-distributions --query "DistributionList.Items[].DomainName"` | No `d3gqz5mr2cdh01.cloudfront.net` |
| CloudFront policies | `aws cloudfront list-origin-access-controls --query "OriginAccessControlList.Items[].Name"` and `aws cloudfront list-origin-request-policies --type custom --query "OriginRequestPolicyList.Items[].OriginRequestPolicy.OriginRequestPolicyConfig.Name"` | No name starting with `AfterimageDev` |
| API | `aws apigatewayv2 get-apis --query "Items[].Name"` | No `CaseApi` |
| Lambda, DynamoDB, logs | `aws lambda list-functions --query "Functions[].FunctionName"`, `aws dynamodb list-tables`, `aws logs describe-log-groups --query "logGroups[].logGroupName"` | None of the saved function, table or log group names |
| IAM | `aws iam list-roles --query "Roles[].RoleName"` | None of the five saved role names and no `cdk-hnb659fds-` role |
| ECR, SSM | `aws ecr describe-repositories --query "repositories[].repositoryName"` and `aws ssm get-parameter --name /cdk-bootstrap/hnb659fds/version` | No `cdk-hnb659fds-container-assets-` repository; `ParameterNotFound` |
| Budget | `aws budgets describe-budgets --account-id $acct --query "Budgets[].BudgetName"` (POSIX `"$acct"`) | No saved `BudgetName` |

Outside these two stacks and out of scope here: the owner's IAM user, the `aws login` session and the account itself. Closing the account is a separate owner decision.

## Cost (task 10.4)

**Recorded: the owner's AWS Cost Explorer export, which shows 0 USD for every listed service and in total.** The owner exported it from Cost Explorer as CSV and pasted it into the Kiro chat. It reached Kiro on 2026-12-03 (UTC date from this machine's clock). It is not a Kiro read: Kiro made no Cost Explorer, billing or other AWS call, and none is approved. No estimate has been made. The rows are copied exactly as pasted, empty cells included:

```csv
"Service","Glue($)","CloudFormation($)","Key Management Service($)","Lambda($)","API Gateway($)","CloudFront($)","DynamoDB($)","S3($)","CloudWatch($)","Tax($)","Total costs($)"
"Service total","0","0","0","0","0","0","0","0","0","0","0"
"2026-11-26","0","","","","","","","","","","0"
"2026-12-01","0","0","0","0","0","0","0","0","0","0","0"
```

The column headers give amounts in dollars (`($)`), and Cost Explorer shows costs only in US dollars ([Exploring your data using Cost Explorer](https://docs.aws.amazon.com/cost-management/latest/userguide/ce-exploring-data.html)). Every amount in the export is written `0`, without decimals. In the `2026-11-26` row only `Glue($)` and `Total costs($)` hold `0`. The other cells of that row are empty in the export, which is not the same as `0`.

Task 10.4 names four services: CloudFront, S3, Lambda and DynamoDB. They are the first four rows below; the other rows are the other columns of the export.

| Service | Export column | `Service total` | `2026-11-26` | `2026-12-01` |
|---|---|---|---|---|
| CloudFront | `CloudFront($)` | 0 | empty | 0 |
| S3 | `S3($)` | 0 | empty | 0 |
| Lambda | `Lambda($)` | 0 | empty | 0 |
| DynamoDB | `DynamoDB($)` | 0 | empty | 0 |
| API Gateway | `API Gateway($)` | 0 | empty | 0 |
| CloudWatch | `CloudWatch($)` | 0 | empty | 0 |
| CloudFormation | `CloudFormation($)` | 0 | empty | 0 |
| KMS | `Key Management Service($)` | 0 | empty | 0 |
| Glue | `Glue($)` | 0 | 0 | 0 |
| Tax | `Tax($)` | 0 | empty | 0 |
| Total | `Total costs($)` | 0 | 0 | 0 |

The export lists Glue with 0, although the stack has no Glue resource.

Not given by the owner, who chose to record the export as is. These details are unknown, not assumed:

1. The report's date range, end date and granularity (daily or monthly). Whether the `2026-11-26` row is a single day or a partial first month, and which days the `2026-12-01` row covers, is unknown.
2. The cost metric (for example unblended) and the charge-type filter, so whether credits or refunds are excluded is unknown.
3. The export time in UTC. Only the date the figures reached Kiro, 2026-12-03, is known.
4. Whether Free Tier usage applies. Nothing here says the zero comes from the Free Tier.

Limits:

- Cost Explorer data lags. Its costs reflect usage up to the previous day, and in the current billing period some data can arrive later than 24 hours ([Exploring your data using Cost Explorer](https://docs.aws.amazon.com/cost-management/latest/userguide/ce-exploring-data.html)). AWS Budgets updates its data up to three times a day (see "Budget alarm"). Because the end date and the export time are unknown, the browser check of task 10.3 (2026-12-02 and 2026-12-03) and any later charge may not be included.
- A zero now is not a forecast and not a guarantee of future cost.
- The distribution and the buckets stay billable while they are deployed, and the other stack resources are billed on demand (task 8.4 step 4 in `docs/BUILD_LOG.md`). The two retained buckets and the bootstrap staging bucket stay billable after `cdk destroy` until teardown steps (c) and (e) delete them (see "Teardown").

What to record at the next reading, in this section and in a `docs/BUILD_LOG.md` entry, with no account ID:

- The page the figures come from (Cost Explorer grouped by service, or Bills) and the export or read time, in UTC.
- The date range, start and end date in UTC, and the granularity (daily or monthly).
- The cost metric (for example unblended) and the charge-type filter, so it is clear whether credits, refunds and tax are included.
- The amount per service as the page shows it: CloudFront, S3, Lambda, DynamoDB, API Gateway, CloudWatch, and any other service line. Keep empty cells empty.
- Credits, if any, apart from the cost. The budget does not subtract credits.
- Whether Free Tier usage applies, only if the owner has checked it.
- The total and its currency.
- A reading after teardown too, because charges can be reported after the resources are gone (teardown step (f)).

The 5 USD monthly budget covers the whole account and only sends email, at 80% and 100% of actual cost and at 100% of forecast cost. It does not stop spend. It is deleted with the stack in teardown step (b).
