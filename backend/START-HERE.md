# Start here — first Kiro IDE session

> **Direction:** the category is **Costume Contest** (ADR-0007). The backend serves the frontend's `/cases` API and the story in `../docs/backend-handoff.md`. No cookies, no visitor identifiers (ADR-0008). The earlier Frankenstein plan was removed.

## 0. What exists and what does not
The repo has a Next.js frontend (teammate), a backend workspace with contracts, an in-memory engine, DynamoDB and S3 adapters, route Lambdas, a CDK app and a local `/cases` dev shell. The CDK app in `infra/` is deployed as `AfterimageDev` to a sandbox AWS account (`ap-southeast-1`). The static site and the API share one CloudFront address, https://afterimage.web.id (optional custom domain; the `*.cloudfront.net` address also works). Task 9 ran the evaluation table against AWS, including row 5, a failed read, and the browser check through CloudFront ran on 2026-12-02 and 2026-12-03 (`docs/BUILD_LOG.md`). Each page load opens a new case (`06` task 11). The demo video (168 s) is uploaded: https://youtu.be/nv6ybJa3pjE. Open work is listed in section 3.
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
List any contradictions before writing code. Then take the first open task in section 3 of backend/START-HERE.md and do it test-first.
Do not change frontend files. Do not check a task until its tests pass.
Ask before deploy, IAM changes, spend, new dependencies or MCP servers.
```

## 3. Status by spec (one task at a time, review each diff)
Task state lives in `../.kiro/specs/*/tasks.md`; a task is checked only when a passing test or a recorded AWS result proves it.
- `01-foundation`: tasks 1 to 5 and 8 to 10 done. Open: task 6 (real AWS adapters verified with the same fixture) and task 7 (final results in the docs).
- `02-deletion-replay` and `03-verification`: partly done; each unchecked task carries an "Open:" note. Gaps are named in `docs/BUILD_LOG.md` ("Specs 02 and 03 audit").
- `05-reporting-submission`: all tasks done (evidence export, audit script, build log).
- `06-aws-serverless`: all tasks done through 11: local handler, CDK stack, adapters, replica, limits, deploy, evaluation, CloudFront site, reset on reload.
- `10-demo-video`: all tasks done; the video is uploaded.
Spec numbers 04 and 07 to 09 are unused. Next, in order:
1. Finish or close the open items in specs 02 and 03 and spec 01 tasks 6 and 7.
2. Make `infra/cdk.json` match the deployed domain, or pass the domain keys with every `cdk diff` and `cdk deploy` (`infra/README.md`, "Custom domain").
3. Fix the page title in `app/layout.tsx` (frontend owner), rebuild, upload and invalidate (see `docs/ENVIRONMENT.md`).
4. Commit `submission-assets/` and the pending docs; complete the Devpost entry.
## 4. Actions only you can do before submitting
- Keep the GitHub repo public with a license and root `.kiro/` committed.
- Keep real Kiro evidence (specs, tasks, test runs) in `docs/BUILD_LOG.md`.
- Publish any frontend change: build with `NEXT_PUBLIC_AFTERIMAGE_API_BASE=https://afterimage.web.id`, sync `out/` to the site bucket and invalidate CloudFront (`infra/README.md`, "Publish"). Test the judge URL in a fresh browser.
- Watch the video muted, or ask someone who has not seen the app, and test playback from the YouTube page.
- Upload the Devpost cover, logo and gallery from `../submission-assets/`, and complete the entry with the Costume Contest category and the Kiro write-up (`docs/KIRO-USAGE.md`).
- Keep the app online until judging ends on January 29, 2027, and re-check dates on the official site.
See `docs/HACKATHON.md`, `docs/DEMO.md`, `docs/ROADMAP.md`, `docs/FRONTEND-REQUESTS.md`.
Run `npm run audit:submission` regularly. It lists what is still unverified and cannot confirm URLs or functionality. Kiro Web does not run local hooks, so validate in the IDE, CLI or CI.