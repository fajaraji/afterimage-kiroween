# Fixes after the task 7 audits (2026-12-04)

Every MISSING or BLOCKED item of `demo-reviewer.md` and `privacy-reviewer.md`, and what was done. Item numbers are the audit's own.

## Fixed
| Audit item | Fix |
|---|---|
| privacy 3 (stack name in the aws-reads file) | `stack.name` is now the logical label "dev stack". |
| privacy 13 (S3 version scope) | `versionScope` note added to the case A aws-reads file: versioned bucket, body read by version ID, 2 listed versions. |
| privacy 11 (Out of scope vs Unverified) | Beat 8 picture says the primary is labelled Out of scope in the app and its event reads Unverified. The app's own label is kept because it is the app's text. |
| privacy 12 (owner credentials) | Beat 8 picture and a new on-screen line "Owner read, block removed". |
| privacy 17 (script status) | `script.json` status now says approved by owner 2026-12-03. |
| privacy 20 (truncated verbatim line) | The guardrails card ends with an ellipsis in `script.json` and `SCRIPT.md`. |
| demo 8 (0.25 s apart) | Reworded to "Four reads land within 0.3 s" (ledger times span 0.263 s). |
| demo 23 (hook use not recorded) | Narration says "A hook is set up to check the workspace"; claim c-kiro-hook says "is configured to validate". |
| demo 24 (approval line) | `run-data.js` now quotes an AWS-step approval ("Owner approval, for this step only: the read-only identity check"). |
| demo 25, 26 (audits missing) | Both audit files are saved verbatim in this folder. |

## Not changed, with the reason
| Audit item | Reason |
|---|---|
| privacy 7 (`dirty: true`, full commit SHA) | Owner decision 6 in `design.md`: commit after recording, so the files say dirty. The SHA is not sensitive. |
| privacy 14 (closing line wording) | The reviewer marked it OK and the line is optional. |
| privacy 19, demo 11 (footage check, Connected label on case B) | Cannot be checked without playing the footage. Carried to task 11 (REVIEW.md frame-by-frame check of address bar and Reset dialog). |
| demo 28 to 32 (composition, captions, audio, render, YouTube) | Tasks 8 to 12. |
| demo 33 to 35 (repository, write-up, deadline) | Outside this spec; listed in `design.md` under "Outside this spec". |
