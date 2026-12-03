# Spec 06 — Design
## Layout
`backend/infra/` CDK app. `backend/apps/lambdas/` handlers (new). Handlers call `packages/engine` for logic and `packages/aws-adapters` for DynamoDB and S3. `apps/api` Fastify remains a local dev shell that serves the same three routes against in-memory adapters, so the frontend can be tried before deploy.

## Resources
- `customers` DynamoDB table: PK `CASE#{caseId}`, SK `SUBJECT#{subjectId}`. The primary store reads here with `ConsistentRead`.
- `customer-analytics` table, filled by a Lambda on DynamoDB Streams of `customers`. Idempotent on item key and sequence.
- `cases` table: case state, revision, events, command log, restore journal, TTL.
- S3 bucket with versioning: `cases/{caseId}/exports/customers.csv` and `cases/{caseId}/snapshots/SNP-0042.json`. Seed writes the snapshot and stores the returned `VersionId`.
- HTTP API with one Lambda per route, CORS from a stack parameter, and a JSON error contract.
- IAM (AWS-6, added in task 3): one role per Lambda with explicit actions only. The commands Lambda is the writer for erasures and restores; for every evidence read it assumes a separate read-only `VerifierRole` (`VERIFIER_ROLE_ARN`). The exact role table is in `backend/infra/README.md` and is pinned by `backend/infra/test/afterimage-stack.test.ts`.

## Access and privacy (ADR-0008)
No cookies and no visitor identifiers. `POST /cases` returns a new random case ID (at least 128 bits) and that ID is the credential. Items carry a TTL and reads ignore expired items. Abuse control is API Gateway throttling plus a conditional counter for the global active-case cap. Logs use a truncated hash of the case ID. The frontend is asked to keep no case ID across reloads (`docs/FRONTEND-REQUESTS.md`).

## Concurrency
The commands handler writes case state with a conditional update on `revision`. Two concurrent commands cannot both pass. Replayed `commandId` returns the stored result before the revision check.

## Cost and safety
On-demand DynamoDB, small Lambda memory, log retention 7 days, TTL on case items, global active-case cap, API throttling, budget alarm. No Step Functions, SQS, Bedrock or Amplify. The frontend is served from S3 and CloudFront (AWS-11), not from Vercel or Amplify. Nothing is deployed without approval (AWS-9).

The sandbox is a new, empty AWS account used only for Afterimage, in `ap-southeast-1` (Singapore). Jakarta (`ap-southeast-3`) is not used because its CloudFormation resource specification does not list `AWS::Budgets::Budget`.

The budget covers the whole account, with no cost-tag filter. It is a monthly cost budget of 5 USD that only notifies: emails at 80% and 100% of actual cost and at 100% of forecast cost, with credits not subtracted. The budget email is the only alert. There are no CloudWatch alarms and no SNS topic; Lambda logs are checked by hand in task 9.

Deploy order: the owner signs in to that account with `aws login` in `ap-southeast-1`. Kiro runs `cdk diff` and stops for review. Kiro runs `cdk bootstrap` only after the owner approves, then `cdk deploy` only after a second approval. Each step is recorded in `backend/docs/BUILD_LOG.md`.

## Testing
Unit tests with in-memory adapters. Integration tests against a sandbox account only after the owner approves a deploy. Record results in `backend/docs/BUILD_LOG.md`; never mark a task done from mocks alone when it says "real".

## Frontend change for reset on reload (AWS-10)
This is the only task that edits frontend files. It is small and isolated in `lib/gateway.ts`:
- `saved()` returns only the module-level `memory`; `save()` sets only `memory`. Remove every `sessionStorage` call and the storage key. After a page reload the module state is empty, so `openCase()` calls `POST /cases` (connected) or `startDemo` (demo).
- `openCase(reset)` keeps its signature. A second call in the same page with no `reset` still calls `GET /cases/{id}` with the in-memory ID, which keeps "Reload case" working.
- Handle a 404 from `GET /cases/{id}` with a clear message ("This case has expired") and let the existing reset path open a new case.
- `credentials: 'include'` stays as is. The backend sets no cookies and answers `Access-Control-Allow-Credentials: true`. Switching to `'omit'` is a separate optional change and would also change `tests/gateway.test.mjs`.
- Doc text in `docs/backend-contract.md` and `docs/backend-handoff.md` that says "visitor session" or "tab-scoped storage" changes to "the case ID is the access credential and is kept in memory only".
Frontend tests in `tests/gateway.test.mjs` keep passing. Add a test that stubs `sessionStorage` to throw on any access and still opens, commands and reloads a case.

## Frontend hosting (AWS-11, proposal)
Owner decision: the frontend moves from Vercel to AWS. The Vercel demo belongs to the frontend owner; it is not deleted, and the CloudFront URL replaces it as the judge URL after task 10. The five points below are Kiro's proposal, which the owner can change before task 10 runs.
1. **One address.** One CloudFront distribution in the existing `AfterimageDev` stack. The default behavior reads a new private S3 site bucket that holds the Next.js static export `out/`, through origin access control (OAC), with default root object `index.html`. Two more behaviors, `/cases` and `/cases/*`, go to the existing HTTP API origin over HTTPS only, with all methods allowed, the managed `CachingDisabled` cache policy and a custom origin request policy that forwards only the `Origin` and `Content-Type` headers, no cookies and no query strings, so the viewer `Host` does not reach API Gateway. `lib/gateway.ts` calls `fetch(base + '/cases…')` and uses demo mode when the base is empty, so the frontend is built with `NEXT_PUBLIC_AFTERIMAGE_API_BASE` set to the site URL and every case request is same-origin. No frontend code change.
2. **Allowed origin in two deploys, no new service.** The Lambdas need the site origin (`FRONTEND_ORIGIN` and the API CORS), but the distribution depends on the API, so a direct reference would be a cycle. The first deploy creates the distribution and outputs `SiteUrl`; a second deploy passes `-c afterimage:frontendOrigin=<SiteUrl>`. No SSM parameter and no custom resource. AWS-4 stays one exact origin, so after the second deploy `http://localhost:3000` can no longer call the deployed API; local work uses the Fastify shell.
3. **Upload without a custom resource.** `BucketDeployment` adds a custom-resource Lambda, which the stack tests forbid. After approval, the owner's IAM user runs the root `npm run build` with the base URL, `aws s3 sync out/ s3://<site-bucket>/ --delete` and `aws cloudfront create-invalidation --paths "/*"`.
4. **Site bucket.** All public access blocked, SSE-S3, TLS only, and a bucket policy that allows only `s3:GetObject` for the CloudFront service principal with `AWS:SourceArn` equal to this distribution. No versioning. `RemovalPolicy.RETAIN`, as for the case bucket, because `autoDeleteObjects` would add a custom resource. Teardown empties and deletes the bucket by hand after approval.
5. **Privacy and cost.** No CloudFront standard or real-time logs, because they would hold viewer IP addresses (AWS-3). The default `*.cloudfront.net` domain and certificate; no custom domain, Route 53, ACM certificate or WAF. Price class `PriceClass_200`, which includes Asia. No new Lambda permission. Task 10.4 measures and documents the cost.
