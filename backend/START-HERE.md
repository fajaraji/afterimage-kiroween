# Start here — first Kiro IDE session

> **Direction:** the category is **Costume Contest** (ADR-0007). The backend serves the frontend's `/cases` API and the story in `../docs/backend-handoff.md`. No cookies, no visitor identifiers (ADR-0008). The earlier Frankenstein plan was removed.

## 0. What exists and what does not
The repo has a Next.js frontend (teammate), a backend workspace with contracts, an in-memory engine, DynamoDB and S3 adapters with unit tests, and a local `/cases` API in `apps/api` (`handler.ts`, `case-service.ts`) over in-memory stores. The local API was checked against the frontend in a real browser (Connected label, erase, scan, restore; see `docs/BUILD_LOG.md`). On AWS the route Lambdas keep case state in DynamoDB and use the AWS store adapters. The CDK app in `infra/` is deployed as `AfterimageDev` to a sandbox AWS account, and task 9 ran the evaluation table against it, apart from row 5, a failed read (see `docs/BUILD_LOG.md`). Each page load opens a new case (`06` task 11). The frontend is served at https://d3gqz5mr2cdh01.cloudfront.net, but the browser check there (`06` task 10.3) has not run, so do not claim the CloudFront site works end to end.

## 1. Local setup (Windows PowerShell or macOS/Linux)
- Node.js 22.13+ and npm. Open the **repository root** in Kiro IDE (the folder with `.kiro/`).
- In `backend/`: `npm ci`, then `npm run validate:starter`, `npm run typecheck`, `npm test`.
- API dev shell: the `dev` script in `backend/` serves `http://localhost:8787/api/health`.
- Frontend: the `dev` script at the repository root serves port 3000 and runs in browser demo mode until `NEXT_PUBLIC_AFTERIMAGE_API_BASE` is set.
- Record real results in `docs/BUILD_LOG.md`.

## 2. First prompt to paste into Kiro
```text
Read backend/AGENTS.md, docs/backend-contract.md, docs/backend-handoff.md,
lib/case.ts, and .kiro/specs/01-foundation/{requirements,design,tasks}.md.
List any contradictions before writing code. Then do task 8 of spec 01 test-first.
Do not change frontend files. Do not check a task until its tests pass.
Ask before deploy, IAM changes, spend, new dependencies or MCP servers.
```

## 3. Execution order (one task at a time, review each diff)
Done: `01-foundation` tasks 8–10, `02-deletion-replay` tasks 1–3 and 7–9, `03-verification` task 1, and `06-aws-serverless` tasks 1–2. Step 2 below is done; its open items are listed in `docs/BUILD_LOG.md` ("Specs 02 and 03 audit").
1. **Ask now:** the frontend owner approves `06` task 11 (reset on reload in `lib/gateway.ts`). It needs calendar time. Then repeat the reload check from task 2.
2. **Audit specs 02 and 03 against the code.** `case-service.ts` already covers the command parser, `commandId` deduplication, 409, rejection codes, the verifying read after restore, and `erase-copy`. Map each 02 and 03 task to existing code and tests, check off only what a passing test proves, and implement the gaps:
   - CMD-11: set analytics `pendingCheck: true` after a verified `return`.
   - CMD-10: restore journal and resume after a retry.
   - 03 task 1: a `Verifier` over read-only adapters.
   Leave CMD-7 (conditional import), CMD-13 (delete the exact snapshot `VersionId`) and 03 tasks 3–4 (`ConsistentRead`, S3 delete marker) for step 5, because only the AWS adapters can prove them.
3. **`06` task 5 first:** extract a case-state store interface and back it with DynamoDB conditional writes. `CaseService` keeps state in a `Map`, which does not survive across Lambda invocations.
4. **`06` task 3 in parallel:** CDK synth. The owner reviews the diff before any deploy. Confirm a Lambda entrypoint that wraps `handler.ts` is planned in task 3 or 7.
5. **`06` tasks 4, 6, 7:** AWS adapters and seed, replica Lambda, limits. Then finish the AWS-dependent items from step 2.
6. **`06` tasks 8–10:** deploy only after explicit approval, run the evaluation table, host the frontend on S3 + CloudFront on the same address as the API.
7. **`05-reporting-submission`:** update `audit-submission.mjs` (task 4) now and keep `docs/BUILD_LOG.md` current as you go (task 5). Evidence export, audit, video and submission come last. Close `01` tasks 6 and 7 at the end.
Spec number 04 is unused. Spec 01 tasks 1–5 were done against the earlier three-store model; tasks 6 and 7 stay open.

## 4. Actions only you can do before submitting
- Keep the GitHub repo public with a license and root `.kiro/` committed.
- Keep real Kiro evidence (specs, tasks, test runs) in `docs/BUILD_LOG.md`.
- Deploy through CDK to a reviewed AWS account, build the frontend with `NEXT_PUBLIC_AFTERIMAGE_API_BASE` set to the S3 + CloudFront site URL from `06` task 10, publish it there, and test that judge URL in a fresh browser.
- Record a demo under 3 minutes (target 2:45) and publish it on YouTube.
- Complete the Devpost entry with the Costume Contest category and the Kiro write-up.
- Keep the app online until judging ends on January 29, 2027, and re-check dates on the official site.

See `docs/HACKATHON.md`, `docs/DEMO.md`, `docs/ROADMAP.md`, `docs/FRONTEND-REQUESTS.md`.

Run `npm run audit:submission` regularly. It lists what is still unverified and cannot confirm URLs or functionality. Kiro Web does not run local hooks, so validate in the IDE, CLI or CI.
