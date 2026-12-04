# Implementation Plan

## Overview

All tests are local (Vitest in `backend/`, `node:test` for `backend/scripts/*.test.mjs`). No AWS deploy, bootstrap, IAM change or AWS spend. No new dependency: property tests are exhaustive enumerations in Vitest, not `fast-check`. Frontend files at the repository root (`app/`, `components/`, `lib/`, `public/`, `tests/`, root `package.json`, `docs/backend-contract.md`) are read only.

Workspace packages resolve each other through `dist/`. After changing `@afterimage/contracts` or `@afterimage/aws-adapters`, rebuild in order from `backend/`: `npm run build -w @afterimage/contracts`, `-w @afterimage/aws-adapters`, `-w @afterimage/api`. Script tests import `apps/api/dist`, so build the API package before `npm run test:scripts`.

Exploration tasks 1 to 5 are expected to FAIL on the unfixed code. Do not fix the code or weaken a test to make them pass. Preservation tasks 6 and 7 are expected to PASS on the unfixed code. Fix tasks 8 to 11 follow the dependency order #33, #32 (with D4), #35, #36.

## Tasks

- [x] 1. Write bug condition exploration test for unreadable or ambiguous snapshot rows (#33)
  - **Property 1: Bug Condition** - Unreadable or ambiguous snapshot rows are never ABSENT (design Property 3)
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Surface counterexamples that show `readSnapshot` filters rows by `subjectId` before validating them
  - **Scoped PBT Approach**: scope to the concrete failing bodies from the design, `isBugCondition` case `BackupRead`: a well-formed document for this case and `SNP-0042` where some row has `rowInvalid(row)` or `rowAmbiguous(row, seed)`
  - Adapter level (`backend/packages/aws-adapters/src/records.test.ts`, new): call `recognizeSnapshot` on `[{ subjectId: 'CUS-0999', name: 'Evelyn Marlow', recordTag: 'zzzzzzzz' }]`, `[{ subjectId: 'CUS-0999', name: ' evelyn  MARLOW ', recordTag: 'zzzzzzzz' }]`, `[{ subjectId: 'CUS-0999', name: 'Other Person', recordTag: <seed tag> }]`, `[{ name: 'Evelyn Marlow', recordTag: <seed tag> }]` and `[42]`; assert none is `absent`
  - Writer level (`writer.test.ts`, `FakeAws`): a snapshot holding one valid own row plus `{ name: 'Evelyn Marlow' }`; assert `importBackupToPrimary` returns false and no `PutItem` is sent on the customers table (2.8)
  - Case level (`backend/apps/lambdas/src/routes.test.ts`, which runs the real reader over `FakeAws`; the in-memory fake has no snapshot body): replace the seeded snapshot version body with the ambiguous rows, then `scan`; assert backup `{ finding: 'unreachable', checkedAt: null }`, and that a following `restore` answers 422 with an unchanged case and revision
  - Run on UNFIXED code
  - **EXPECTED OUTCOME**: Test FAILS (reader returns `absent`, writer imports, backup is `clear`)
  - Document the counterexamples in the test file header comment and in the task notes
  - _Requirements: 1.3, 1.4, 2.5, 2.6, 2.7, 2.8_

- [x] 2. Write bug condition exploration test for a confirming read that accepts another operation's item (#32)
  - **Property 1: Bug Condition** - Only this import's item confirms a return (design Property 1, foreign item)
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Surface counterexamples that show the confirming read checks case, subject and record tag only
  - **Scoped PBT Approach**: `isBugCondition` case `ConfirmingRead` with `importRecorded = true` and an item with this case's key, case, subject and tag where `ownImport(item, caseId, seed, commandId)` is false: `restoredFrom` missing, `versionId` different, `commandId` = `restore-other`
  - Service level (`backend/apps/api/src/restore-evidence.test.ts`): a writer override whose `importBackupToPrimary` calls `mem.putOutOfBand(id, 'primary')` and returns true; assert the `restore` event is kept, no `return` event, primary `{ finding: 'unreachable', checkedAt: null }`, and an `inspection` event whose `detail` names "Primary database", a UTC time and `SNP-0042` and does not match `/confirmed|returned|clear|matching/i`
  - Adapter level (`backend/packages/aws-adapters/src/reader.test.ts`, `FakeAws`): seed, erase, import, then overwrite the primary item without `restoredFrom`, with another `versionId`, and with `commandId: 'restore-other'`; assert the restore read (`readImport`, absent on unfixed code) is not PRESENT for each
  - Frontend trace (`backend/scripts/restore-trace.test.mjs`, new, `node:test`): change `test:scripts` in `backend/package.json` to `node --experimental-strip-types --test "scripts/*.test.mjs"`; import `../apps/api/dist/case-service.js` and `../apps/api/dist/case-stores.js` plus the unchanged `../../lib/trace.ts`, `../../lib/case.ts` and `../../lib/restore-evidence.ts`; for the foreign-item scenario assert `isCaseFile(after)`, `traceResult(before, after, { type: 'restore' }).confirmedReturn === false` with title "Restore received", `replayConfirmedReturn(after, 0) === null`, `compareRestoreReads(after)` finds the `restore` event and the read after it, and `outcome(evidence(after, 'primary'))` is `unverified`
  - Run on UNFIXED code (`npm run build -w @afterimage/api` before the script test)
  - **EXPECTED OUTCOME**: Test FAILS (a `return` event, primary `returned`, confirmed route in the trace)
  - Document counterexamples found
  - _Requirements: 1.1, 1.2, 2.1, 2.2, 2.3, 2.4_

- [x] 3. Write bug condition exploration test for an empty read after a successful import (D4)
  - **Property 1: Bug Condition** - An empty confirming read is unverified, never clear (design Property 1, no item)
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Surface the counterexample where ABSENT after an import becomes a verified-clear claim
  - **Scoped PBT Approach**: `isBugCondition` case `ConfirmingRead` with `importRecorded = true` and `item = NONE`
  - Service level (`restore-evidence.test.ts`, new test next to lines 119 to 129): writer override `importBackupToPrimary: async () => true`; assert the `restore` event is kept, no `return`, primary `{ finding: 'unreachable', checkedAt: null }`, journal `failed`, and the read's `detail` equals "Primary database read at {T} found no customer record after the import of snapshot SNP-0042. This location is unverified." with none of "confirmed", "returned", "clear", "matching"
  - Frontend trace (`backend/scripts/restore-trace.test.mjs`): the no-item scenario gives `confirmedReturn: false`, title "Restore received", null `replayConfirmedReturn`, primary outcome `unverified`
  - Run on UNFIXED code
  - **EXPECTED OUTCOME**: Test FAILS (primary `clear` with a `checkedAt`, detail "found no matching customer record")
  - Document counterexamples found
  - _Requirements: 1.7, 2.3, 2.16_

- [x] 4. Write bug condition exploration test for an interrupted `written` checkpoint (#35)
  - **Property 1: Bug Condition** - A retry at phase `read` decides from a direct read (design Property 4)
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Surface the counterexample where a retry gets `RESTORE_NOT_ALLOWED` while the primary holds this command's item
  - **Scoped PBT Approach**: `isBugCondition` case `RestoreRetry` with `journalPhase = 'read'` and `primaryBeforeWrite` = this command's item
  - In `backend/apps/api/src/case-service.test.ts`, add `CrashBeforeJournal('written')` whose `put` throws without storing the entry for that phase; count writer calls and conditional-write successes
  - First delivery of `restore-1` throws; the retry with the same `commandId` and `expectedRevision` must return `ok`, with the last two events `restore` then `return`, primary `returned` with `sourceId: 'backup'`, revision `expectedRevision + 1`, journal `verified`, exactly one successful primary write across both deliveries, and on the retry one detection read and one verifying read (2.10)
  - Run on UNFIXED code
  - **EXPECTED OUTCOME**: Test FAILS (retry answers `RESTORE_NOT_ALLOWED`, case stays at the earlier revision with primary `clear`)
  - Document counterexamples found
  - _Requirements: 1.5, 2.9, 2.10_

- [x] 5. Write bug condition exploration test for analytics after a recorded import (#36)
  - **Property 1: Bug Condition** - A recorded import always makes analytics pending (design Property 5)
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Surface the counterexample where analytics keeps `pendingCheck: false` after an import whose read did not confirm a return
  - **Scoped PBT Approach**: `isBugCondition` case `AnalyticsAfterImport` with `importRecorded = true` and `confirmingReadMatched = false`: failed read (`failReadsAfterNextImport()`), no item (`importBackupToPrimary: async () => true`), foreign item (`putOutOfBand(id, 'primary')` override)
  - In `case-service.test.ts` (or `restore-evidence.test.ts`): for each case assert analytics equals `{ ...analyticsBefore, pendingCheck: true }` (same `finding` and `checkedAt`)
  - Local failed-read control (2.14) in `backend/apps/api/src/handler.test.ts`: over HTTP, 200 with the `restore` event, primary `unreachable`, analytics `{ ...before, pendingCheck: true }`, no `return`; add the same scenario to `backend/scripts/restore-trace.test.mjs` (no confirmed route, analytics outcome `unverified`)
  - Run on UNFIXED code
  - **EXPECTED OUTCOME**: Test FAILS (analytics `pendingCheck: false`)
  - Document counterexamples found
  - _Requirements: 1.6, 2.13, 2.14_

- [x] 6. Write preservation property tests for restore, scan and refusal flows (BEFORE implementing fix)
  - **Property 2: Preservation** - Matching restores, scans and refusals are unchanged (design Properties 2 and 6)
  - **IMPORTANT**: Follow observation-first methodology: run the unfixed code on inputs where `isBugCondition` is false, record the outputs, then assert them
  - Observe and assert: full erase, scan, restore gives one `restore` then one `return` with today's detail text, primary `returned` with `sourceId: 'backup'` and `pendingCheck: false`, analytics finding kept with `pendingCheck: true`, journal `read`, `written`, `verified` (3.1)
  - Observe and assert: a failed confirming read keeps the `restore` event, no `return`, primary `unreachable` with `checkedAt: null`, the unchanged UNKNOWN detail text with no error code, journal `failed` (3.4); the analytics assertion is left out here because 2.13 replaces it
  - Observe and assert: an empty confirming read keeps the `restore` event, appends no `return`, journals `failed` (3.3; finding and detail are left to task 3)
  - Observe and assert: CMD-10 resume from `written`, `verified` and `failed` with no import and one verifying read; a crash at the `read` checkpoint before the write imports exactly once on retry; a journal entry for another case is ignored (3.5, existing `CrashOnceJournal` tests)
  - Observe and assert: replay of a saved command without store reads or writes, `reused` for another body, 409 for a stale revision (3.6)
  - Observe and assert: every `RESTORE_NOT_ALLOWED` refusal (primary not clear, backup not found) leaves the case, its revision and analytics, including `pendingCheck`, unchanged (3.7, 3.8)
  - Observe and assert: `erase-copy` sets `pendingCheck: true` and a later definite read sets the finding and clears it (3.13)
  - Enumeration (generated table): over sequences of up to three commands from `scan`, `inspect` (each store), `erase-primary`, `erase-copy`, `restore` that contain no recorded import, assert each returned `CaseFile` passes `parseCaseFile`, names the snapshot only as `SNP-0042`, and contains no seed version ID, record tag, ARN, account ID or raw error text (3.15)
  - Frontend trace (`backend/scripts/restore-trace.test.mjs`): the matched scenario gives `confirmedReturn: true` and a non-null `replayConfirmedReturn`; the failed-read scenario gives `confirmedReturn: false`
  - Lambda routes (`backend/apps/lambdas/src/routes.test.ts`, `FakeAws`): the restore flow still ends in `restore` then `return`, analytics pending, a later inspect `found`
  - Run tests on UNFIXED code
  - **EXPECTED OUTCOME**: Tests PASS (baseline behavior to preserve)
  - _Requirements: 3.1, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.13, 3.15_

- [x] 7. Write preservation property tests for store reads (BEFORE implementing fix)
  - **Property 2: Preservation** - Scan reads and well-formed snapshot classification are unchanged (design Property 2)
  - **IMPORTANT**: Follow observation-first methodology
  - Observe and assert (`reader.test.ts`, `FakeAws`): `read` of primary gives PRESENT for this case's subject and tag with and without `restoredFrom`, ABSENT for no item, UNKNOWN `RECORD_MISMATCH` for another identity or tag (3.2)
  - Enumeration over snapshot rows drawn only from well-formed, unambiguous rows ("own valid", "other valid" for a subject with another name and tag), sequences of length 0 to 3: assert PRESENT for exactly one own row, ABSENT for none, UNKNOWN `READ_INVALID` for more than one own row (3.9, 3.10, 3.11)
  - Observe and assert: `NoSuchVersion` and `NoSuchKey` give ABSENT, another S3 version ID gives `VERSION_MISMATCH`, another snapshot or case ID gives `RECORD_MISMATCH`, invalid JSON or an oversized body gives `READ_INVALID` (3.11; existing `reader.test.ts` and `sdk.test.ts` cases)
  - Observe and assert: primary and analytics reads send `GetItem` with `ConsistentRead: true` on the base table; an exact replica tombstone in analytics reads ABSENT (3.12)
  - Observe and assert: export classification (current version only, delete marker UNKNOWN, malformed rows `READ_INVALID`) (3.14)
  - Run tests on UNFIXED code
  - **EXPECTED OUTCOME**: Tests PASS (baseline behavior to preserve)
  - _Requirements: 3.2, 3.9, 3.10, 3.11, 3.12, 3.14_

- [x] 8. Fix #33: validate every snapshot row before classifying the backup

  - [x] 8.1 Validate rows in `readSnapshot` and `recognizeSnapshot`
    - In `backend/packages/aws-adapters/src/records.ts`, add `SUBJECT_ID = /^[A-Z]{3}-[0-9]{4}$/`, `MAX_NAME_CHARS = 128` and `normalizeName` (NFKC, trim, collapse whitespace, lowercase), kept module-internal except for tests
    - Add the `recordTag` parameter to `readSnapshot(body, caseId, recordTag)` and `recognizeSnapshot(body, caseId, recordTag)`; run the checks in the design order: document `READ_INVALID`, `mismatch`, `SNAPSHOT_ROW_INVALID` (exactly the keys `subjectId`, `name`, `recordTag`, each in its accepted shape), `SNAPSHOT_ROW_AMBIGUOUS` (another subject with this normalized name or this record tag), more than one own row `READ_INVALID`, then `record` or `absent`
    - `recognizeSnapshot` returns `{ invalid: code }` carrying the code
    - _Bug_Condition: isBugCondition(X) for BackupRead: wellFormedDocument AND EXISTS row : rowInvalid(row) OR rowAmbiguous(row, seed)_
    - _Expected_Behavior: reader.read(backup) = UNKNOWN(code) with code IN {SNAPSHOT_ROW_INVALID, SNAPSHOT_ROW_AMBIGUOUS}_
    - _Preservation: well-formed, unambiguous snapshots keep PRESENT, ABSENT and the document-level codes (3.9 to 3.11)_
    - _Requirements: 2.5, 2.6, 3.9, 3.10, 3.11_

  - [x] 8.2 Pass the record tag from the reader and the writer
    - `backend/packages/aws-adapters/src/reader.ts` backup branch calls `recognizeSnapshot(got.body, caseId, seed.recordTag)`; `fromRecognized` maps `{ invalid: code }` to UNKNOWN with that code for backup and keeps `READ_INVALID` for other stores
    - `backend/packages/aws-adapters/src/writer.ts` `importBackupToPrimary` calls `readSnapshot(got.body, id, ref.recordTag)` and returns false before `PutItem` for an invalid or ambiguous snapshot
    - Rebuild `@afterimage/aws-adapters` and dependents
    - _Requirements: 2.5, 2.6, 2.7, 2.8_

  - [x] 8.3 Add unit and enumeration tests for snapshot rows
    - `records.test.ts`: each row rule (missing key, non-string per key, extra key, bad subject-ID pattern, over-long name, control characters, non-object `42`, `null`, `[]`), ambiguity by exact name, normalized name and tag, invalid taking precedence over ambiguous, unchanged document-level codes
    - Enumeration over every row sequence of length 0 to 3 from the full design alphabet: ABSENT only when every row is "other valid", PRESENT only for exactly one "own valid" with all other rows "other valid", never ABSENT or PRESENT when any row is invalid or ambiguous; every code matches `^[A-Za-z0-9_]{1,64}$`
    - `reader.test.ts` and `sdk.test.ts`: the backup read returns the new codes; `writer.test.ts`: no `PutItem` for an invalid or ambiguous snapshot
    - _Requirements: 2.5, 2.6, 2.8_

  - [x] 8.4 Verify bug condition exploration test for #33 now passes
    - **Property 1: Expected Behavior** - Unreadable or ambiguous snapshot rows are never ABSENT
    - **IMPORTANT**: Re-run the SAME test from task 1 - do NOT write a new test
    - **EXPECTED OUTCOME**: Test PASSES (confirms #33 is fixed)
    - _Requirements: 2.5, 2.6, 2.7, 2.8_

  - [x] 8.5 Verify preservation tests still pass
    - **Property 2: Preservation** - Scan reads and well-formed snapshot classification are unchanged
    - **IMPORTANT**: Re-run the SAME tests from tasks 6 and 7 - do NOT write new tests
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - _Requirements: 3.9, 3.10, 3.11, 3.14_

- [x] 9. Fix #32 and D4: a dedicated restore-verification read that checks the import reference

  - [x] 9.1 Add `ImportRead` and `StoreReader.readImport` to the contracts
    - In `backend/packages/contracts/src/case-stores.ts`, add `ImportRead` (`PRESENT`, `ABSENT`, `FOREIGN` with `errorCode`, `UNKNOWN` with `errorCode`) and `readImport(caseId, seed, commandId): Promise<ImportRead>` with its doc comment (primary only, strongly consistent, `seed.snapshotVersionId` and `commandId` are the expected reference); update the module comment
    - Rebuild `@afterimage/contracts`, then `aws-adapters` and `api`
    - _Requirements: 2.1, 2.2, 2.4_

  - [x] 9.2 Implement `recognizeImportedItem` and `readImport` in the AWS adapters
    - `records.ts`: `recognizeImportedItem(item, caseId, seed, commandId)` per the design pseudocode (ABSENT, `READ_INVALID`, FOREIGN `RECORD_MISMATCH`, `IMPORT_REF_MISSING`, `IMPORT_REF_MISMATCH`, PRESENT)
    - `reader.ts`: `readImport` parses `caseId`, `seed` and `commandId` (`parseCommandId`) before any client call, sends one `GetItem` on the customers table with the case key and `ConsistentRead: true` under `withDeadline`, maps a non-object response to `READ_INVALID` and errors to UNKNOWN with `safeErrorCode`; export `Object.freeze({ read, readImport })`
    - `backend/apps/lambdas/src/route.ts`: add `readImport: refuse` to `unavailable.stores.reader`
    - No IAM change: same `dynamodb:GetItem` on the `Customers` base table under statement `ReadPrimaryAndReplica`; do not edit `infra/`
    - _Bug_Condition: isBugCondition(X) for ConfirmingRead: importRecorded AND (item = NONE OR (sameKeyCaseSubjectTag AND NOT ownImport))_
    - _Expected_Behavior: readImport is PRESENT only for ownImport(item, caseId, seed, commandId)_
    - _Preservation: `read` and its scan and inspect semantics unchanged (3.2, 3.12)_
    - _Requirements: 2.1, 2.2, 2.4, 3.2, 3.12_

  - [x] 9.3 Track import provenance in the in-memory fake
    - `backend/apps/api/src/case-stores.ts`: keep `importRef` per case (`null` at seed, `{ commandId, versionId: seed.snapshotVersionId }` on import, deleted on primary removal); extend `putOutOfBand(caseId, store, ref?)` so a primary item defaults to no reference
    - `reader.readImport`: UNKNOWN `STORE_UNREACHABLE` when primary is down (covers `failReadsAfterNextImport`), UNKNOWN `CASE_NOT_SEEDED`, ABSENT, FOREIGN `IMPORT_REF_MISSING`, FOREIGN `IMPORT_REF_MISMATCH`, PRESENT
    - _Requirements: 2.1, 2.2, 2.4_

  - [x] 9.4 Add `Verifier.observeImport`
    - `backend/apps/api/src/verifier.ts`: return `{ store: 'primary', state, checkedAt, errorCode? }`; a throw (including a reader without `readImport`) becomes UNKNOWN with `codeOf`, an unknown shape UNKNOWN `READ_INVALID`, codes outside `SAFE_CODE` become `READ_FAILED` (FOREIGN keeps its state)
    - _Requirements: 2.1, 2.2, 2.4_

  - [x] 9.5 Use the restore read for the confirming read in `CaseService`
    - `backend/apps/api/src/case-service.ts`: after the import is recorded, call `verifier.observeImport(caseId, seed, commandId)` and pass it to a new `recordImportRead(obs, snapshotRef)`: PRESENT appends the `return` event with today's title and detail and sets primary `returned`; ABSENT, FOREIGN and UNKNOWN set primary `unreachable` with `checkedAt: null` and append an `inspection` event "Primary database · Unverified" with the design's ABSENT, FOREIGN or unchanged UNKNOWN detail; no error code or `restoredFrom` value in `detail`
    - Remove the `afterRestore` argument from `record` (`present ? (returned stays returned : found) : clear`)
    - Leave the analytics line (`if (returned) … pendingCheck = true`) unchanged here; task 11 moves it
    - _Bug_Condition: ConfirmingRead case of isBugCondition_
    - _Expected_Behavior: expectedBehavior ConfirmingRead: restore kept, no return, primary unreachable with checkedAt null, unverified inspection detail, confirmedReturn false in the frontend trace_
    - _Preservation: matched restore, failed read, scan and inspect unchanged (3.1, 3.2, 3.3, 3.4)_
    - _Requirements: 2.1, 2.2, 2.3, 2.16, 3.1, 3.3, 3.4_

  - [x] 9.6 Update existing tests whose expectation this fix replaces
    - `backend/packages/aws-adapters/src/reader.test.ts` line 273: `Object.keys(reader)` becomes `['read', 'readImport']`
    - `backend/apps/api/src/case-service.test.ts`: `countedStores` and the seed-record test (about line 123) wrap `readImport` and record it as `'primary'`; lines 94 to 103 expect primary `unreachable` (the analytics change waits for task 11)
    - `backend/apps/api/src/restore-evidence.test.ts` lines 119 to 129: the detail becomes the ABSENT text, add primary `{ finding: 'unreachable', checkedAt: null }` and the forbidden-words check (the analytics assertion waits for task 11)
    - _Requirements: 2.16, 3.16_

  - [x] 9.7 Add unit, enumeration and integration tests for the restore read
    - Import read predicate enumeration (2 × 2 × 2 × 2 × 7 cases) run against both `recognizeImportedItem` and the in-memory fake: PRESENT if and only if every field matches, ABSENT if and only if no item, FOREIGN otherwise
    - `reader.test.ts`: `readImport` sends exactly one `GetItem` with `ConsistentRead: true` and the case key; PRESENT after a real import; FOREIGN for the seeded item; UNKNOWN for 403, throttling and time-out; throws `INVALID_COMMAND_ID` before any call
    - `sdk.test.ts`: wire request (table, key, `ConsistentRead: true`, verifier-role credentials), a PRESENT and a FOREIGN response
    - `verifier.test.ts`: `observeImport` normalization, a reader without `readImport` gives UNKNOWN, unsafe codes
    - `backend/apps/lambdas/src/routes.test.ts` (`FakeAws`): overwrite the primary item without `restoredFrom` between the import and the confirming read; no `return`, and `no-leak` checks pass (no version ID, no `restore-other`, no ARN)
    - `backend/scripts/restore-trace.test.mjs`: add the "other version" and "other command" scenarios using `putOutOfBand(id, 'primary', ref)`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.12, 3.15_

  - [x] 9.8 Verify bug condition exploration tests for #32 and D4 now pass
    - **Property 1: Expected Behavior** - Only this import's item confirms a return
    - **IMPORTANT**: Re-run the SAME tests from tasks 2 and 3 - do NOT write new tests
    - Build the API package before the script test
    - **EXPECTED OUTCOME**: Tests PASS (confirms #32 and D4 are fixed)
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.16_

  - [x] 9.9 Verify preservation tests still pass
    - **Property 2: Preservation** - Matching restores, scans and refusals are unchanged
    - **IMPORTANT**: Re-run the SAME tests from tasks 6 and 7 - do NOT write new tests
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.12, 3.15_

- [x] 10. Fix #35: read the primary before any write on a retry at phase `read`

  - [x] 10.1 Add the detection read to the restore branch
    - `backend/apps/api/src/case-service.ts`: when the journal entry is at `read`, after the unchanged `RESTORE_NOT_ALLOWED` precondition, call `verifier.observeImport` before any write: PRESENT records `written` with `writtenAt` = the probe's `checkedAt` and skips the import; ABSENT imports once as on a first delivery; FOREIGN rejects with 422 `RESTORE_CONFLICT`; UNKNOWN rejects with 422 `RESTORE_STATE_UNKNOWN`; both refusals throw `Rejected` before any mutation, so the case, revision, journal (`read`) and primary item are unchanged
    - The detection read appends no event and sets no finding; the verifying read stays a separate `observeImport` call
    - Update the module comment with the phase-`read` recovery; confirm the handler maps both new codes to 422 with a body holding only the code
    - _Bug_Condition: isBugCondition(X) for RestoreRetry: journalPhase = 'read' AND primaryBeforeWrite <> NONE_
    - _Expected_Behavior: expectedBehavior RestoreRetry: own item resumes with one successful write overall; FOREIGN gives RESTORE_CONFLICT; READ_FAILED gives RESTORE_STATE_UNKNOWN; case unchanged on refusal_
    - _Preservation: CMD-10 resume from `written`, `verified`, `failed`; crash at `read` before the write imports once; other-case entry ignored; replay, `reused` and 409 unchanged (3.5, 3.6, 3.7)_
    - _Requirements: 2.9, 2.11, 2.12, 2.17, 3.5, 3.6, 3.7_

  - [x] 10.2 Add tests for every retry branch
    - `case-service.test.ts`: own item then matched verifying read (2.9, 2.10); own item then failed verifying read gives one `restore`, no `return`, primary `unreachable`, journal `failed`, saved at `expectedRevision + 1` (2.12, D5; assert analytics `pendingCheck: true` only after task 11, mark it here as pending in the task notes); no item imports exactly once (3.5); foreign item (no reference, other command, other version) gives `RESTORE_CONFLICT` with the item, journal, case and revision unchanged (2.11); failed detection read gives `RESTORE_STATE_UNKNOWN` with no write and journal still `read`, and a later retry repeats the detection read (2.17); refusals assert `service.get(id)` equals the case before
    - `handler.test.ts`: the #35 retry over HTTP gives 200 with `restore` and `return`; a FOREIGN retry gives 422 `RESTORE_CONFLICT` with a body holding only the code; no response has `Set-Cookie`
    - `backend/scripts/restore-trace.test.mjs`: #35 recovery with a matched read (`confirmedReturn: true`) and with a failed verifying read (`confirmedReturn: false`, title "Restore received")
    - _Requirements: 2.3, 2.9, 2.10, 2.11, 2.12, 2.17, 3.5, 3.15_

  - [x] 10.3 Verify bug condition exploration test for #35 now passes
    - **Property 1: Expected Behavior** - A retry at phase `read` decides from a direct read
    - **IMPORTANT**: Re-run the SAME test from task 4 - do NOT write a new test
    - **EXPECTED OUTCOME**: Test PASSES (confirms #35 is fixed)
    - _Requirements: 2.9, 2.10_

  - [x] 10.4 Verify preservation tests still pass
    - **Property 2: Preservation** - Matching restores, scans and refusals are unchanged
    - **IMPORTANT**: Re-run the SAME tests from tasks 6 and 7 - do NOT write new tests
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - _Requirements: 3.5, 3.6, 3.7_

- [x] 11. Fix #36: set analytics `pendingCheck` when the import is recorded

  - [x] 11.1 Move the analytics recheck to the `restore` event
    - `backend/apps/api/src/case-service.ts`: replace `if (returned) find(file, 'analytics').pendingCheck = true` with `pendingCheck = true` right after the `restore` event is appended and before the verifying read; leave analytics `finding` and `checkedAt` unchanged; refused restores never reach this line
    - Update the module comment for the new CMD-11 trigger ("after a recorded import")
    - _Bug_Condition: isBugCondition(X) for AnalyticsAfterImport: importRecorded AND NOT confirmingReadMatched_
    - _Expected_Behavior: analytics(result) = { ...analytics(before), pendingCheck: true }_
    - _Preservation: refused imports leave analytics unchanged (3.8); `erase-copy` pending rules unchanged (3.13); matched restore already set pending (3.1)_
    - _Requirements: 2.12, 2.13, 2.14, 2.16, 3.1, 3.8, 3.13_

  - [x] 11.2 Update existing tests whose expectation this fix replaces
    - `restore-evidence.test.ts` lines 100 to 117: analytics `pendingCheck` becomes `true`, and the test asserts analytics `finding` and `checkedAt` equal the values before the restore; lines 119 to 129: add analytics `pendingCheck: true`
    - `case-service.test.ts` lines 94 to 103: analytics `pendingCheck: true`; the D5 test from 10.2 now asserts analytics pending
    - `handler.test.ts` line 345: rename to "keeps analytics' finding and sets pendingCheck when the verifying read fails" and expect `{ ...before, pendingCheck: true }`
    - _Requirements: 2.13, 3.16_

  - [x] 11.3 Add the remaining analytics and restore-outcome tests
    - Analytics after a recorded import (2.15): replica copied the restored item before the read gives `found` and clears `pendingCheck`; read before the replica applied the change gives `clear` at that read time; an UNKNOWN analytics read gives `unreachable` and leaves the location unverified
    - Restore outcomes enumeration (design Properties 1, 4, 5, 6): journal path {first delivery, retry at `read` with own item, retry at `read` with no item, resume at `written`} × confirming read {PRESENT, ABSENT, FOREIGN-missing, FOREIGN-version, FOREIGN-command, UNKNOWN}; assert a `return` exists if and only if the read is PRESENT, analytics is `{ ...before, pendingCheck: true }` in every case, at most one successful import, `parseCaseFile` passes, and the JSON contains no seed version ID, record tag or other command ID
    - _Requirements: 2.12, 2.13, 2.14, 2.15, 2.16, 3.8, 3.13, 3.15_

  - [x] 11.4 Verify all bug condition exploration tests now pass
    - **Property 1: Expected Behavior** - A recorded import always makes analytics pending
    - **IMPORTANT**: Re-run the SAME tests from task 5, and re-run tasks 1 to 4 - do NOT write new tests
    - **EXPECTED OUTCOME**: Tests PASS (confirms #36 is fixed and the earlier fixes still hold)
    - _Requirements: 2.13, 2.14_

  - [x] 11.5 Verify preservation tests still pass
    - **Property 2: Preservation** - Matching restores, scans and refusals are unchanged
    - **IMPORTANT**: Re-run the SAME tests from tasks 6 and 7 - do NOT write new tests
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - _Requirements: 3.1, 3.8, 3.13_

- [x] 12. Update spec 02 wording to match the fixed behavior
  - `.kiro/specs/02-deletion-replay/requirements.md`: replace CMD-9 with the design text (verifying read fails, finds no item, or finds an item whose identity, record tag or import reference does not match: `restore` kept, no `return`, primary `unreachable` with `checkedAt: null`); add the second CMD-10 sentence (retry at `read` reads primary first; own item resumes, no item imports once, another operation's item 422 `RESTORE_CONFLICT`, failed read 422 `RESTORE_STATE_UNKNOWN`, refusal changes neither case nor revision); replace CMD-11 (analytics `pendingCheck: true` when an import is recorded, whatever the verifying read finds; refused restore leaves analytics unchanged; only PRESENT or ABSENT clears it) (#32, #35, #36)
  - `.kiro/specs/02-deletion-replay/design.md`: Restore flow step 4 compares with the seeded snapshot version and the command ID and treats no item as unverified; new step 6 for the retry at `read` with its detection read; the CMD-11 decision says "after an import is recorded"
  - `.kiro/specs/02-deletion-replay/tasks.md`: replace task 8 with the design text and leave it `[ ]`; check it only after the CMD-11 tests from 11.2 and 11.3 pass in the task 14 run
  - Task 5 and task 6 notes: state that the import-reference match on the verifying read (CMD-8) and the "another subject or tag, and wrong source" cases (CMD-9) are covered by this spec and its tests; check task 5 or task 6 only if every open item in it is then covered by a passing test (task 5 still lists conditional import by `VersionId`, CMD-7, which this spec does not cover, so it stays unchecked unless that is already proven)
  - Task 11 note: change "after a verified `return`" to "after a recorded import"
  - `backend/docs/ARCHITECTURE.md`: add one sentence on the restore-verification read only if the file describes the verifying read
  - Do not edit `docs/backend-contract.md` or `docs/backend-handoff.md`
  - _Requirements: 2.9, 2.11, 2.13, 2.15, 2.16, 2.17, 3.16_

- [x] 13. Record the verified work in `backend/docs/BUILD_LOG.md`
  - Add one dated entry for the Kiro spec `restore-verification-integrity-fix` (issues #32, #33, #35, #36): the bug conditions reproduced by tasks 1 to 5 with their observed counterexamples, the fixes, the spec 02 wording changes, and the exact commands run with their pass counts from task 14
  - State that the evidence is local tests only (Vitest in-memory stores, `FakeAws`, `node:test` trace script); make no AWS deploy claim and no AWS evidence claim; note that a re-run of evaluation row 5 on `AfterimageDev` needs owner approval and was not done
  - Use synthetic IDs only; no ARNs, account IDs or raw error text
  - _Requirements: 3.15, 3.16_

- [x] 14. Checkpoint - Ensure all tests pass
  - From `backend/`: `npm run build -w @afterimage/contracts`, `npm run build -w @afterimage/aws-adapters`, `npm run build -w @afterimage/api`, then `npm run build`, `npm run typecheck` and `npm test` (workspaces, then `test:scripts` with `--experimental-strip-types`, including `scripts/restore-trace.test.mjs`)
  - From the repository root: `npm test` (frontend suite, unchanged) as the regression check for 3.16
  - Confirm no frontend file changed: `git status --porcelain` and `git diff --name-only` (against the branch base) list nothing under `app/`, `components/`, `lib/`, `public/`, `tests/`, the root `package.json` or `docs/backend-contract.md`
  - Confirm no new dependency (`backend/package-lock.json` and workspace `package.json` files gain no package; no `fast-check`), no change under `backend/infra/`, and no IAM change
  - No test is skipped or disabled; all exploration tests from tasks 1 to 5 and preservation tests from tasks 6 and 7 pass
  - Ensure all tests pass, ask the user if questions arise
  - _Requirements: 3.16_
