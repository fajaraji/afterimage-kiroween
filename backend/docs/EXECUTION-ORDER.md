# Execution order for specs and tasks

Written 2026-12-04 from the open GitHub issues (#24, #32 to #39) and every `tasks.md` under `.kiro/specs/`. Paths are relative to `backend/` unless they start with `.kiro/`, `lib/`, `components/` or root `docs/`. A box is checked only after the test that proves it has run and passed.

## Deadline first

The Kiroween deadline is **Dec 4, 2026, 2:00 PM PST** (Dec 5, 05:00 WIB). At 07:22 PST (22:22 WIB) on Dec 4, 6.6 hours remained. The fixes, a redeploy, a new recording and a new upload do not fit safely in that time. The submission is therefore the **published 2:48 cut** (https://youtu.be/nv6ybJa3pjE) and the **currently deployed release** at https://afterimage.web.id, which is what that video shows.

Before the deadline:

- No deploy, `cdk` command, IAM change or frontend publish. The live app must keep working as shown in the video.
- No backend code change except the audit script fix in block 2.
- The spec `restore-verification-integrity-fix` and issues #34 to #37 and #39 wait until after submission.

### Block 1: check the live submission (until 08:30 PST / 23:30 WIB). No code

1. In a private browser window, open the GitHub repository, then follow its About link to https://afterimage.web.id. Confirm the Connected label, then erase, scan, restore and open the certificate. In the browser's network panel, `POST /cases` returns 201. Repeat at phone width. This is the no-deploy part of #39.
2. Signed out of Google, open https://youtu.be/nv6ybJa3pjE. Confirm it is public, plays, and is under 3 minutes.
3. Ask one person who has not used the app to watch it muted. Note whether they can name the empty primary, the backup version and the read that proved the return (#24).
4. On the GitHub home page, confirm that the LICENSE is shown and `.kiro/` is visible.
5. From `backend/`, run `npm run audit:submission`. The README link check expects a `cloudfront.net` address and will miss the custom domain. Block 2 fixes that.

If check 1 fails, stop and tell the owner. Fixing the live app needs a deploy, which needs the owner's approval.

### Block 2: make the docs truthful (08:30 to 10:00 PST / 23:30 to 01:00 WIB). One small PR

1. **#38, minimal part.**
   - Current-status section of `docs/ARCHITECTURE.md`: name the judge URL and the completed AWS browser check.
   - `scripts/audit-submission.mjs`: accept https://afterimage.web.id. Rerun it.
   - Root `docs/backend-handoff.md` belongs to the frontend team. Change it only if the teammate can review in time; otherwise leave it for after submission.
2. **Known limitations.** Add a short section to `docs/ARCHITECTURE.md` that links the open correctness issues #32, #33, #35 and #36 and says they are not yet fixed. Add the same lines to the root `README.md` only if the frontend owner agrees.
3. Update `docs/HACKATHON.md` with the block 1 results. Leave a box unchecked when its check did not run.
4. Merge to `main` by 10:00 PST, following the usual PR review.

### Block 3: submit (10:00 to 11:00 PST / 01:00 to 02:00 WIB)

1. Fill in the Devpost entry:
   - category **Costume Contest**;
   - links to https://afterimage.web.id, the GitHub repository and https://youtu.be/nv6ybJa3pjE;
   - the English description;
   - the Kiro write-up from `docs/KIRO-USAGE.md`;
   - the disclosure from `docs/HACKATHON.md`.
2. Submit. Then open the public entry page from a signed-out browser and check every link.

### Buffer (11:00 to 14:00 PST / 02:00 to 05:00 WIB)

Use it only for problems found in blocks 1 to 3. After submitting, freeze `main` and the deployed stack.

## After the deadline

Before merging anything to `main` or deploying, check the Devpost rules for changes after the deadline. The app must stay usable until Jan 29, 2027 and must still match the submitted video. Until then, do the steps below on a branch.

Specs 05, 06 and 10 have no open tasks. The open work is in specs 01, 02, 03 and `restore-verification-integrity-fix`, plus issues #34, #37, #38 (rest), #39 (deploy and rehearsal) and #24 (next take), which have no tasks yet.
### Approval gates

These steps stop and wait for the owner:

| Gate | Where |
|---|---|
| IAM change (new `dynamodb:GetItem` on `Customers` for `CreateCaseRole`, or another read path) | Step 4 (#37) |
| Contract change or frontend file change (`components/Evidence.tsx`, `lib/`), reviewed by the frontend owner | Step 5 (#34) |
| `cdk diff`, `cdk deploy`, frontend build and `s3 sync`, CloudFront invalidation | Step 7 (#39) |
| Temporary IAM fault injection for the failed-read control | Step 7 (#39) |
| New dependency (for example `fast-check`) | Any step; none is planned |

### Step 0: Stale checkboxes (done 2026-12-04)

The audit ran `npm run build`, `npm run typecheck` and `npm test` from `backend/` (all exit 0) and checked each unchecked task against its test. Checked as implemented: spec 01 tasks 6 and 7; spec 02 task 10; spec 03 tasks 2, 3, 4 and 5. Still open, with their cause:

| Open task | Why | Fixed by |
|---|---|---|
| 02 task 4 (CMD-6) | Closed 2026-12-05: restore re-reads primary and backup before it imports | Step 2 (done) |
| 02 task 5 (CMD-8) | The verifying read does not check the import reference | Step 1 (#32) |
| 02 task 6 (CMD-9) | No test for another subject or tag, or a wrong source | Step 1 (#32, #33) |
| 02 task 11 | No test compares the backend with `runDemo` for the five evaluation scenarios | Step 3 |
| 03 task 6 | The wrong-source test is missing | Step 1 (#32) |
### Step 1: `restore-verification-integrity-fix` (#32, #33, #35, #36). P0 and P1

Run `.kiro/specs/restore-verification-integrity-fix/tasks.md` in its own order:

1. Tasks 1 to 5: tests that reproduce each bug. They must fail on the current code.
2. Tasks 6 and 7: tests for behavior that must not change. They must pass on the current code.
3. Task 8: fix #33 (snapshot rows).
4. Task 9: fix #32 and the empty read after an import (D4).
5. Task 10: fix #35 (resume after an interrupted `written` checkpoint). Needs task 9.
6. Task 11: fix #36 (analytics `pendingCheck` once the import is recorded).
7. Task 12: spec 02 wording (CMD-9, CMD-10, CMD-11, task 8).
8. Task 13: `docs/BUILD_LOG.md`, local tests only.
9. Task 14: full checkpoint, including the root frontend tests and a check that no frontend file changed.

Then, if their tests pass, check spec 02 tasks 5 and 6 and spec 03 task 6. They need the identity and import-reference checks this step adds.

Issues closed by this step: #32, #33, #35, #36 (after the PR merges).

### Step 2: Spec 02 task 4 (CMD-6). Not in any issue. Done 2026-12-05

CMD-6 says restore re-reads primary and backup before it imports. It now does: the first delivery re-reads both stores and refuses with 422 `RESTORE_NOT_ALLOWED` unless primary reads ABSENT and backup PRESENT. No issue asked for this.

### Step 3: Spec 02 task 11 (compare with `runDemo`)

After steps 1 and 2, compare the backend outputs with `runDemo` for the five evaluation scenarios in root `docs/backend-handoff.md`. Expected differences, from CMD-9 and CMD-11 as updated in step 1:

- Analytics gets `pendingCheck: true` as soon as an import is recorded.
- An import followed by an empty or non-matching primary read leaves the primary unverified.

### Step 4: #37, backup built from the seeded DynamoDB read. P1

No tasks exist yet. Before coding, add requirements and tasks to specs 01 and 06 (the issue names them).

- Seed the primary, read it back with `ConsistentRead`, build the snapshot from the fields of that read, and keep the S3 `VersionId`. A missing, mismatched or failed read fails the seed.
- `CreateCaseRole` has only `dynamodb:PutItem` on `Customers` (`infra/lib/afterimage-stack.ts`), so the read needs an IAM change and the owner's approval. Update the exact-permission tests in `infra/test/afterimage-stack.test.ts` and the IAM table in `infra/README.md`.
- It edits `records.ts` and `writer.ts`, which step 1 also edits, so it runs after step 1.

### Step 5: #34, matching restore evidence in the certificate and export. P0

Depends on #32 (step 1). No tasks exist yet. Before coding, add requirements and tasks to specs 03 and 05.

- Derive safe references (case, snapshot version, record tag, import) from the S3 version read and the fresh DynamoDB read. The raw case ID and version IDs stay private.
- Update `scripts/export-evidence.mjs` so `snapshot.versionId` is a safe reference instead of `null`.
- Showing the three facts and the read order in the certificate may need a change to `components/Evidence.tsx` or new event detail text. Agree on it with the frontend owner first. A `CaseFile` shape change needs a contract version change.
- Attach a matching certificate example and sanitized export to the PR. Keep the published 2:48 cut's evidence in `docs/evidence/` unchanged.

### Step 6: #38, reconcile the handoff and submission checks. P2

Docs and the audit script, under specs 05 and 10. No code dependency, so it can run in parallel with steps 2 to 5. Finish it after step 5 so the docs describe the final behavior.

- Current-status sections of `docs/ARCHITECTURE.md` and root `docs/backend-handoff.md`: give https://afterimage.web.id, the Connected workspace and the completed AWS browser check. Keep the dated notes as history.
- `scripts/audit-submission.mjs`: accept the custom domain, not only a `cloudfront.net` link. Run it and record which checks stay manual.
- Separate the published 2:48 cut from the next take in the handoff and `docs/DEMO.md`.

Root `docs/backend-handoff.md` belongs to the frontend team, so the frontend owner reviews that part of the PR.

### Step 7: #39, verify the deployed release and rehearse. P0

Depends on #32 to #37 (steps 1, 4 and 5) and on the owner's approval for every AWS action. Add the tasks to specs 05 and 06 first.

1. `cdk diff`, stop for review, then `cdk deploy` after approval.
2. If the frontend changed, build it and publish it with `s3 sync` and a CloudFront invalidation.
3. Record the frontend and Lambda revisions from deploy or release metadata, separately from the exporter's checkout SHA. Label any unknown revision as unknown.
4. In a fresh browser, from the GitHub About link at https://afterimage.web.id, check `POST /cases` gives 201, then erase, scan, restore and open the certificate, including at phone width. Either redirect the `cloudfront.net` hostname to the custom domain or verify the full flow there too.
5. Run the failed-read control in an isolated case, with the temporary IAM fault injection approved and reverted. The import is recorded, the primary stays unverified, and there is no apparition or roar.
6. Export sanitized proof for the rehearsal case and link the checks, revisions and control result in #24.

### Step 8: #24, record the next take

Spec 10's tasks are all checked for the published cut. Add new tasks to spec 10 for the next take before recording. Then:

- Record one Connected case from erasure to the report, with that take's own case references.
- Show the control as a separately labeled run.
- Measure the duration (aim for 2:45, under 3 minutes).
- Have a muted viewer who has not used the app watch it.
- Check playback from a signed-out browser.

### Parallel work

- Step 0 and step 6 can start at once.
- Steps 4 and 5 both wait for step 1. After step 1 they can run side by side if two people work on them, but #37 and #34 both touch the evidence path, so merge #37 first.
- Steps 7 and 8 run in order, last.