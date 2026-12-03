/**
 * Server-side key derivation (spec 06 task 4; AWS-1, AWS-6). Every table key and object key is built
 * here from a validated case ID and fixed constants. Nothing in a key comes from a request except the
 * case ID, and that must match the exact format the API generates.
 */
import { AdapterInputError } from './errors.js';

/** The one fictional subject in every case (`lib/case.ts`). */
export const SUBJECT = Object.freeze({ id: 'CUS-0713', name: 'Evelyn Marlow' });
/** Snapshot reference shown in event detail. */
export const SNAPSHOT_ID = 'SNP-0042';

/**
 * Case IDs are 16 random bytes in base64url, exactly 22 characters, as `apps/api/src/case-service.ts`
 * generates them (`randomBytes(16).toString('base64url')`, 128 bits). The pattern admits no `/`, `#`,
 * `.`, whitespace or non-ASCII character, so an ID cannot leave its key partition or object prefix.
 */
export const CASE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export const STORE_IDS = ['primary', 'analytics', 'export', 'backup'] as const;
export type AdapterStoreId = (typeof STORE_IDS)[number];

/** Same shape as the command envelope's `commandId` (`apps/api/src/handler.ts`). */
const COMMAND_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function parseCaseId(value: unknown): string {
  if (typeof value !== 'string' || !CASE_ID_PATTERN.test(value)) throw new AdapterInputError('INVALID_CASE_ID');
  return value;
}

export function parseStoreId(value: unknown): AdapterStoreId {
  if (typeof value !== 'string' || !(STORE_IDS as readonly string[]).includes(value)) throw new AdapterInputError('STORE_NOT_ALLOWED');
  return value as AdapterStoreId;
}

export function parseCommandId(value: unknown): string {
  if (typeof value !== 'string' || !COMMAND_ID_PATTERN.test(value)) throw new AdapterInputError('INVALID_COMMAND_ID');
  return value;
}

/** DynamoDB key of an item in the Customers, CustomerAnalytics or Cases table. */
export interface TableKey {
  pk: string;
  sk: string;
}
/** Key of the subject's item in the Customers (primary) and CustomerAnalytics tables. */
export type CustomerKey = TableKey;

const casePartition = (caseId: string) => `CASE#${parseCaseId(caseId)}`;

export const customerKey = (caseId: string): CustomerKey => ({
  pk: casePartition(caseId),
  sk: `SUBJECT#${SUBJECT.id}`,
});

/** Cases table: the case file, seed record, revision and last command of one case. */
export const caseStateKey = (caseId: string): TableKey => ({ pk: casePartition(caseId), sk: 'STATE' });
/** Cases table: one logged command, kept for replay after a later command. */
export const commandLogKey = (caseId: string, commandId: string): TableKey => ({
  pk: casePartition(caseId),
  sk: `COMMAND#${parseCommandId(commandId)}`,
});
/** Cases table: the restore journal entry of one restore command. */
export const restoreJournalKey = (caseId: string, commandId: string): TableKey => ({
  pk: casePartition(caseId),
  sk: `RESTORE#${parseCommandId(commandId)}`,
});

/** Every object of one case lives under this prefix in the bucket. */
export const casePrefix = (caseId: string): string => `cases/${parseCaseId(caseId)}/`;
/** The export store: one CSV object per case. */
export const exportKey = (caseId: string): string => `${casePrefix(caseId)}exports/customers.csv`;
/** The backup store: one snapshot object per case, read by the `VersionId` recorded at seed. */
export const snapshotKey = (caseId: string): string => `${casePrefix(caseId)}snapshots/${SNAPSHOT_ID}.json`;
