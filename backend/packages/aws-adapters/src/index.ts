/**
 * AWS store adapters for the four case stores (spec 06 task 4; AWS-1, AWS-2, AWS-6).
 *
 * STATUS: implemented and tested against hand-written fake clients and an in-process fake HTTP
 * handler only. Nothing here has been run against real AWS. Evidence of real behavior needs a
 * deployed sandbox, which needs the owner's explicit approval (spec 06 AWS-9, tasks 8 and 9).
 *
 * Layout (matches `infra/lib/afterimage-stack.ts`):
 * - primary: Customers table, `pk` = `CASE#{caseId}`, `sk` = `SUBJECT#CUS-0713`, TTL attribute `expiresAt`.
 * - analytics: CustomerAnalytics table, same key. Filled by the replica Lambda (task 6), not by the seed.
 * - export: `cases/{caseId}/exports/customers.csv` in the one versioned bucket `BUCKET_NAME`.
 * - backup: `cases/{caseId}/snapshots/SNP-0042.json` in the same bucket, read by the `VersionId`
 *   recorded at seed.
 *
 * Callers pass only a case ID (the exact 22-character format the API generates), an allowlisted store
 * ID, the server-held `SeedRecord` and, for a restore, the command ID. Table names, the bucket and the
 * verifier role ARN come from the Lambda environment. The reader (`reader.ts`) and writer (`writer.ts`)
 * are built from separate clients; the reader's clients sign with the assumed `VerifierRole`.
 *
 * Case state (spec 06 task 5, `case-state.ts`): case file, revision, command log and restore journal
 * on the Cases table (`CASES_TABLE`), `pk` = `CASE#{caseId}` with `sk` = `STATE`, `COMMAND#{commandId}`
 * or `RESTORE#{commandId}`. Tested against a fake table and the fake HTTP handler only.
 *
 * Replica (spec 06 task 6, `replica.ts`): applies Customers stream records to CustomerAnalytics with a
 * conditional PutItem guarded by the zero-padded stream sequence number; a REMOVE leaves a tombstone.
 * Tested against a fake table and the fake HTTP handler only.
 *
 * Active-case cap (spec 06 task 7, `active-cases.ts`): one lease item on the Cases table, `pk` =
 * `ACTIVE_CASES`, `sk` = `LEASES`, changed by read, modify and version-conditioned PutItem. Tested
 * against a fake table and the fake HTTP handler only.
 */
export * from './active-cases.js';
export * from './case-state.js';
export * from './config.js';
export * from './credentials.js';
export * from './errors.js';
export * from './keys.js';
export * from './log.js';
export type * from './ports.js';
export * from './reader.js';
export * from './replica.js';
export {
  customerItem,
  exportCsv,
  parseSeedRecord,
  recognizeExport,
  recognizeItem,
  recognizeSnapshot,
  restoredItem,
  snapshotJson,
} from './records.js';
export * from './sdk.js';
export * from './writer.js';
