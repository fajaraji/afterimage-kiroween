# privacy-reviewer audit (spec 10 task 7)

Agent: `privacy-reviewer` (Kiro custom agent). Run: 2026-12-04, before the fixes recorded in `fixes-task-7.md`. The text below the line is the agent's output, unchanged.

---

Read-only audit of task 7 artifacts. I edited nothing and printed no IDs, ARNs or keys. I did not read `backend/docs/evidence/case-59ecb1ac8fc3-postcheck.json`, `BUILD_LOG.md`, any capture or video file, or the current rendered UI. Line numbers marked ~ are approximate.

| # | Check | Status | Reason and location |
|---|---|---|---|
| 1 | Full case ID leaked | OK | Only the 12-character hash appears (`idHash`, `caseHash`, file names). `run-data.js` ~lines 5 and 190. ADR-0008 allows a truncated hash. |
| 2 | Account ID or ARN | OK | None in any of the 4 evidence files, `run-data.js`, `script.json` or `SCRIPT.md`. Both aws-reads notes say they were masked. |
| 3 | Physical resource names | MISSING | `case-b26a88a4153a-aws-reads.json` lines ~5-9 has a deployed CloudFormation stack name, its status and update time, in a file whose note says "logical names only". Drop the `stack` block or rename it to a logical label. The two table and bucket references are logical ("Customers table", "case objects bucket"). |
| 4 | Keys | OK | Only the shared fixture keys appear: S3 `exports/…` and `snapshots/…`, and the DynamoDB `SUBJECT#…` key. They carry no per-case prefix, no case ID and no ARN. Both aws-reads files and both case JSON files. |
| 5 | Emails | OK | None found in any reviewed file. |
| 6 | Version and command IDs at most 8 characters | OK | All are 8 characters (`versionIdPrefix`, `commandIdPrefix`, `versionId8`). `run-data.js` ~lines 160-175 and ~330-345; both aws-reads files. Case JSON `snapshot.versionId` is `null`. |
| 7 | Other long identifiers | MISSING | Both case JSON files have the full 40-character commit SHA with `dirty: true` (lines 4-7). It is not sensitive. A dirty tree weakens "reproducible evidence", so record a clean commit or drop the field. |
| 8 | Failed read never shown as clear | OK | Case B primary is `unreachable` / `unverified`, `checkedAt: null`, with event "Unverified", and no `return` event. `case-59ecb1ac8fc3.json` lines ~51-60 and ~170-176; `run-data.js` ~lines 255-262 and 325. `primaryReturnedAfterRestore` is `unverified`. |
| 9 | `return` only after a matching read | OK | Case A has the `return` event (seq 8) 40 ms after the restore event. It is read-based (`read: true`, `result: returned`). Case B has none. |
| 10 | Fabricated or UI-derived evidence | OK | The case JSON `limitations` say every result is copied from the API response. The AWS CLI reads are separate: the consistent DynamoDB reads are before (item null) and after (item present), and the S3 snapshot version read is in between. |
| 11 | Beat 8 wording "primary Out of scope" | BLOCKED | `SCRIPT.md` ~line 18 and `script.json` ~line 158 show a blocked verifier read as "Out of scope". The evidence says `unreachable` / "Unverified". Confirm the UI label. If it says "Out of scope", the video understates a failed read. Use "Unverified". |
| 12 | Beat 8 CLI read credentials | MISSING | The control-case read that shows the record back in DynamoDB used owner credentials, after the temporary Deny was removed (`case-59ecb1ac8fc3-aws-reads.json` lines ~5-6, ~10). The on-screen text and narration (`SCRIPT.md` ~line 18) don't say so. Add "owner read, after the block was removed". |
| 13 | Versioning scope named (S3 evidence) | MISSING | Beat 4 says "one retained snapshot version". The aws-reads file lists object versions but doesn't state delete-marker or version-scope handling. Add a short note: the bucket is versioned and the named version was read directly. |
| 14 | No GDPR or compliance claim | OK | None in the script, claims or evidence. "Proof is the last verified read" (`script.json` ~line 175) is scoped to this demo. Consider "Evidence is the last verified read". |
| 15 | Fictional-data labelling | OK | The beat 1 on-screen text, the beat 2 narration and the end card say fictional. The snapshot and DynamoDB items carry `synthetic: true`. The case JSON `limitations` say "Fictional data only". |
| 16 | Earlier frontend host mentioned | OK | No Amplify or other earlier host in any reviewed file. The end card shows the CloudFront address (`script.json` ~line 174; `SCRIPT.md` line 19). That is the intended public address and the repo URL. Confirm both are meant to be public. |
| 17 | Script/status consistency | BLOCKED | `script.json` line 4 says `"draft, owner approval pending"`. `SCRIPT.md` ends "Status: APPROVED" (dated 2026-12-03), and says it is generated from the JSON. Regenerate or update the JSON so the owner approval is traceable. |
| 18 | Secrets, PII, and a tag derived from the case ID | OK | No credentials found. The record tags are random synthetic values shown on screen on purpose (`run-data.js` placeholders). I can't confirm from these files that the tag isn't derived from the case ID, so check the seeding code. |
| 19 | Unmasked case ID or ARN in the recorded video | BLOCKED | Not verifiable. The takes and the CLI capture are not in the reviewed files. The Reset-case dialog (case B) and the browser address bar could show the full case ID, which is the access credential. Check the footage frame by frame before publishing. |
| 20 | Verbatim quotes | MISSING | Beat 7 shows the guardrails line truncated after "missing data" with the "verbatim" flag. The source continues "without direct store observation" (`script.json` ~line 141; `run-data.js` `kiro.guardrailsRule2`). Add an ellipsis or the full text. |

**Before task 7 is accepted:** fix items 11 and 17, and check the footage for item 19. Items 3, 7, 12, 13 and 20 are small corrections.
