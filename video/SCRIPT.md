# Script: Afterimage demo video (draft v1)

Generated from `video/script.json` (the file the tests check). Edit the JSON, then regenerate this table. Storyline: Case ER-017 (see `STORYLINES.md`). Adjusted from the draft in the spec using `REFERENCES.md`: the product name is on screen in the first 12 s, the audience (a privacy officer) is in the first sentence, Kiro is shown from real files, and the film ends on a closing line and an end card, which none of the four 2025 videos studied had.

Total: 2:48 (168 s), 254 narration words (limit 260, window rule 2.2 words per second). Placeholders such as `{{primaryClearAt}}` are filled from `video/assets/run-data.js` after tasks 5 to 7.

| # | Time | Picture | On screen | Narration | Words / window |
|---|---|---|---|---|---|
| 1 | 0:00-0:12 | Live map after the scan: headstones on Primary database and Analytics replica, ghosts over File export and Backup vault. The Connected workspace label is visible. | Can you prove every copy is gone? *(verbatim)*<br>Afterimage<br>Fictional customer · Real AWS reads | A privacy officer erases a customer and closes the ticket. But backups keep copies, and one restore can bring her back. | 21 / 26 |
| 2 | 0:12-0:25 | Zoom in on the Connected workspace label. The drawn cursor clicks Erase primary record. The primary store shows Recheck needed. | Erased. Not yet proven.<br>Recheck needed *(verbatim)* | This is Afterimage, live on AWS, with one fictional customer, Evelyn Marlow. A delete proves nothing yet, so the primary waits for a fresh read. | 25 / 28 |
| 3 | 0:25-0:42 | Scan all locations. Four reads land within 0.3 s. Ledger rows show UTC read times. A dashed path runs from the vault ghost to the primary. | Primary read: absent *(verbatim)*<br>Primary {{primaryClearAt}} UTC<br>Backup read: present *(verbatim)*<br>Backup {{backupFoundAt}} UTC | Then it reads all four stores. A headstone means the read came back empty. A ghost means it found her. The replica followed the delete. The export and the backup did not. | 32 / 37 |
| 4 | 0:42-0:57 | Zoom through the vault ghost into masked AWS CLI output of this case: DynamoDB GetItem with a consistent read and no Item, then S3 GetObject of the snapshot version holding CUS-0713. | This backup still holds Evelyn's record *(verbatim)*<br>AWS CLI · same case · IDs masked<br>Snapshot version {{snapshotVersion8}} | The AWS CLI reads the same items. DynamoDB returns no item. One retained snapshot version in S3 still carries her customer ID. | 22 / 33 |
| 5 | 0:57-1:20 | One take. Restore from backup: the vault hinge, near silence, the apparition at +1.78 s, the return route from the Backup vault to the Primary, then the UTC return stamp. | Snapshot imported<br>Return confirmed … Backup vault → Primary · {{primaryReturnAt}} UTC *(verbatim)*<br>New read found Evelyn again | So restore that snapshot, the way a team would after an outage. The import alone proves nothing. The new read does. | 21 / 50 |
| 6 | 1:20-1:44 | View certificate on parchment: What changed at the primary database?, Last read before import, Read after import, each with a UTC time. The S3 record tag sits next to the restored DynamoDB tag. Back on the map, the analytics recheck shows Copy found. | What changed at the primary database? *(verbatim)*<br>Same case. Same record tag.<br>Record tag {{recordTag}}<br>The replica copied her back | The certificate keeps both primary reads: empty before the import, Evelyn after it. The restored item carries the snapshot's record tag. And the replica has copied her again. | 28 / 52 |
| 7 | 1:44-2:14 | A headstone's Verified clear becomes rule 2 of .kiro/steering/01-guardrails.md. Then VERIFY-1 and CMD-9 from the specs, the hook file, and one owner-approval line from the build log, each as a file card with its path as the label. | .kiro/steering/01-guardrails.md<br>Never infer deletion from UI animation, HTTP success, or missing data… *(verbatim)*<br>.kiro/specs/03-verification/requirements.md<br>{{verify1Excerpt}} *(verbatim)*<br>.kiro/hooks/workspace-check.json<br>{{hookTrigger}} *(verbatim)*<br>backend/docs/BUILD_LOG.md<br>{{approvalLine}} *(verbatim)* | We built the backend with Kiro. Steering files hold the rules it could not break: never infer deletion from an animation or an HTTP success. Specs turned those rules into requirements, with tests listed first. A hook is set up to check the workspace whenever backend code is saved, and AWS steps waited for our approval. | 56 / 66 |
| 8 | 2:14-2:34 | The Reset case dialog opens case B. Erase and scan. The verifier's read is blocked on purpose. Restore: the hinge, no apparition, primary labelled Out of scope (its event reads Unverified), the guide text, the certificate gap. The CLI then shows the record back in DynamoDB, read with the owner's credentials after the block was removed. | Control run · separate case<br>Verifier read blocked on purpose<br>Owner read, block removed<br>Import succeeded. Verification failed.<br>No confirmed return | A control run, in a second case. We block the verifier's read on purpose. The import succeeds, and the record is back in DynamoDB. Afterimage still won't call it a return, because its own read failed. | 36 / 44 |
| 9 | 2:34-2:48 | Back on case A's certificate, then the end card: the app icon carried in, the wordmark, the site URL and the repository URL, one low bell. | Proof is the last verified read<br>Built with Kiro · fictional data only<br>d3gqz5mr2cdh01.cloudfront.net<br>github.com/fajaraji/afterimage-kiroween | Afterimage uses fictional data. The lesson is real: after every restore, read again. | 13 / 30 |

