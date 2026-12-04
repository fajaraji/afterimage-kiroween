# Bugfix Requirements Document

## Introduction

This spec fixes four backend bugs in the restore and verify path. Each one lets the case file claim more than a direct store read proved, or leaves a correct claim out:

- **#32 (P0):** the read that confirms a restore checks case, subject and record tag only. A `return` can be published for a primary item that the current import did not write.
- **#33 (P0):** the snapshot reader skips backup rows it cannot identify, so a backup that still holds the fictional name and record tag can be reported `clear` (headstone).
- **#35 (P1):** an interruption after the primary write and before the journal `written` checkpoint makes the retry fail with `RESTORE_NOT_ALLOWED`, while the primary holds the restored record and the saved case still says `clear`.
- **#36 (P1):** analytics gets `pendingCheck` only after a confirmed return. After an import whose verifying read failed, analytics keeps its earlier `clear` with no pending recheck, although the stream may already have copied the restored item (AWS control run, `backend/docs/BUILD_LOG.md`, 2026-12-03 "Evaluation row 5").

Dependencies: #35 builds on the import-reference check from #32 (a resumed restore must tell its own write apart from another operation's item). #34 also depends on #32 but is out of scope here, together with #37, #38, #39 and tracker #24. Fixing #36 changes the CMD-11 trigger in `.kiro/specs/02-deletion-replay` from "a `return` event is appended" to "an import is recorded". `design.md` gives the new wording of CMD-9, CMD-11 and spec 02 task 8; the implementation tasks apply it.

Decisions (owner, confirmed during requirements review):

