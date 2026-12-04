# Restore Verification Integrity Bugfix Design

## Overview

Four defects in the restore and verify path let the case file claim more than a direct store read proved (#32, #33, #36) or lose a claim that a read could prove (#35). The fix stays in the backend and keeps the browser contract as it is: `CaseFile` version 1, the three routes, the status codes, and the frontend files at the repository root are unchanged.

The approach:

1. **#32 and D4.** A dedicated restore-verification read, `StoreReader.readImport(caseId, seed, commandId)`, reads the primary with `GetItem` and `ConsistentRead: true` and reports PRESENT only when the item names this case, subject and record tag and its `restoredFrom` names `SNP-0042`, the snapshot version recorded at seed and this restore's `commandId`. Any other item is FOREIGN, no item is ABSENT, and a failed read is UNKNOWN. The case service uses it for every read that follows an import. Anything except PRESENT sets primary `unreachable`. `scan` and `inspect` keep using `read` and their current semantics (3.2).
2. **#33.** `readSnapshot` validates every row of the snapshot version and detects rows that name another subject but carry this subject's name or this case's record tag. Both cases return UNKNOWN with a short diagnostic code, never ABSENT.
3. **#35.** When a retry finds its journal entry still at `read`, the service does a detection read with `readImport` before any write. This command's item means the earlier delivery imported, so the service records `written` and continues at the verifying read (the CMD-10 path). No item means it imports as on a first delivery. Another operation's item refuses the command with 422 `RESTORE_CONFLICT`. A failed read refuses it with 422 `RESTORE_STATE_UNKNOWN`. The case and its revision are unchanged on either refusal.
4. **#36.** Analytics gets `pendingCheck: true` right after the `restore` event is appended, before the verifying read, so it holds whatever that read finds. A refused restore leaves analytics unchanged.

IAM does not change. `readImport` makes the same `dynamodb:GetItem` call on the `Customers` base table, signed by the verifier role, that `read` already makes for primary (`infra/lib/afterimage-stack.ts`, statement `ReadPrimaryAndReplica`). No deploy, bootstrap or AWS spend is part of this spec. A re-run of evaluation row 5 on the deployed stack needs owner approval and is recorded in `backend/docs/BUILD_LOG.md` only if it happens.

## Glossary

- **Bug_Condition (C)**: the set of restore and read situations in which the current code reports more than the read proved, or refuses a restore that a read could resume. Formalized in `isBugCondition` below.
- **Property (P)**: the required result for inputs in C, stated in `expectedBehavior` and in Correctness Properties 1, 3, 4 and 5.
- **Preservation**: every input outside C keeps its current result: findings, events, journal phases, refusal codes, revisions and frontend trace (Properties 2 and 6).
- **Import reference**: the `restoredFrom` attribute the writer puts on the primary item it imports (`records.ts` `restoredItem`): `{ snapshotId: 'SNP-0042', versionId: <seed.snapshotVersionId>, commandId: <restore commandId> }`. It is server-side only. It never appears in a `CaseFile`, event `detail` or log.
- **Confirming (verifying) read**: the strongly consistent primary read made after an import is recorded. Its result decides between a `return` event and an unverified `inspection` event.
- **Detection read**: a `readImport` made on a retry whose journal entry is at `read`, before any write. It only decides control flow. It is not recorded as an event and sets no finding.
- **FOREIGN**: a `readImport` result for an item at the case's primary key that this import did not write: another identity, another record tag, or a missing or different import reference.
- **Recorded import**: a restore for which the service appends the `restore` event ("Backup restored"). That happens when the import write returned success in this invocation, when the journal entry is at `written` or a later phase, or when the detection read found this command's item.
- **`CaseService.run` restore branch**: `backend/apps/api/src/case-service.ts` lines 277 to 299.
- **`record`**: the closure in `CaseService.run` (line 228) that turns one `Observation` into a finding and an event.
- **`readSnapshot` / `recognizeSnapshot`**: `backend/packages/aws-adapters/src/records.ts` lines 140 to 162. The reader uses them for backup reads and the writer uses them for the import.
- **Frontend trace logic**: `lib/trace.ts` (`traceResult`, `replayConfirmedReturn`), `lib/case.ts` (`isCaseFile`, `outcome`, `evidence`) and `lib/restore-evidence.ts` (`compareRestoreReads`). This spec reads these files and does not change them.

## Bug Details

### Bug Condition

Each of the four issues has its own trigger. In each case the code either takes a partial read as proof or loses track of a write it made:

- **#32 and D4:** the confirming read uses `read(caseId, 'primary', seed)`, whose PRESENT (`recognizeItem`, `records.ts` line 91) checks key, case, subject and record tag only. `record(obs, afterRestore)` then turns PRESENT into a `return` event. ABSENT becomes `clear` with a `checkedAt` (line 240), which is a verified-clear claim about a primary the import said it filled.
- **#33:** `readSnapshot` (line 150) keeps only rows that are objects with `subjectId === 'CUS-0713'`. Every other row is skipped, so a row with this subject's name or record tag under a missing, malformed or different `subjectId` leaves the snapshot ABSENT.
- **#35:** on a retry with the journal at `read`, the service imports again. The conditional write fails on the item the first delivery wrote, and `importBackupToPrimary` returns false, which becomes `RESTORE_NOT_ALLOWED`.
- **#36:** `if (returned) find(file, 'analytics').pendingCheck = true` (line 295) ties the analytics recheck to a confirmed return instead of to the import.

**Formal Specification:**
```
TYPE Scenario =
    ConfirmingRead { importRecorded: boolean, item: PrimaryItem | NONE | READ_FAILED,
                     seed: SeedRecord, commandId: string }
  | BackupRead     { snapshot: SnapshotDocument, seed: SeedRecord }
  | RestoreRetry   { journalPhase: 'read' | 'written' | 'verified' | 'failed' | NONE,
                     primaryBeforeWrite: PrimaryItem | NONE | READ_FAILED, commandId: string }
  | AnalyticsAfterImport { importRecorded: boolean, confirmingReadMatched: boolean }

FUNCTION ownImport(item, caseId, seed, commandId)
  RETURN item.pk = 'CASE#' + caseId AND item.sk = 'SUBJECT#CUS-0713'
     AND item.caseId = caseId AND item.subjectId = 'CUS-0713' AND item.recordTag = seed.recordTag
     AND isObject(item.restoredFrom)
     AND item.restoredFrom.snapshotId = 'SNP-0042'
     AND item.restoredFrom.versionId = seed.snapshotVersionId
     AND item.restoredFrom.commandId = commandId
END FUNCTION

FUNCTION rowInvalid(row)
  RETURN NOT isPlainObject(row)
      OR keys(row) <> {subjectId, name, recordTag}
      OR NOT matches(row.subjectId, /^[A-Z]{3}-[0-9]{4}$/)
      OR NOT (isString(row.name) AND 1 <= length(row.name) <= 128 AND noControlChars(row.name))
      OR NOT matches(row.recordTag, /^[A-Za-z0-9_-]{8,64}$/)
END FUNCTION

FUNCTION rowAmbiguous(row, seed)
  RETURN row.subjectId <> 'CUS-0713'
     AND (normalizeName(row.name) = normalizeName('Evelyn Marlow') OR row.recordTag = seed.recordTag)
END FUNCTION

FUNCTION isBugCondition(X)
  INPUT: X of type Scenario
  OUTPUT: boolean

  CASE X OF
    ConfirmingRead:                                   // #32, D1, D4
      RETURN X.importRecorded
         AND ( X.item = NONE
            OR (X.item is an object AND sameKeyCaseSubjectTag(X.item, X.seed)
                AND NOT ownImport(X.item, X.caseId, X.seed, X.commandId)) )
    BackupRead:                                       // #33, D2
      RETURN wellFormedDocument(X.snapshot) AND sameSnapshotAndCase(X.snapshot)
         AND EXISTS row IN X.snapshot.records : rowInvalid(row) OR rowAmbiguous(row, X.seed)
    RestoreRetry:                                     // #35, D3
      RETURN X.journalPhase = 'read' AND X.primaryBeforeWrite <> NONE
    AnalyticsAfterImport:                             // #36
      RETURN X.importRecorded AND NOT X.confirmingReadMatched
  END CASE
END FUNCTION
```

`normalizeName` applies Unicode NFKC, trims, collapses internal whitespace to one space and lowercases. A row named `" evelyn  MARLOW "` under another subject ID is therefore ambiguous.

### Examples

- **#32, missing reference.** After the import, the primary holds `{pk, sk, caseId, subjectId: 'CUS-0713', name, recordTag: seed.recordTag, synthetic, expiresAt}` without `restoredFrom`. Current: `return` event, primary `returned`, frontend "Backup vault → Primary database · Record returned". Expected: an `inspection` event "Primary database · Unverified", primary `unreachable`, `checkedAt: null`, frontend "Restore received".
- **#32, other version or command.** `restoredFrom.versionId` is another version of the snapshot key, or `restoredFrom.commandId` is `restore-other`. The current and expected results are the same as in the previous example.
- **D4, no item.** `importBackupToPrimary` reports true and the confirming read finds nothing. Current: primary `clear` with `checkedAt`, detail "...found no matching customer record after the import of snapshot SNP-0042." Expected: primary `unreachable`, `checkedAt: null`, detail "Primary database read at T found no customer record after the import of snapshot SNP-0042. This location is unverified."
- **#33, ambiguous row.** The `records` array of the snapshot version is `[{ subjectId: 'CUS-0999', name: 'Evelyn Marlow', recordTag: 'other-tag-1' }]`. Current: ABSENT, backup `clear`. Expected: UNKNOWN `SNAPSHOT_ROW_AMBIGUOUS`, backup `unreachable`.
- **#33, malformed row.** The array is `[{ name: 'Evelyn Marlow', recordTag: seed.recordTag }]` (no `subjectId`), or `[42]`. Current: ABSENT. Expected: UNKNOWN `SNAPSHOT_ROW_INVALID`.
- **#35.** The journal `put` for `written` throws after the conditional `PutItem` succeeded. The retry with the same `commandId` and revision gets 422 `RESTORE_NOT_ALLOWED`, while the case still says primary `clear`. Expected: a detection read finds this command's item, the journal moves to `written`, and the case is saved at revision + 1 with `restore` and then `return`.
- **#36.** `failReadsAfterNextImport()`, then `restore`. Current: analytics keeps `pendingCheck: false`. Expected: analytics keeps its finding and `checkedAt` and gets `pendingCheck: true`.
- **Edge, D5.** The journal is at `written` (or the detection read found this command's item) and the verifying read fails. Expected: one `restore` event, no `return`, primary `unreachable`, analytics pending, journal `failed`, case saved.
- **Edge, 2.17.** The journal is at `read` and the detection read fails. Expected: 422 `RESTORE_STATE_UNKNOWN`, no write, no events, journal still `read`, case unchanged.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- A restore whose confirming read returns this import's item: one `restore` event, then one `return` event with the current detail text, primary `returned` with `sourceId: 'backup'` and `pendingCheck: false`, analytics' finding kept with `pendingCheck: true`, and the journal phases `read`, `written`, `verified` (3.1).
- `scan` and `inspect` of primary through `read`: PRESENT for this case's subject and tag with or without `restoredFrom`, ABSENT for no item, UNKNOWN `RECORD_MISMATCH` for another identity or tag (3.2).
- A failed confirming read: the same detail text, `unreachable`, `checkedAt: null`, no error code in `detail`, journal `failed` (3.4). The only addition is analytics `pendingCheck: true` (2.13).
- CMD-10 resume from `written`, `verified` or `failed`, with no import and one verifying read. A crash at `read` before the write still imports exactly once on retry. A journal entry for another case is ignored (3.5).
- Replay of a saved command, `reused` for another body, 409 for a stale revision (3.6).
- Precondition refusals: 422 `RESTORE_NOT_ALLOWED`, the conditional import write, and no change to the case or analytics on refusal (3.7, 3.8).
- Backup classification of a well-formed snapshot: one own row PRESENT, no own row and no ambiguous row ABSENT, `NoSuchVersion` and `NoSuchKey` ABSENT, `VERSION_MISMATCH`, `RECORD_MISMATCH`, `READ_INVALID` (3.9 to 3.11).
- `GetItem` with `ConsistentRead: true` on base tables, the replica tombstone rule, `erase-copy` pending rules, export classification (3.12 to 3.14).
- `CaseFile` v1 validity, the `SNP-0042` naming, and no version IDs, other command IDs, ARNs, account IDs or raw error text in responses (3.15).
- The frontend files and suites are unchanged (3.16).

**Scope:**
Inputs outside the bug condition must keep their current results. That covers:
- Every command other than `restore`, and every read other than the confirming read and the backup read.
- Restores whose confirming read matches this import, or fails outright.
- First deliveries, and retries whose journal entry is absent or at `written`, `verified` or `failed`.
- Well-formed snapshots whose rows are all well formed and unambiguous.

## Hypothesized Root Cause

The code paths in Bug Details confirm the causes, so these are findings rather than guesses. The exploratory tests below must reproduce each one before the fix.

1. **Confirming read shares the scan read's predicate (#32, D4).** `Verifier.observe` calls `StoreReader.read`, which has no parameter for the expected import (snapshot version and command). `recognizeItem` ignores `restoredFrom`, and `record` treats ABSENT after an import the same way as ABSENT in a scan (`clear`).
   - The writer already stores the reference (`restoredItem`). Only the read side does not check it.
   - Changing `read` would change `scan` and `inspect` semantics, which 3.2 forbids.
2. **Snapshot reader filters before it validates (#33).** `readSnapshot` filters rows on `r.subjectId === SUBJECT.id` before it checks their shape, so malformed and ambiguous rows never reach a check. It also has no record tag, so it cannot detect a tag under another subject.
3. **Retry at `read` assumes no write happened (#35).** The `else` branch of the restore journal check treats a `read` entry like a missing one and imports. A failed conditional write is indistinguishable from a precondition refusal because `importBackupToPrimary` returns a bare boolean, and the service never reads the primary to find out.
4. **Analytics recheck tied to the wrong event (#36).** CMD-11 and its implementation trigger on `return`, but the replica stream reacts to the primary write, which the `restore` event records.

## Correctness Properties

Property 1: Bug Condition - Only this import's item confirms a return

_For any_ restore whose import is recorded and whose confirming `readImport` returns anything other than an item that names this case, subject, record tag, `SNP-0042`, the seed's snapshot version and this restore's `commandId` (no item, a FOREIGN item, or a failed read), the fixed `CaseService` SHALL keep the `restore` event, SHALL append no `return` event, SHALL set primary `unreachable` with `checkedAt: null`, SHALL record an `inspection` event whose `detail` names the store, the UTC read time and `SNP-0042` and contains none of "confirmed", "returned", "clear" or "matching", and the existing frontend logic applied to the returned `CaseFile` SHALL give `confirmedReturn: false`, the title "Restore received" and a null `replayConfirmedReturn`.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.16**

Property 2: Preservation - Matching restores, scans and refusals are unchanged

_For any_ input where the bug condition does NOT hold (a restore whose confirming read returns this import's item, a confirming read that fails, any `scan` or `inspect`, any refused restore, any first delivery or retry with the journal absent or past `read`, any well-formed and unambiguous snapshot), the fixed code SHALL produce the same findings, events and detail text, journal phases, refusal codes, revisions and frontend trace as the original code, except for analytics `pendingCheck` after a recorded import (Property 5).

**Validates: Requirements 3.1, 3.2, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14**

Property 3: Bug Condition - Unreadable or ambiguous snapshot rows are never ABSENT

_For any_ snapshot body whose document is well formed and names this case and `SNP-0042`, and whose `records` array holds at least one row that fails the row shape (`SNAPSHOT_ROW_INVALID`) or names another subject with this subject's normalized name or this case's record tag (`SNAPSHOT_ROW_AMBIGUOUS`), the fixed reader SHALL return UNKNOWN with that code, which matches `^[A-Za-z0-9_]{1,64}$`. The case service SHALL then set backup `unreachable` with `checkedAt: null`, the frontend `outcome` SHALL give `unverified`, and the writer SHALL refuse the import, which the service answers with 422 and no store write.

**Validates: Requirements 2.5, 2.6, 2.7, 2.8**

Property 4: Bug Condition - A retry at phase `read` decides from a direct read

_For any_ restore retry with the same `commandId` and `expectedRevision` whose journal entry is at `read`, the fixed service SHALL read the primary with `readImport` before any write and SHALL:
- for this command's item, write nothing, record `written`, append one `restore` and then one `return` (when the verifying read matches), save at `expectedRevision + 1` and journal `verified`;
- for no item, import exactly once;
- for a FOREIGN item, answer 422 `RESTORE_CONFLICT` and leave the item, the journal, the case and its revision unchanged;
- for a failed detection read, answer 422 `RESTORE_STATE_UNKNOWN` with nothing written or changed.

Across both deliveries there SHALL be at most one successful conditional primary write.

**Validates: Requirements 2.9, 2.10, 2.11, 2.12, 2.17, 3.5**

Property 5: Bug Condition - A recorded import always makes analytics pending

_For any_ command sequence that ends in a recorded import, whatever the confirming read finds, the fixed service SHALL set analytics `pendingCheck: true` and leave its `finding` and `checkedAt` unchanged. _For any_ refused restore, analytics SHALL be unchanged. A later `inspect` or `scan` of analytics SHALL clear `pendingCheck` only for PRESENT (`found`) or ABSENT (`clear`), and an UNKNOWN read SHALL leave it `unreachable` and unverified.

**Validates: Requirements 2.12, 2.13, 2.14, 2.15, 2.16, 3.8, 3.13**

Property 6: Preservation - Response hygiene and contract shape

_For any_ command sequence in the fixed service, including every refusal and recovery path above, each returned `CaseFile` SHALL pass `parseCaseFile` and the frontend `isCaseFile`, SHALL name the snapshot only as `SNP-0042`, and SHALL contain no seed version ID, record tag, `restoredFrom` value, other command ID, ARN, account ID or raw error text. Every refusal body SHALL contain only its short code.

**Validates: Requirements 3.15, 3.16**

## Fix Implementation

### Design decisions

| Question | Options | Choice and reason |
|---|---|---|
| How does the confirming read learn the expected snapshot version and command? | (a) Change `read` to check `restoredFrom` whenever present. (b) Add an optional `expect` argument to `read`. (c) Add a dedicated `readImport(caseId, seed, commandId)`. | (c). With (a), `scan` would treat an item carrying a reference differently, which breaks 3.2. With (b), one method would have two predicates and a caller could leave out the argument and get the weaker check. With (c), the expected version comes from the server-held `SeedRecord` (the writer imports exactly `seed.snapshotVersionId`), the command is the restore's own `commandId`, and nothing comes from the request. A reader without `readImport` throws, which the verifier turns into UNKNOWN, so it fails closed. |
| How is "another operation's item" told apart from a failed read? | (a) Compare error codes in the service. (b) A separate `FOREIGN` state. | (b). D3 needs a refusal for FOREIGN and D5 or 2.17 needs a different path for UNKNOWN. A distinct state keeps that control flow from depending on string codes. |
| How is the #35 gap recovered? | (a) Try the import first and read only if the conditional write fails. (b) Read first on a retry at `read`. (c) Change the writer to return `'written' \| 'exists' \| 'refused'`. | (b), as the owner suggested. A failed conditional write with (a) does not prove this command wrote the item. (c) changes the `StoreWriter` contract and both adapters without being needed. A first delivery has no journal entry, so it pays no extra read. |
| Is the detection read also the confirming read? | (a) One read for both. (b) Detection read, then the normal verifying read. | (b). After detection, the code path is exactly the CMD-10 resume from `written`, so there is one verification code path. The "Backup restored" event is logged only after a read has shown the write (D5), and a failed verifying read is then truthfully "imported, unverified" (2.12). Cost: one extra `GetItem` on this rare path. |
| Detection read fails (journal at `read`)? | (a) Log "Backup restored" anyway. (b) Refuse and keep the journal at `read`. | (b). The service cannot tell whether the earlier delivery wrote. Logging an import that may not have happened would be a claim without a read. Refusing changes nothing, and a later retry repeats the detection read. **This is the design's reading of D5, which says the event is logged when "the write is known to have happened". The owner should confirm it.** |
| `restore` event time on the detection path | The import write time is unknown. | `writtenAt` is the detection read's `checkedAt`: the first time the write was observed, which is at or after the real write and before the verifying read. The journal `written` entry stores the same value. |
| Snapshot row rules | Lenient (skip unknown keys) or strict. | Strict. Exactly the three keys the seed writes, each in its accepted shape. A row with an extra key could carry data the verifier cannot classify. |
| Property-based testing library | `fast-check` or generated tables. | Generated tables with exhaustive enumeration of finite mutation spaces in Vitest. Adding `fast-check` is a new dependency and needs owner approval (`backend/AGENTS.md`). The enumerations below are complete over their mutation sets. |

### Changes Required

**File**: `backend/packages/contracts/src/case-stores.ts`

**Interface**: `StoreReader`, new type `ImportRead`

**Specific Changes**:
1. **New result type.** Add:
   ```ts
   /** Result of the read that confirms or detects a restore import (spec 02 CMD-8 to CMD-10). */
   export type ImportRead =
     | { state: 'PRESENT' }                     // this case's item, written by this import
     | { state: 'ABSENT' }                      // no item at the case's primary key
     | { state: 'FOREIGN'; errorCode: string }  // an item this import did not write
     | { state: 'UNKNOWN'; errorCode: string }; // the read failed or returned something unreadable
   ```
2. **New method.** Add `readImport(caseId: string, seed: SeedRecord, commandId: string): Promise<ImportRead>` to `StoreReader`. Its doc comment says it reads the primary only, strongly consistent, and that `seed.snapshotVersionId` and `commandId` are the expected import reference.
3. **Docs.** Update the module comment: the caller names the command ID for a restore read as well as for the import.

**File**: `backend/packages/aws-adapters/src/records.ts`

**Functions**: new `recognizeImportedItem`, changed `readSnapshot` and `recognizeSnapshot`

**Specific Changes**:
1. **`recognizeImportedItem(item, caseId, seed, commandId): ImportRead`**:
   ```
   IF item = undefined                                        RETURN ABSENT
   IF NOT isObject(item)                                      RETURN UNKNOWN 'READ_INVALID'
   IF recognizeItem(item, caseId, seed.recordTag) <> present  RETURN FOREIGN 'RECORD_MISMATCH'
   IF item.restoredFrom = undefined                           RETURN FOREIGN 'IMPORT_REF_MISSING'
   ref := item.restoredFrom
   IF NOT isObject(ref) OR ref.snapshotId <> SNAPSHOT_ID
      OR ref.versionId <> seed.snapshotVersionId OR ref.commandId <> commandId
                                                              RETURN FOREIGN 'IMPORT_REF_MISMATCH'
   RETURN PRESENT
   ```
   A replica tombstone in primary fails `recognizeItem` and is FOREIGN, which matches the existing rule that a tombstone in primary is a mismatch.
2. **`readSnapshot(body, caseId, recordTag)`.** Add the `recordTag` parameter. Its result type becomes `{ kind: 'absent' } | { kind: 'mismatch' } | { kind: 'invalid'; code: 'READ_INVALID' | 'SNAPSHOT_ROW_INVALID' | 'SNAPSHOT_ROW_AMBIGUOUS' } | { kind: 'record'; record }`. The checks run in this order, and the first failure wins:
   1. The body is over 64 KiB, is not JSON, is not an object, or has no `records` array: `READ_INVALID` (unchanged).
   2. `snapshotId` or `caseId` differs: `mismatch` (unchanged).
   3. Any row has `rowInvalid(row)`: `SNAPSHOT_ROW_INVALID`.
   4. Any row has `rowAmbiguous(row, recordTag)`: `SNAPSHOT_ROW_AMBIGUOUS`.
   5. More than one row for `CUS-0713`: `READ_INVALID` (unchanged).
   6. Exactly one row for `CUS-0713`: `record`. No such row: `absent`.
3. **`recognizeSnapshot(body, caseId, recordTag)`.** Returns `present`, `absent` or `mismatch` as today, or `{ invalid: code }` carrying the code from `readSnapshot`. `fromRecognized` in `reader.ts` maps that to UNKNOWN with the code, and other stores keep `READ_INVALID`.
4. **Helpers.** Add `SUBJECT_ID = /^[A-Z]{3}-[0-9]{4}$/`, `MAX_NAME_CHARS = 128` and a `normalizeName` helper (NFKC, trim, collapse whitespace, lowercase). None of them is exported beyond the module's tests.

**File**: `backend/packages/aws-adapters/src/reader.ts`

**Function**: `createStoreReader`

**Specific Changes**:
1. **`readImport`.** It parses `caseId`, `seed` and `commandId` (`parseCommandId` from `keys.ts`) before any client call, so invalid input throws. It then runs `dynamo.getItem({ TableName: customersTable, Key: customerKey(id), ConsistentRead: true })` under the same `withDeadline`, checks the response shape (a non-object response is `READ_INVALID`) and returns `recognizeImportedItem`. Errors become UNKNOWN with `safeErrorCode`.
2. **Backup branch.** It calls `recognizeSnapshot(got.body, caseId, seed.recordTag)` and maps the new codes.
3. **Export.** `Object.freeze({ read, readImport })`. The module comment documents the restore read's scope.

**File**: `backend/packages/aws-adapters/src/writer.ts`

**Function**: `importBackupToPrimary`

**Specific Changes**:
1. **Snapshot check.** It calls `readSnapshot(got.body, id, ref.recordTag)`. An invalid or ambiguous snapshot returns false before `PutItem`, so the restore is refused with 422 `RESTORE_NOT_ALLOWED` and no store write (2.8). Through the API, the earlier backup read already set backup `unreachable`, so the precondition refuses first. This writer check is defense in depth. An S3 version's bytes cannot change, so the reader and the writer classify the same body.

**File**: `backend/apps/api/src/verifier.ts`

**Class**: `Verifier`

**Specific Changes**:
1. **`observeImport(caseId, seed, commandId): Promise<ImportObservation>`**, where `ImportObservation = { store: 'primary'; state: 'PRESENT' | 'ABSENT' | 'FOREIGN' | 'UNKNOWN'; checkedAt; errorCode? }`. It normalizes like `observe`: a throw, including a reader that lacks `readImport`, becomes UNKNOWN with `codeOf`; a result of unknown shape becomes UNKNOWN `READ_INVALID`; codes outside `SAFE_CODE` become `READ_FAILED`. FOREIGN with an unsafe code becomes FOREIGN `READ_FAILED`.

**File**: `backend/apps/api/src/case-stores.ts` (in-memory test fake)

**Specific Changes**:
1. **Provenance.** Keep `importRef: Map<caseId, { commandId; versionId } | null>` next to the store set. `seed` sets `null` (the seeded item has no reference). `importBackupToPrimary` sets `{ commandId, versionId: seed.snapshotVersionId }`. `remove(…, 'primary')` deletes the entry.
2. **`reader.readImport`.** A down primary gives UNKNOWN `STORE_UNREACHABLE`, an unseeded case UNKNOWN `CASE_NOT_SEEDED`, no primary ABSENT, a `null` reference FOREIGN `IMPORT_REF_MISSING`, a different command or version FOREIGN `IMPORT_REF_MISMATCH`, and a matching reference PRESENT. `failReadsAfterNextImport` covers `readImport`, because it marks the store down.
3. **Test switch.** Extend `putOutOfBand(caseId, store, ref?)` so that for `primary` a test can place a same-subject item with no reference or a chosen `{ commandId, versionId }`.

**File**: `backend/apps/api/src/case-service.ts`

**Function**: `CaseService.run`, restore branch, plus a new `recordImportRead` closure

**Specific Changes**:
1. **Restore flow.**
   ```
   entry := journal.get(caseId, commandId)
   base  := { caseId, commandId, snapshotRef: entry?.snapshotRef ?? 'SNP-0042' }
   IF entry AND entry.phase <> 'read' THEN                     // CMD-10, unchanged
     writtenAt := entry.writtenAt
   ELSE
     REQUIRE outcome(primary) = 'clear' AND outcome(backup) = 'found'
             ELSE reject 'RESTORE_NOT_ALLOWED'                 // unchanged, before any read or write
     imported := false
     IF entry (phase 'read') THEN                              // #35 retry
       probe := verifier.observeImport(caseId, seed, commandId)
       CASE probe.state OF
         PRESENT: writtenAt := probe.checkedAt
                  journal.put({ ...base, phase: 'written', writtenAt }); imported := true
         FOREIGN: reject 'RESTORE_CONFLICT'                    // D3: no write, journal stays 'read'
         UNKNOWN: reject 'RESTORE_STATE_UNKNOWN'               // 2.17
         ABSENT:  (fall through)                               // earlier delivery died before the write
     IF NOT imported THEN
       journal.put({ ...base, phase: 'read' })
       IF NOT writer.importBackupToPrimary(caseId, seed, commandId) THEN reject 'RESTORE_NOT_ALLOWED'
       writtenAt := now(); journal.put({ ...base, phase: 'written', writtenAt })
   // the import is recorded from here on
   primary.sourceId := 'backup'
   log('restore', 'Backup restored', 'Snapshot SNP-0042 was imported ...', 'backup', writtenAt)
   analytics.pendingCheck := true                              // #36, new CMD-11
   returned := recordImportRead(await verifier.observeImport(caseId, seed, commandId), base.snapshotRef)
   journal.put({ ...base, phase: returned ? 'verified' : 'failed', writtenAt })
   ```
   `Rejected` is thrown before anything is mutated, and `applyNow` throws away the cloned `next` on refusal, so the case and revision stay unchanged (CMD-12). The probe and the confirming read are two separate `observeImport` calls with separate `checkedAt` values.
2. **`recordImportRead(obs, snapshotRef)`.** This replaces the `afterRestore` argument of `record`, which goes back to plain scan and inspect use.
   - PRESENT: primary `returned`, `checkedAt := obs.checkedAt`, `pendingCheck := false`. It appends the `return` event with today's title and detail and returns true.
   - ABSENT, FOREIGN or UNKNOWN: primary `unreachable`, `checkedAt := null`, `pendingCheck` unchanged (it is false after a clear primary). It appends an `inspection` event titled "Primary database · Unverified", dated `obs.checkedAt`, with one of these details:
     - ABSENT: `Primary database read at {T} found no customer record after the import of snapshot {S}. This location is unverified.`
     - FOREIGN: `Primary database read at {T} found a customer record that the import of snapshot {S} did not write. This location is unverified.`
     - UNKNOWN: `Primary database read at {T} failed after the import of snapshot {S}. This location is unverified.` (unchanged)

     The error code and the `restoredFrom` values never go into `detail`. The function returns false.
3. **`record` simplification.** Without `afterRestore`, `item.finding = present ? (item.finding === 'returned' ? 'returned' : 'found') : 'clear'`, which is today's result for non-restore reads.
4. **Module comment.** Update CMD-11 ("after a recorded import") and describe the phase-`read` recovery.

**File**: `backend/apps/lambdas/src/route.ts`

**Specific Changes**:
1. **Unavailable ports.** Add `readImport: refuse` to `unavailable.stores.reader`. The create and get routes never call it.

**File**: `backend/package.json`

**Specific Changes**:
1. **`test:scripts`.** Change it to `node --experimental-strip-types --test "scripts/*.test.mjs"`, so a script test can import the frontend's `.ts` modules on Node 22 (CI pins 22; the flag is accepted and harmless on 24). `backend/scripts/local-frontend-check.mjs` already imports `../../lib/case.ts` this way.

**File**: `backend/scripts/restore-trace.test.mjs` (new)

**Purpose**: check the frontend trace against backend case files without editing frontend files. See Integration Tests.

**Files**: `.kiro/specs/02-deletion-replay/requirements.md`, `design.md`, `tasks.md`

**Specific Changes** (applied by an implementation task, in the same PR as the code):
1. **CMD-9** becomes: "IF the restore write succeeds but the verifying read fails, finds no item, or finds an item whose identity, record tag or import reference does not match this import, THEN THE SYSTEM SHALL keep the `restore` event, append no `return` event, set primary `unreachable` with `checkedAt: null`, and state the actual result in `detail` without a pass value."
2. **CMD-10** gets a second sentence: "WHEN a retry finds its journal entry at `read`, THE SYSTEM SHALL read the primary before any write: an item imported by this command resumes at verification, no item is imported once, another operation's item is refused with HTTP 422 `RESTORE_CONFLICT`, and a failed read is refused with HTTP 422 `RESTORE_STATE_UNKNOWN`; a refusal changes neither the case nor its revision."
3. **CMD-11** becomes: "THE analytics replica SHALL follow primary through DynamoDB Streams, including a restored record. WHEN an import is recorded (a `restore` event is appended), THE SYSTEM SHALL set analytics `pendingCheck: true` and SHALL NOT change its finding or `checkedAt`, whatever the verifying primary read finds, because the replica may copy the restored record. A refused restore SHALL leave analytics unchanged. A later `inspect` or `scan` SHALL report what a read finds, and only a PRESENT or ABSENT read clears `pendingCheck`."
4. **Design, Restore flow.** Step 4 says the verifying read compares with the seeded snapshot version and the command ID, and treats no item as unverified. New step 6 covers the retry at `read` with its detection read. The CMD-11 entry under "Decisions" says "after an import is recorded" instead of "after `return`".
5. **Task 8** becomes: "- [ ] 8. When an import is recorded (a `restore` event is appended), set analytics `pendingCheck: true` without changing its finding, whatever the verifying read finds. Test a matched return, a failed read, a missing item and a mismatched import reference, a refused restore (analytics unchanged), and that a later `inspect` reports the actual read. (CMD-11)" It is unchecked until those tests pass, then checked again.
6. **Task 5 and task 6 notes.** The import-reference match on the verifying read (CMD-8) and the "another subject or tag, and wrong source" cases (CMD-9) are covered by this spec. They are checked only after the tests pass.
7. **Task 11 note.** Change "after a verified `return`" to "after a recorded import".

**Tests changed because their expectation is replaced by this spec**:
- `backend/apps/api/src/restore-evidence.test.ts` lines 100 to 117 ("records a failed read after the import as unverified..."): `analytics.pendingCheck` changes from `false` to `true`, and the test also asserts analytics `finding` and `checkedAt` equal the values before the restore. Lines 119 to 129 ("...finds nothing..."): the detail becomes the ABSENT text above, and the test adds `primary` `{ finding: 'unreachable', checkedAt: null }`, analytics `pendingCheck: true` and the forbidden-words check.
- `backend/apps/api/src/case-service.test.ts` lines 94 to 103: analytics `pendingCheck` becomes `true`, and primary is `unreachable`. `countedStores` and the seed-record test (about line 123) wrap `readImport` as well as `read`. `countedStores` records `readImport` calls as `'primary'`, so the existing `reads toEqual(['primary'])` assertions keep meaning "one primary read".
- `backend/apps/api/src/handler.test.ts` line 345 ("leaves analytics untouched when the verifying read fails"): it is renamed "keeps analytics' finding and sets pendingCheck when the verifying read fails" and expects `{ ...before, pendingCheck: true }`.
- `backend/packages/aws-adapters/src/reader.test.ts` line 273: `Object.keys(reader)` becomes `['read', 'readImport']`.

**Documentation**: `backend/docs/BUILD_LOG.md` gets one entry for this Kiro spec and the local test results. `backend/docs/ARCHITECTURE.md` gets one sentence on the restore read, if it describes the verifying read. `docs/backend-contract.md` and the frontend files stay unchanged.

## Testing Strategy

### Validation Approach

The tests run in two phases. First, tests written against the unfixed code must fail and show each defect. Then the same tests, together with preservation tests written from observed current behavior, must pass on the fixed code. All tests are local: Vitest in `backend/` (`npm test`) and `node:test` for scripts. None of them calls AWS.

### Exploratory Bug Condition Checking

**Goal**: Surface counterexamples that demonstrate each bug BEFORE implementing the fix. Confirm or refute the root cause analysis. If we refute, we will need to re-hypothesize.

**Test Plan**: Use only the interfaces the unfixed code already has: `InMemoryCaseStores` with writer overrides, `FakeAws` in `packages/aws-adapters/src/testing`, the existing journal subclasses, and `records.ts` directly.

**Test Cases**:
1. **Foreign item confirms a return (#32)**: a writer override whose `importBackupToPrimary` calls `mem.putOutOfBand(id, 'primary')` (an item this import did not write) and returns true. Assert no `return` event. This fails on unfixed code with a `return` and primary `returned`.
2. **Reader ignores the reference (#32, adapter level)**: with `FakeAws`, seed, erase, import, then overwrite the primary item with `restoredFrom.commandId: 'restore-other'`. Assert that the restore read is not PRESENT. On unfixed code `read` returns PRESENT, and `readImport` does not exist yet.
3. **No item becomes clear (D4)**: `importBackupToPrimary: async () => true`. Assert primary is not `clear`. This fails on unfixed code.
4. **Ambiguous and malformed rows (#33)**: `recognizeSnapshot` on `[{ subjectId: 'CUS-0999', name: 'Evelyn Marlow', recordTag: 'zzzzzzzz' }]`, `[{ name: 'Evelyn Marlow', recordTag: TAG }]` and `[42]`. Assert that none is `absent`. All of them fail on unfixed code.
5. **Interrupted checkpoint (#35)**: a new `CrashBeforeJournal('written')` whose `put` throws without storing the entry for that phase. Run a first delivery, then a retry with the same `commandId` and revision. Assert `ok` with `restore` and then `return`. On unfixed code the retry gets `RESTORE_NOT_ALLOWED`.
6. **Analytics not pending (#36)**: `failReadsAfterNextImport()` and then `restore`. Assert analytics `pendingCheck: true`. This fails on unfixed code.

**Expected Counterexamples**:
- A `return` event and primary `returned` for an item without, or with another, `restoredFrom` (cause 1).
- `absent` for snapshots holding the subject's name or tag outside a well-formed own row (cause 2).
- 422 `RESTORE_NOT_ALLOWED` on a retry while the primary holds this command's item (cause 3).
- Analytics `pendingCheck: false` after a recorded import (cause 4).
- If any of these passes on unfixed code, re-examine the cause before writing the fix.

### Fix Checking

**Goal**: Verify that for all inputs where the bug condition holds, the fixed function produces the expected behavior.

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition(X) DO
  result := fixedSystem(X)
  ASSERT expectedBehavior(X, result)
END FOR

FUNCTION expectedBehavior(X, result)
  CASE X OF
    ConfirmingRead:
      RETURN result.events has the 'restore' event AND has no 'return' event after it
         AND primary(result) = { finding: 'unreachable', checkedAt: null }
         AND lastPrimaryRead(result).kind = 'inspection'
         AND lastPrimaryRead(result).detail names 'Primary database', a UTC time and 'SNP-0042'
         AND NOT lastPrimaryRead(result).detail MATCHES /confirmed|returned|clear|matching/i
         AND analytics(result).pendingCheck = true
         AND traceResult(before, result, restore).confirmedReturn = false
         AND replayConfirmedReturn(result, 0) = null
    BackupRead:
      RETURN reader.read(backup) = UNKNOWN(code) AND code IN {SNAPSHOT_ROW_INVALID, SNAPSHOT_ROW_AMBIGUOUS}
         AND afterScan.backup = { finding: 'unreachable', checkedAt: null }
         AND restore(afterScan) = 422 AND no PutItem on Customers
    RestoreRetry:
      CASE X.primaryBeforeWrite OF
        ownImport:   RETURN result.kind = 'ok' AND successfulPrimaryWrites = 1
                        AND kinds(lastTwo(result.events)) = ['restore', 'return']
                        AND result.revision = expectedRevision + 1 AND journal.phase = 'verified'
        FOREIGN:     RETURN result = rejected('RESTORE_CONFLICT') AND case unchanged
                        AND primary item unchanged AND journal.phase = 'read'
        READ_FAILED: RETURN result = rejected('RESTORE_STATE_UNKNOWN') AND case unchanged
                        AND no primary write AND journal.phase = 'read'
    AnalyticsAfterImport:
      RETURN analytics(result) = { ...analytics(before), pendingCheck: true }
  END CASE
END FUNCTION
```

### Preservation Checking

**Goal**: Verify that for all inputs where the bug condition does NOT hold, the fixed function produces the same result as the original function.

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT originalSystem(X) = fixedSystem(X)   // findings, events, detail, journal, codes, revision
END FOR
```

**Testing Approach**: Property-based testing is recommended for preservation checking because:
- It generates many test cases automatically across the input domain.
- It catches edge cases that manual unit tests might miss.
- It gives strong guarantees that behavior is unchanged for all non-buggy inputs.

Without a property-testing dependency, the "generation" is exhaustive enumeration over finite mutation sets (see Property-Based Tests), plus the existing example tests kept as they are.

**Test Plan**: Run the existing suites on unfixed code and record the results as the baseline. Capture the observable outputs of the non-buggy scenarios below as expected values. Then run the same assertions on fixed code.

**Test Cases**:
1. **Matched restore**: the full flow (erase, scan, restore) gives the same events, detail text, primary and journal as today. Analytics `pendingCheck: true` was already set on this path.
2. **Failed confirming read**: the same events, detail, primary and journal phase as today. The only new assertion is analytics `pendingCheck: true`.
3. **Scan and inspect of a restored primary**: `read` still gives PRESENT for an item with or without `restoredFrom` (`reader.test.ts` line 79, plus a new case without a reference).
4. **CMD-10 resumes**: the existing `CrashOnceJournal('written' | 'verified' | 'read')` tests and the other-case test pass with only the `countedStores` wrapper change.
5. **Refusals**: every `RESTORE_NOT_ALLOWED` test in `handler.test.ts` and `restore-evidence.test.ts` keeps its code, and the case and analytics stay unchanged.
6. **Well-formed snapshots**: the existing `reader.test.ts` and `sdk.test.ts` backup cases keep their results (`PRESENT`, `ABSENT`, `RECORD_MISMATCH`, `VERSION_MISMATCH`, `READ_INVALID`).
7. **Lambda routes**: the `routes.test.ts` restore flow over `FakeAws` still ends in `restore` then `return`, with analytics pending and a later inspect `found`.

### Unit Tests

- `records.test.ts` (new, or in `reader.test.ts`): `recognizeImportedItem` for absent, non-object, another case, subject or tag, missing `restoredFrom`, non-object `restoredFrom`, and each of the three reference fields wrong. `readSnapshot` for each row rule, ambiguity with exact and normalized names, ambiguity by tag, invalid taking precedence over ambiguous, and the unchanged document-level codes.
- `reader.test.ts`: `readImport` issues exactly one `GetItem` on the customers table with `ConsistentRead: true` and the case key. It is PRESENT after a real import, FOREIGN for the seeded item (no reference), UNKNOWN for each injected failure (403, throttling, time-out), and throws `INVALID_COMMAND_ID` before any call. The backup read returns the new codes.
- `sdk.test.ts`: the wire request of `readImport` (table, key, `ConsistentRead: true`, verifier-role credentials) and a PRESENT and a FOREIGN response.
- `writer.test.ts`: the import returns false with no `PutItem` for an invalid or ambiguous snapshot.
- `verifier.test.ts`: `observeImport` normalization, including a reader without `readImport` (UNKNOWN) and unsafe codes.
- `case-service.test.ts`: every restore branch of the new pseudocode, each asserting events, primary, analytics, journal phase, revision, and the import and read counts. Refusals assert `service.get(id)` equal to the case before.

### Property-Based Tests

All of these are enumerations in Vitest, with no new dependency:

- **Import read predicate**: the cross product of item presence × `caseId` {ok, other} × `subjectId` {ok, other} × `recordTag` {ok, other} × `restoredFrom` {missing, non-object, all ok, each field wrong in turn, all wrong}, which is 2 × 2 × 2 × 2 × 7 cases. Assert PRESENT if and only if every field matches, ABSENT if and only if there is no item, and FOREIGN otherwise. Run it against both `recognizeImportedItem` and the in-memory fake to keep the two in step.
- **Snapshot rows**: every sequence of length 0 to 3 drawn from a row alphabet: own valid, own with another tag, other valid, other with own name (exact, uppercase, padded whitespace), other with own tag, missing each key, a non-string for each key, an extra key, a bad subject-ID pattern, an over-long name, a non-object (`42`, `null`, `[]`). Assert ABSENT only when every row is "other valid", PRESENT only for exactly one "own valid" with every other row "other valid", and never ABSENT or PRESENT when any row is invalid or ambiguous.
- **Restore outcomes**: the cross product of journal path {first delivery, retry at `read` with own item, retry at `read` with no item, resume at `written`} × confirming read {PRESENT, ABSENT, FOREIGN-missing, FOREIGN-version, FOREIGN-command, UNKNOWN}. Assert that a `return` exists if and only if the read is PRESENT, that analytics is `{ ...before, pendingCheck: true }` in every recorded case, that there is at most one successful import, that `parseCaseFile` passes, and that the JSON contains none of the seed version IDs, the record tag or the other command ID (Properties 1, 4, 5, 6).

### Integration Tests

- **Handler level** (`handler.test.ts`, in-memory): the 2.14 failed-read control over HTTP gives 200, a `restore` event, primary `unreachable`, analytics pending and no `return`. The #35 retry over HTTP gives 200 with `restore` and `return`. The FOREIGN retry gives 422 `RESTORE_CONFLICT` with a body that holds only the code. No response has a `Set-Cookie` header.
- **Lambda routes** (`apps/lambdas/src/routes.test.ts`, `FakeAws`): between the import and the confirming read, the primary item is overwritten without `restoredFrom`. The result has no `return`, and the response passes `no-leak` checks: no version ID, no `restore-other`, no ARN.
- **Frontend trace on backend case files** (`backend/scripts/restore-trace.test.mjs`, `node:test`): it imports `../apps/api/dist/case-service.js` and `../apps/api/dist/case-stores.js` (built before tests in CI, see `.github/workflows/backend-ci.yml`; locally `npm run build -w @afterimage/api` first) and the unchanged `../../lib/trace.ts`, `../../lib/case.ts` and `../../lib/restore-evidence.ts`. For each scenario (matched, failed read, no item, missing reference, other version, other command, #35 recovery with a matched read, #35 recovery with a failed verifying read), it checks:
  - `isCaseFile(after)`;
  - `traceResult(before, after, { type: 'restore' }).confirmedReturn` and its title;
  - `replayConfirmedReturn(after, 0)`, null or not;
  - `compareRestoreReads(after)`: the `restore` event and the read after it;
  - `outcome(evidence(after, 'primary'))` and `outcome(evidence(after, 'analytics'))` give `unverified` except in the matched case.

  The existing frontend suites (`npm test` at the repository root) run unchanged as the regression check for 3.16.
- **AWS evaluation row 5** (`scripts/aws-evaluation.mjs`): not run by this spec. A re-run against `AfterimageDev` is a separate, owner-approved step, recorded in `backend/docs/BUILD_LOG.md`.