## Pronunciation hints (respell only in the text sent to the voice)
- Afterimage: AFter-image
- AWS: A W S
- Evelyn Marlow: EV-uh-lin MAR-loh
- AWS CLI: A W S C L I
- DynamoDB: DYE-nuh-mo D B
- S3: S three
- Kiro: KEE-roh
- HTTP: H T T P

## Claims and sources
- **c-problem**: Backups can keep a copy of a record that was erased from the primary store, and a restore can bring it back.
  - repo:docs/backend-handoff.md
  - repo:.kiro/steering/00-product.md
- **c-live**: The app runs live on AWS, and the recording shows the Connected workspace label.
  - repo:backend/docs/BUILD_LOG.md
  - repo:.kiro/specs/06-aws-serverless/tasks.md
  - capture: video/capture click logs and takes (task 5)
- **c-fictional**: Evelyn Marlow (CUS-0713) is a fictional customer and all data is synthetic.
  - repo:.kiro/steering/00-product.md
  - repo:backend/docs/SECURITY-PRIVACY.md
- **c-erase-pending**: After the erase the primary is not yet proven clear; it shows Recheck needed until a fresh read.
  - repo:lib/case.ts
  - repo:.kiro/steering/01-guardrails.md
- **c-scan**: The scan reads four stores; primary and analytics read clear, export and backup read found.
  - evidence: backend/docs/evidence/case-<hash>.json, case A (task 5)
  - repo:docs/backend-contract.md
- **c-aws-empty**: A consistent DynamoDB GetItem on the primary for this case returned no item before the restore.
  - evidence: backend/docs/evidence/case-<hash>-aws-reads.json, read 1 (task 5)
- **c-aws-snapshot**: A retained S3 snapshot version of this case still holds CUS-0713 and the record tag.
  - evidence: backend/docs/evidence/case-<hash>-aws-reads.json, read 1 (task 5)
- **c-return**: After the restore a new primary read found the record, and the app confirmed the return with a UTC stamp.
  - evidence: backend/docs/evidence/case-<hash>.json, return event (task 5)
  - repo:components/Graveyard.tsx
- **c-cert**: The certificate keeps the primary read before the import (no record) and the read after it (record found), each with a UTC time.
  - evidence: backend/docs/evidence/case-<hash>.json, certificate facts (task 5)
  - repo:components/Evidence.tsx
- **c-tag**: The restored DynamoDB item carries the same record tag as the S3 snapshot.
  - evidence: backend/docs/evidence/case-<hash>-aws-reads.json, read 2 (task 5)
- **c-replica**: After a verified restore the analytics replica needs a recheck, and the recheck finds the copy again.
  - repo:.kiro/specs/10-demo-video/design.md
  - evidence: case A recheck take (task 5)
- **c-kiro-steering**: Steering files in .kiro/steering hold the rules, including never inferring deletion from an animation or an HTTP success.
  - repo:.kiro/steering/01-guardrails.md
- **c-kiro-specs**: Kiro specs turned the rules into requirements, and the task lists put tests first.
  - repo:.kiro/specs/03-verification/requirements.md
  - repo:.kiro/specs/02-deletion-replay/requirements.md
  - repo:.kiro/specs/06-aws-serverless/tasks.md
- **c-kiro-hook**: A Kiro hook validates the workspace when backend TypeScript is saved.
  - repo:.kiro/hooks/workspace-check.json
- **c-kiro-approvals**: AWS steps were recorded with the owner's approval.
  - repo:backend/docs/BUILD_LOG.md
- **c-control**: In a separate control case the verifier's read was blocked on purpose; the import succeeded, the record is back in DynamoDB, and the app confirmed no return.
  - evidence: backend/docs/evidence/case-<hash>.json, case B (task 6)
  - evidence: backend/docs/evidence/case-<hash>-aws-reads.json, case B read (task 6)
  - repo:.kiro/specs/02-deletion-replay/requirements.md
- **c-closing**: Afterimage uses fictional data; the lesson is to read again after every restore.
  - repo:.kiro/steering/00-product.md

## Notes for the owner
- The optional custom-agent line in beat 7 from the spec draft is left out. If task 7 runs the agent check, one sentence may be added if beat 7 still fits 66 words (it has 56 now).
- No ElevenLabs credits are spent until the line below says approved.
- Beat 6 narration says "the replica has copied her again". If the recheck take is not captured, cut that sentence and the last on-screen line of beat 6.

## Owner approval
Status: APPROVED
Approved by: owner (in Kiro chat)
Date: 2026-12-03
Changes requested: (none recorded)