- **D1 (#32):** a same-subject item after an import whose import reference (`restoredFrom.versionId` or `restoredFrom.commandId`) is missing or different makes primary `unreachable` (Unverified), never `found` or `returned`, and adds no `return` event. Clauses 2.1, 2.2, 2.4.
- **D2 (#33):** a snapshot row that names another subject but carries this subject's name or this case's record tag is ambiguous: the backup read is UNKNOWN (Unverified) with a short diagnostic code. Clause 2.6.
- **D3 (#35):** when a resumed restore finds a primary item written by a different operation, the command is refused with HTTP 422 and a short code, and the case and its revision stay unchanged. Clause 2.11.
- **D4 (#32, spec 02 CMD-9):** when the confirming read after an import finds no item, primary is `unreachable` (Unverified), not `clear`. This changes current behavior: the earlier unchanged clause 3.3 is replaced by defect 1.7 and expected behavior 2.16.
- **D5 (#35):** when the primary read fails after a resumed import, the "Backup restored" event is still logged, because the write is known to have happened, and primary stays Unverified with no `return`. Clause 2.12. The write is known when the journal holds `written` or a later phase, or when a detection read on retry has seen this command's item (2.9). If the detection read itself fails, the write is not known; clause 2.17 covers that case.
- Kept from the issues: once an import is recorded, analytics gets `pendingCheck: true` even when primary verification fails (2.13); a refused import leaves analytics unchanged (3.8); an UNKNOWN analytics read is not a definite result (2.15).

Constraints carried from the steering rules and specs 02, 03 and 06: every finding comes from a direct read; a failed, inaccessible or unidentifiable read is `unreachable` (UNKNOWN), never `clear`; a `return` event needs a new matching read; reads that prove primary or analytics state use `ConsistentRead=true` on the base table; error codes are short codes and stay out of event `detail`; the `CaseFile` shape (version 1) does not change; the frontend at the repository root (`lib/`, `components/`, `app/`) is not edited, and its behavior is verified only through its existing logic (`lib/trace.ts`, `lib/case.ts` `outcome`, `lib/restore-evidence.ts`) applied to the returned case file.

## Bug Analysis

### Current Behavior (Defect)

1.1 (#32) WHEN the primary read after a restore import returns an item with this case's key, case ID, subject ID and record tag but without a `restoredFrom` import reference THEN the system reports PRESENT, appends a `return` event, sets primary `returned`, and the frontend trace of the returned case file shows the confirmed route, the apparition and the roar.

1.2 (#32) WHEN the primary read after a restore import returns an item with this case's key, case ID, subject ID and record tag whose `restoredFrom` names a different snapshot ID, a different snapshot version than the one the import read, or a different command than the restore command being verified THEN the system reports PRESENT, appends a `return` event, sets primary `returned`, and the frontend trace shows the confirmed route, the apparition and the roar.

1.3 (#33) WHEN the backup snapshot version contains a row that holds the subject's name or this case's record tag but has no `subjectId`, or a `subjectId` that is not a well-formed string THEN the reader skips the row, reports ABSENT, and the case sets backup `clear` (verified clear) although the file still holds data the verifier cannot identify.

1.4 (#33) WHEN the backup snapshot's `records` array contains an entry that is not an object, or an object whose `subjectId`, `name` or `recordTag` is missing or malformed THEN the reader skips the entry, and if no other entry names the subject it reports ABSENT and the case sets backup `clear`.

1.5 (#35) WHEN a restore invocation is interrupted after the primary write succeeded and before the journal `written` checkpoint was saved, and the client retries with the same `commandId` and `expectedRevision` THEN the system attempts the import again, the conditional write fails on the existing item, and the system answers `RESTORE_NOT_ALLOWED`, leaving the saved case at its earlier revision with primary `clear` while the primary holds the restored record.

1.6 (#36) WHEN an import is recorded and the verifying primary read fails, finds no item, or does not confirm a return THEN the system leaves analytics with its earlier finding and `pendingCheck: false`, although the replica stream may already have copied the restored item.

1.7 (#32, CMD-9, D4) WHEN the import reports success and the strongly consistent primary read after it finds no item THEN the system sets primary `clear` with that read's `checkedAt`, so the existing frontend `outcome` gives `clear` (verified clear) for a primary that the import claimed to fill, and the read's `detail` says "found no matching customer record after the import of snapshot SNP-0042".

### Expected Behavior (Correct)

2.1 (#32) WHEN the strongly consistent primary read after a restore import returns an item with this case's key, case ID, subject ID and record tag but without a `restoredFrom` import reference THEN the system SHALL NOT append a `return` event, SHALL keep the `restore` event, SHALL set primary `unreachable` with `checkedAt: null`, and SHALL record the read as unverified in an `inspection` event whose `detail` names the store, the UTC read time and the snapshot reference and does not contain "confirmed", "returned", "clear" or "matching".

2.2 (#32) WHEN the strongly consistent primary read after a restore import returns an item with this case's key, case ID, subject ID and record tag whose `restoredFrom` snapshot ID, snapshot version or command ID differs from the snapshot version and restore command the import actually used THEN the system SHALL behave as in 2.1: no `return` event, the `restore` event kept, primary `unreachable` with `checkedAt: null`, and an unverified `inspection` event.

2.3 (#32) WHEN the case file returned for any of the conditions in 2.1, 2.2, 2.12, 2.14 or 2.16 is passed to the existing frontend logic THEN `traceResult` SHALL give `confirmedReturn: false` with the title "Restore received", and `replayConfirmedReturn` SHALL return `null`, so the frontend shows no confirmed route, apparition or roar; `compareRestoreReads` SHALL still find the `restore` event and the read after it.

2.4 (#32) WHEN the contract tests for the confirming read run THEN they SHALL cover a same-subject item with a missing import reference, a same-subject item with a different snapshot version, a same-subject item with a different command ID, a missing item and a failed read, and none of them SHALL produce a `return` event or primary `returned`.

2.5 (#33) WHEN any entry in the backup snapshot's `records` array is not an object, or has a `subjectId`, `name` or `recordTag` that is missing, not a string or outside its accepted shape THEN the reader SHALL return UNKNOWN with a short diagnostic code (matching `^[A-Za-z0-9_]{1,64}$`) and SHALL NOT return ABSENT.

2.6 (#33) WHEN an entry in the backup snapshot names another subject ID but carries this subject's name or this case's record tag THEN the reader SHALL treat the entry as ambiguous and return UNKNOWN with a short diagnostic code, never ABSENT.

2.7 (#33) WHEN `scan` or `inspect` on `backup` reads a snapshot as described in 2.5 or 2.6 through the case service THEN the case SHALL set backup `unreachable` with `checkedAt: null`, the existing frontend `outcome` SHALL give `unverified` for that location, and the certificate SHALL NOT count that location as verified clear.

2.8 (#33) WHEN the unreadable or ambiguous snapshot fixture from 2.5 or 2.6 is the backup THEN a `restore` SHALL be refused with HTTP 422 and a short code, without a store write and without changing the case or its revision.

2.9 (#35) WHEN a restore is retried with the same `commandId` and `expectedRevision` and the journal entry for that command is still at phase `read` (for example after an interruption between the successful primary write and the `written` checkpoint) THEN the system SHALL first perform a strongly consistent detection read of the primary before any write; WHEN that read returns an item whose case, subject, record tag and import reference name this case, this restore command and the seeded snapshot version THEN the system SHALL NOT write the primary again, SHALL record the journal entry as `written`, and SHALL continue at the verifying read as in CMD-10: append exactly one `restore` event followed by exactly one `return` event when the verifying read matches, set primary `returned` with `sourceId: 'backup'`, save the case at `expectedRevision + 1`, and set the journal entry to `verified`. WHEN the detection read finds no item THEN the system SHALL import as on a first delivery (3.5).

2.10 (#35) WHEN the local interruption test for 2.9 runs THEN it SHALL assert one successful conditional primary write across both deliveries, one detection read and one verifying read on the retry, the `return` produced by the verifying read, and a saved case revision and primary finding that agree with the item observed in the primary.

2.11 (#35, D3) WHEN a restore is retried with its journal entry at phase `read` and the detection read finds a primary item whose import reference is missing or names another command or snapshot version, or whose identity or record tag is not this case's THEN the system SHALL NOT overwrite, modify or delete that item, SHALL NOT append a `restore` or `return` event attributing it to this command, SHALL NOT change the journal entry, and SHALL answer HTTP 422 with a short code without changing the case or its revision.

2.12 (#35, D5) WHEN the import of a restore is known to have happened (the journal entry is at `written` or a later phase, or the detection read in 2.9 found this command's item) and the verifying primary read fails THEN the system SHALL NOT write the primary again, SHALL append exactly one `restore` event ("Backup restored"), SHALL NOT append a `return` event, SHALL set primary `unreachable` with `checkedAt: null`, SHALL set analytics `pendingCheck: true` (2.13), SHALL set the journal entry to `failed`, and SHALL save the case at `expectedRevision + 1`.

2.13 (#36) WHEN an import is recorded (a `restore` event is appended), whatever the verifying primary read finds, including a failed read, a missing item or a mismatched import reference THEN the system SHALL set analytics `pendingCheck: true` and SHALL NOT change its `finding` or `checkedAt`.

2.14 (#36) WHEN the local failed-read control runs (the import succeeds and the verifying primary read fails) THEN the returned case file SHALL show the `restore` event, primary `unreachable`, analytics with its earlier finding and `pendingCheck: true`, and no `return` event, and the existing frontend logic SHALL show no confirmed route (as in 2.3).

2.15 (#36) WHEN analytics is read by `inspect` or `scan` after an import was recorded THEN the system SHALL clear `pendingCheck` only for a definite result (PRESENT gives `found`, ABSENT gives `clear`); an UNKNOWN read SHALL set `unreachable` and SHALL leave the location unverified. Tests SHALL cover both replica timings: the replica copied the restored item before the read (`found`), and the read ran before the replica applied the change (`clear` as observed at that read time).

2.16 (#32, CMD-9, D4) WHEN the import reports success and the strongly consistent primary read after it finds no item THEN the system SHALL keep the `restore` event, SHALL NOT append a `return` event, SHALL set primary `unreachable` with `checkedAt: null` (never `clear`), SHALL set analytics `pendingCheck: true` (2.13), SHALL journal the restore as `failed`, and SHALL record the read in an `inspection` event whose `detail` names the store, the UTC read time and the snapshot reference, states that no customer record was found and that the location is unverified, and does not contain "confirmed", "returned", "clear" or "matching".

2.17 (#35, D5) WHEN a restore is retried with its journal entry at phase `read` and the detection read in 2.9 fails (UNKNOWN) THEN the system SHALL NOT write the primary, SHALL NOT append a `restore` or `return` event, SHALL leave the journal entry at `read`, and SHALL answer HTTP 422 with a short code without changing the case or its revision, because it cannot tell whether the earlier delivery imported. A later retry of the same command SHALL repeat the detection read.

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the strongly consistent primary read after an import returns an item whose case ID, subject ID, record tag, snapshot ID, snapshot version and command ID all match the import actually performed THEN the system SHALL CONTINUE TO append exactly one `return` event after its `restore` event, set primary `returned` with `sourceId: 'backup'`, keep analytics' finding with `pendingCheck: true`, journal `read`, `written`, `verified`, and give `confirmedReturn: true` and a non-null `replayConfirmedReturn` in the existing frontend logic.

3.2 WHEN the primary is read by `scan` or `inspect` outside the confirming read of a restore THEN the system SHALL CONTINUE TO report PRESENT for an item with this case's key, case ID, subject ID and record tag, whether or not it carries an import reference, ABSENT for no item, and UNKNOWN `RECORD_MISMATCH` for another identity or tag.

3.3 WHEN the import reports success and the confirming primary read finds no item THEN the system SHALL CONTINUE TO keep the `restore` event, append no `return` event, and journal the restore as `failed`. (The finding and the `detail` of that read change under 2.16, decision D4.)

3.4 WHEN the confirming primary read fails THEN the system SHALL CONTINUE TO keep the `restore` event, append no `return` event, set primary `unreachable` with `checkedAt: null`, keep the error code out of `detail`, and journal the restore as `failed`.

3.5 WHEN a restore invocation dies after the `written` checkpoint and the same command is retried THEN the system SHALL CONTINUE TO resume at the verifying read without importing again (CMD-10); WHEN it dies at the `read` checkpoint before any primary write THEN the system SHALL CONTINUE TO import exactly once on retry; a journal entry for another case SHALL CONTINUE TO be ignored.

3.6 WHEN a command whose case was already saved is repeated with the same `commandId` and body THEN the system SHALL CONTINUE TO return its saved result without a store read or write, and WHEN the same `commandId` arrives with another body THEN the system SHALL CONTINUE TO answer `reused`; a stale `expectedRevision` SHALL CONTINUE TO return 409.

3.7 WHEN primary is not `clear` or backup is not `found` before a restore THEN the system SHALL CONTINUE TO refuse it with HTTP 422 `RESTORE_NOT_ALLOWED` and change neither the case nor its revision, and the import write SHALL CONTINUE TO require that no primary item exists.

3.8 WHEN an import is refused (state rules, a snapshot that cannot be read or matched, or a failed conditional write that is not resumed under 2.9) THEN the system SHALL CONTINUE TO leave the existing analytics evidence, including `pendingCheck`, unchanged.

3.9 WHEN the backup snapshot version is well formed and holds exactly one well-formed row for the subject with this case's record tag THEN the reader SHALL CONTINUE TO report PRESENT and the case SHALL CONTINUE TO set backup `found`.

3.10 WHEN the backup snapshot version is well formed and every row is a well-formed row for another fictional subject that carries neither this subject's name nor this case's record tag, or the `records` array is empty THEN the reader SHALL CONTINUE TO report ABSENT and the case SHALL CONTINUE TO set backup `clear`.

3.11 WHEN the backup read gets `NoSuchVersion` or `NoSuchKey` for the seeded version THEN the reader SHALL CONTINUE TO report ABSENT; WHEN S3 returns another version ID THEN UNKNOWN `VERSION_MISMATCH`; WHEN the snapshot ID or case ID differs THEN UNKNOWN `RECORD_MISMATCH`; WHEN the body is not valid JSON, is too large or holds more than one row for the subject THEN UNKNOWN `READ_INVALID`.

3.12 WHEN primary or analytics is read THEN the reader SHALL CONTINUE TO use `GetItem` with `ConsistentRead: true` on the base table, and an exact replica tombstone in analytics SHALL CONTINUE TO read as ABSENT.

3.13 WHEN analytics or another copy is erased with `erase-copy` THEN the system SHALL CONTINUE TO set that store's `pendingCheck: true`, and a later definite read SHALL CONTINUE TO set its finding and clear the flag.

3.14 WHEN the export object is read THEN the reader SHALL CONTINUE TO classify it exactly as today (current version only, delete marker UNKNOWN, malformed rows `READ_INVALID`).

3.15 WHEN any command returns a case file THEN the system SHALL CONTINUE TO return a version 1 `CaseFile` that passes `isCaseFile`, names the snapshot only as `SNP-0042`, and contains no S3 version ID, command ID of another operation, ARN, account ID or raw error text.

3.16 WHEN the backend fix is complete THEN the frontend files at the repository root SHALL CONTINUE TO be unchanged, and the existing frontend and backend test suites SHALL CONTINUE TO pass, except the backend expectations that this spec replaces (analytics `pendingCheck` after an import whose read did not confirm a return, per 2.13; the primary finding and read `detail` after an import whose read found no item, per 2.16; and the CMD-11 trigger).
