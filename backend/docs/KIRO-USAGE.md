# How Kiro was used

This page lists what exists in the root `.kiro/` and what the records show about its use. Each claim points to `docs/BUILD_LOG.md` or a file in the repository. Where the records say nothing, this page says nothing.

## Specs
Six specs, each with `requirements.md`, `design.md` and `tasks.md`:

| Spec | Subject |
|---|---|
| `01-foundation` | Contracts, engine, store allowlist (four stores) |
| `02-deletion-replay` | Case commands: erase, scan, restore, per-store actions |
| `03-verification` | Verifier: a finding comes only from a direct read |
| `05-reporting-submission` | Certificate data, sanitized evidence export, submission audit |
| `06-aws-serverless` | Local handler, CDK stack, DynamoDB and S3 adapters, CloudFront site, AWS evaluation |
| `10-demo-video` | Demo video: capture, ElevenLabs voiceover, HyperFrames render, review (all 13 tasks checked) |

`tasks.meta.json` in specs 01, 05, 06 and 10 holds Kiro's task execution history (execution ID, chat session ID, timestamp). The build log summarizes the time ranges. Unchecked tasks in `tasks.md` mean not done. Specs 02 and 03 still have unchecked tasks, each with an "Open:" note.

## Steering
Eight files in `.kiro/steering/`: `00-product`, `01-guardrails`, `02-engineering`, `03-repo-layout`, `10-api-contracts`, `11-frontend`, `20-aws-first` and `submission-evidence` (manual inclusion). They set the rules the sessions followed:
- findings come only from a direct store read, and failed reads are `UNKNOWN`;
- no cookies (ADR-0008), and the client never names a table, key, ARN or path;
- no deploy, CDK bootstrap, IAM change, paid service or AWS call without the owner's approval (the build log records each approval gate);
- no frontend file changes during backend tasks, apart from the approved reset-on-reload change (spec 06 task 11).

## Hook
`workspace-check` runs on file save for TypeScript under `backend/apps` and `backend/packages` and calls `scripts/validate-workspace.mjs --quiet`. No log entry records its output, so no claim is made about how often it fired.

## Custom agents and skills
- Agents (read-only except the engineer): `demo-reviewer`, `privacy-reviewer`, `scenario-engineer`.
- Skills: `aws-architecture-review`, `privacy-review`, `scenario-authoring`, `submission-audit`.

They are defined in the repository. The build log records no run of a named agent or skill. It does record one sub-agent that a dropped connection aborted (spec 06 task 8.4 step 3).

## Not used
- MCP: `.kiro/settings/mcp.json` has no servers, and no MCP tool call is recorded.
- Property-based testing: none.
- Powers: none recorded. The repository has no power configuration, and no log entry names a power or a power tool. Some powers (for example AWS infrastructure as code) are installed in the owner's Kiro profile, but installed is not used. The docs only list powers as optional (`KIRO-AWS-WORKFLOW.md`, `KIRO-OPTIONAL-INTEGRATIONS.md`).

## Working method seen in the log
- Tests first. Entries record which suites failed to load or failed before the code existed.
- Mutation checks. Examples: removing the conditional write from the DynamoDB `save` failed 6 tests, and removing the delete-marker branch of the export read failed 2.
- Each entry states what was not run and what stayed open. Code that was never deployed is labeled "not deployed".
- Real AWS runs (`AfterimageDev`, `ap-southeast-1`) are recorded in spec 06 tasks 8.4, 9, 10.2 and 10.3, and in the evaluation row 5 entry.

## Outside Kiro
The frontend was built by the repository owner with Codex before the backend plan was imported (commit `fe63f2e`, 2026-11-26). The demo video is made with HyperFrames and an ElevenLabs voiceover. The ElevenLabs client (`apps/api/src/elevenlabs.ts`) and `video/scripts/elevenlabs.mjs` are local tools for that voiceover. The deployed app does not import it.
