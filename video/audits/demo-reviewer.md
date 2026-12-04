# demo-reviewer audit (spec 10 task 7)

Agent: `demo-reviewer` (Kiro custom agent). Run: 2026-12-04, before the fixes recorded in `fixes-task-7.md`. The text below the line is the agent's output, unchanged.

---

# Audit: spec 10 task 7, `video/SCRIPT.md`

This was a read-only audit. I changed no files. I did not play any footage or open any gitignored media. I read `CAPTURE.md` only through grep. Evidence files are cited by field. No case ID, account ID, ARN or key appears below.

## Summary
- **Script and claims:** the numbers and facts in the script are backed by the evidence for both cases.
- **Task 7:** not finished. `video/audits/` does not exist, so the custom-agent check has not run.
- **Everything after task 7:** not built. There is no narration, composition, captions, render, YouTube text or video link.

## Table

| # | Item | Status | Reason and location |
|---|---|---|---|
| 1 | Length under 3:00, target 2:45 | OK (plan only) | Script totals 168 s (2:48), under VIDEO-1's 2:55 and the 3:00 rule (`SCRIPT.md` header). It is not rendered, so the real length is unmeasured (task 12). |
| 2 | Primary read empty, with UTC time | OK | Case A primary `clear` at 17:29:42 (`case-b26a…json`, event 3). `run-data.js` `placeholders.primaryClearAt` matches. The consistent-read CLI check found no item at 17:30:10 (`…-aws-reads.json`, `primaryBefore.item` is null). |
| 3 | Backup version holds the record, with UTC time | OK | Backup `found` at 17:29:42 (event 6). The snapshot version (8-character prefix `VGPZDjrl`) holds `CUS-0713` and the tag, read at 17:30:37 (`snapshotVersion`). |
| 4 | New primary read finds the record, with UTC time | OK | The `restore` event (seq 7) is followed by the `return` event (seq 8) at 17:30:52. `sourceId` is `backup`. The CLI read at 17:31:12 shows `restoredFrom` SNP-0042, matching version prefix, `commandIdPrefix` 8 characters. |
| 5 | The three facts come from one run | OK | All three are in case A. Case B's read file has only `primaryAfter`, which is correct for a control. |
| 6 | Tag in S3 equals tag in DynamoDB (beat 6 "Same record tag") | OK | Both are `ixmSzFkgXZPK5yjp` (`snapshotVersion.body.tag` and `primaryAfter.item.tag`). |
| 7 | On-screen times are consistent (beats 3, 5, 6) | OK, with a label risk | The app's read times (17:29:42, 17:30:52) differ from the CLI times (17:30:10, 17:30:37, 17:31:12). The AWS panel in beat 4 must keep its own times and the "masked, same case" label (VIDEO-5). `run-data.js` `aws.*` holds them separately. |
| 8 | Beat 3 picture: "Four reads land 0.25 s apart" | MISSING | Ledger times in case A are 17:29:42.413, .432, .610 and .676. Gaps are 19, 178 and 66 ms. The 0.25 s spacing is the app's sound schedule (`design.md`, "App sound"), not the read times. Reword the picture, or do not present the audio cadence as read timing. |
| 9 | Beat 3 narration: "The replica followed the delete. The export and the backup did not." | OK | Analytics `clear`, export `found`, backup `found` (events 4 to 6). |
| 10 | Beat 6: "the replica has copied her again" | OK | Event 9, analytics `found` at 17:32:01. The click log has "Recheck needed" then "Recheck this location" (`run-data.js` `clicks.caseA`). |
| 11 | "Connected workspace" label visible | OK for case A, unverified for case B | `CAPTURE.md` line 44 says the label was checked in the DOM for case A. Nothing records it for case B's footage. Beat 1 and beat 2 picture text require it, and beat 8 should show it too. Footage is gitignored, so I could not view it. |
| 12 | Footage of the app working end to end | OK (capture), MISSING (video) | Click logs cover erase, scan, restore and certificate for A. For B they cover reset, erase, scan, restore and certificate. Footage files exist under `video/assets/footage/`. The only composition is `compositions/rehearsal.html`. |
| 13 | Problem, audience and why it matters in the first 12 s | OK (script) | Beat 1 names the privacy officer, the backup copy and the restore. It also says "Afterimage", and the on-screen line is "Can you prove every copy is gone?" |
| 14 | Control case labelled separate, with no return | OK | Case B has `restore` (seq 7) and then an `inspection` "Unverified" (seq 8). There is no `return` event. `primaryReturnedAfterRestore` is `unverified`, and primary is `unreachable` with `checkedAt` null. The owner-credential read at 17:51:26 shows the record back with `restoredFrom` SNP-0042. |
| 15 | "Verifier read blocked on purpose" is supported | OK, with a caveat | The Deny add and remove times and the removal confirmation are in `CAPTURE.md` (lines 79–83). The evidence JSON does not state the block, and the Deny happened off screen. The video asserts it. Show the guide text and certificate gap as the visible proof. |
| 16 | Control run does not leave IAM changed | OK | `CAPTURE.md` line 83 says only the stack policy remains and `simulate-principal-policy` returns `allowed`. The post-check case showing "Resurrected" is in `case-59ecb1ac8fc3-postcheck.json`, which I did not read. |
| 17 | Case B's tag differs from case A's | OK, note | `aywG8klJHrKB_dp2` versus `ixmSzFkgXZPK5yjp`. Do not show case B's tag next to case A's evidence. |
| 18 | No case ID, account ID, ARN or physical name | OK | The evidence files use `idHash` and logical names. Version and command IDs are cut to 8 characters. `run-data.js` has no ARN or ID. The leak-pattern test was not run by me. |
| 19 | Evidence provenance and the dirty tree | OK | Both evidence files say `source: remote-api` and `commit.dirty: true`. The limitations text says the S3 `VersionId` is not in the file. Do not call the evidence file the AWS proof. The AWS proof is the `-aws-reads.json` file. |
| 20 | Simulator output presented as AWS evidence | OK | No simulator output is used. Both cases are `remote-api`, and `run-data.js` carries no simulator data. Keep the Connected label on screen whenever AWS values appear. |
| 21 | Kiro claim: steering | OK | Rule 2 is quoted verbatim in `run-data.js` `kiro.guardrailsRule2`. |
| 22 | Kiro claim: specs and "tests listed first" | OK | VERIFY-1 and CMD-9 excerpts are in `run-data.js`. The test name "does not report a return when the verifying primary read fails" exists at `backend/apps/api/src/handler.test.ts:370`. `BUILD_LOG.md` records tests-first in each task entry. |
| 23 | Kiro claim: hook | MISSING (use not recorded) | `.kiro/hooks/workspace-check.json` exists. `BUILD_LOG.md` says "No entry records its output, so this log makes no claim about how often it fired." Beat 7 says "A hook checks the workspace whenever backend code is saved". That describes the configuration, not recorded use. VIDEO-9 allows only recorded use. Reword to "A hook is configured to validate…", or drop it. |
| 24 | Kiro claim: approvals (beat 7) | OK, weak | The quoted line (`BUILD_LOG.md:201`) is an approval of a code-only IAM change, where nothing was deployed. Narration says "AWS steps waited for our approval". Quote a deploy or AWS-call approval instead. The line at 201 does not support the AWS-call part. |
| 25 | Kiro claim: custom agents | MISSING | Task 7 requires `demo-reviewer` and `privacy-reviewer` output in `video/audits/`, and that directory does not exist. The script correctly leaves the agent line out. Do not add it until the audit files exist. |
| 26 | Task 7 deliverables | MISSING | `video/scripts/build-run-data.mjs` output exists as `run-data.js`, and `video/capture/backend-tests.txt` exists. I did not run `claims.test.mjs`. `video/audits/` is absent, so the "Done when" condition fails. |
| 27 | Backend test count shown on screen | OK | `run-data.js` `backendTests` says 593 passed, 0 failed, 2026-12-04. This is a Dec 4 date after the evidence date of Dec 3. Show it only if that run is the one in `capture/backend-tests.txt`. |
| 28 | Sound-off readability | OK (script), MISSING (video) | Each beat has on-screen text for the key fact. No composition exists, so legibility, 28 px minimum text and title-safe margins are unverified. |
| 29 | Captions (SRT) | MISSING | `captions.en.srt` and `make-srt.mjs` are absent (task 10). The narration is not burned in, by design. |
| 30 | Narration and audio mix | BLOCKED | Tasks 8–12 are open, so there is no ElevenLabs audio, no audio manifest and no loudness measurement. Voice approval needs the owner's ear. |
| 31 | Render, YouTube upload and chapters | BLOCKED | `renders/` and `YOUTUBE.md` are absent, and there is no public link. Only the owner can upload. No URL exists, and none should be written yet. |
| 32 | Credits and banned content (VIDEO-12) | MISSING | There is no `YOUTUBE.md` to hold the ElevenLabs, Freedoom, laleksic and OFL credits. The script itself has no GDPR or compliance wording, and the closing line makes no such claim. |
| 33 | Hackathon: public repository, license, `.kiro/` at root | BLOCKED | `design.md` says the backend and most of `.kiro/` are uncommitted on `afterimage-backend`. `BUILD_LOG.md` says "Public repository: Confirmed 2026-12-03". The LICENSE and public state were not rechecked here. |
| 34 | Hackathon: Kiro write-up and `KIRO-USAGE.md` | MISSING | The write-up was not in the files I read. `BUILD_LOG.md` says `backend/docs/KIRO-USAGE.md` was written on 2026-12-03 and is uncommitted. I did not confirm the file exists. |
| 35 | Hackathon: deadline | BLOCKED | The submission closes Dec 4, 2026, 22:00 UTC. A render, owner approval and upload are still open, and the design asks for upload 4 hours before. |

## Fixes to make before task 8
1. Beat 3: remove or reword "0.25 s apart" (item 8).
2. Beat 7: reword the hook sentence (item 23) and swap the approval line for one about AWS steps (item 24).
3. Run `demo-reviewer` and `privacy-reviewer` and save the output verbatim to `video/audits/` (items 25 and 26).
4. Confirm the "Connected workspace" label on case B's footage (item 11).

I did not run any test or script, so no pass or fail result for `claims.test.mjs`, `evidence.test.mjs` or `findLeaks` is reported.
