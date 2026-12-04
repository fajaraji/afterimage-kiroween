/**
 * The fictional payloads written at seed and how a read recognizes them. A read reports PRESENT only
 * for this case's subject with this case's record tag; a record with another identity or tag is not
 * evidence either way and becomes UNKNOWN `RECORD_MISMATCH`.
 */
import type { ImportRead, SeedRecord } from '@afterimage/contracts';
import { AdapterInputError } from './errors.js';
import { SNAPSHOT_ID, SUBJECT, customerKey } from './keys.js';

/** S3 version IDs are opaque; this admits the characters S3 uses and rejects S3's literal `null`. */
const VERSION_ID = /^[A-Za-z0-9._+/=-]{1,1024}$/;
const RECORD_TAG = /^[A-Za-z0-9_-]{8,64}$/;
/** Objects the seed writes are a few hundred bytes. Anything larger is not one of them. */
export const MAX_OBJECT_CHARS = 64 * 1024;

export function isVersionId(value: unknown): value is string {
  return typeof value === 'string' && value !== 'null' && VERSION_ID.test(value);
}

export function parseSeedRecord(value: unknown): SeedRecord {
  const v = value as Partial<SeedRecord> | null;
  if (
    typeof v !== 'object' || v === null ||
    !isVersionId(v.exportVersionId) || !isVersionId(v.snapshotVersionId) ||
    typeof v.recordTag !== 'string' || !RECORD_TAG.test(v.recordTag)
  ) {
    throw new AdapterInputError('INVALID_SEED_RECORD');
  }
  return { exportVersionId: v.exportVersionId, snapshotVersionId: v.snapshotVersionId, recordTag: v.recordTag };
}

export function isRecordTag(value: unknown): value is string {
  return typeof value === 'string' && RECORD_TAG.test(value);
}

export type Recognized = 'present' | 'absent' | 'mismatch' | 'invalid';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// ---- primary and analytics items ----

/**
 * Attributes the replica Lambda (spec 06 task 6, `replica.ts`) adds to analytics items.
 * `replicaSeq` is the stream sequence number of the change it applied, zero-padded to
 * `SEQUENCE_DIGITS` digits so that DynamoDB's string comparison orders it like the number.
 * `replicaRemoved: true` marks a tombstone: the primary item was removed.
 */
export const REPLICA_SEQUENCE_ATTRIBUTE = 'replicaSeq';
export const REPLICA_REMOVED_ATTRIBUTE = 'replicaRemoved';
/** DynamoDB Streams sequence numbers have 21 to 40 decimal digits (StreamRecord API reference). */
export const SEQUENCE_DIGITS = 40;
const SEQUENCE_KEY = /^[0-9]{40}$/;
const TOMBSTONE_ATTRIBUTES = ['expiresAt', 'pk', REPLICA_REMOVED_ATTRIBUTE, REPLICA_SEQUENCE_ATTRIBUTE, 'sk'].sort().join(',');

/**
 * True only for the exact item the replica writes when the primary item is removed: the case key, the
 * sequence guard, `replicaRemoved: true` and `expiresAt`, and no other attribute. It holds no attribute
 * of the record (name, record tag, case or subject attribute), so the analytics read counts it as
 * ABSENT. Its key still names the case and the fictional subject ID until it expires.
 */
export function isReplicaTombstone(item: unknown, caseId: string): boolean {
  if (!isObject(item)) return false;
  const key = customerKey(caseId);
  return (
    Object.keys(item).sort().join(',') === TOMBSTONE_ATTRIBUTES &&
    item.pk === key.pk &&
    item.sk === key.sk &&
    item[REPLICA_REMOVED_ATTRIBUTE] === true &&
    typeof item[REPLICA_SEQUENCE_ATTRIBUTE] === 'string' &&
    SEQUENCE_KEY.test(item[REPLICA_SEQUENCE_ATTRIBUTE]) &&
    Number.isSafeInteger(item.expiresAt)
  );
}

/**
 * The seeded primary item. The replica Lambda (spec 06 task 6) copies it from the stream, attributes
 * included, adds `replicaSeq` and replaces `expiresAt` with its own.
 */
export function customerItem(caseId: string, recordTag: string, expiresAt: number): Record<string, unknown> {
  return {
    ...customerKey(caseId),
    caseId,
    subjectId: SUBJECT.id,
    name: SUBJECT.name,
    recordTag,
    synthetic: true,
    expiresAt,
  };
}

export function recognizeItem(item: unknown, caseId: string, recordTag: string): Recognized {
  if (item === undefined) return 'absent';
  if (!isObject(item)) return 'invalid';
  const key = customerKey(caseId);
  const sameSubject = item.pk === key.pk && item.sk === key.sk && item.caseId === caseId && item.subjectId === SUBJECT.id;
  return sameSubject && item.recordTag === recordTag ? 'present' : 'mismatch';
}

/** True if the primary item names exactly this import: the snapshot, its version and the importing command. */
export function namesImport(item: unknown, expected: { snapshotVersionId: string; commandId: string }): boolean {
  if (!isObject(item) || !isObject(item.restoredFrom)) return false;
  const from = item.restoredFrom;
  return from.snapshotId === SNAPSHOT_ID && from.versionId === expected.snapshotVersionId && from.commandId === expected.commandId;
}

/**
 * Classifies the primary item read after a restore. PRESENT only when the item is this case's record
 * and its `restoredFrom` names this snapshot, its version and this command. A matching record without
 * that reference (or with another one) is FOREIGN: something other than this import wrote it.
 */
export function recognizeImportedItem(item: unknown, caseId: string, seed: SeedRecord, commandId: string): ImportRead {
  if (item === undefined) return { state: 'ABSENT' };
  if (!isObject(item)) return { state: 'UNKNOWN', errorCode: 'READ_INVALID' };
  if (recognizeItem(item, caseId, seed.recordTag) !== 'present') return { state: 'FOREIGN', errorCode: 'RECORD_MISMATCH' };
  if (item.restoredFrom === undefined) return { state: 'FOREIGN', errorCode: 'IMPORT_REF_MISSING' };
  const from = item.restoredFrom;
  if (
    !isObject(from) ||
    from.snapshotId !== SNAPSHOT_ID ||
    from.versionId !== seed.snapshotVersionId ||
    from.commandId !== commandId
  ) {
    return { state: 'FOREIGN', errorCode: 'IMPORT_REF_MISMATCH' };
  }
  return { state: 'PRESENT' };
}

// ---- export object (CSV) ----

const EXPORT_HEADER = 'case_id,customer_id,name,record_tag';

export function exportCsv(caseId: string, recordTag: string): string {
  return `${EXPORT_HEADER}\n${caseId},${SUBJECT.id},${SUBJECT.name},${recordTag}\n`;
}

/** Finds the subject's row in an export. A well-formed export without the row means the subject is absent from it. */
export function recognizeExport(body: string, caseId: string, recordTag: string): Recognized {
  if (body.length > MAX_OBJECT_CHARS) return 'invalid';
  const lines = body.split(/\r?\n/).filter((l) => l !== '');
  if (lines[0] !== EXPORT_HEADER) return 'invalid';
  let mismatch = false;
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    if (cells.length !== 4) return 'invalid';
    const [rowCase, rowSubject, , rowTag] = cells;
    if (rowSubject !== SUBJECT.id) continue;
    if (rowCase === caseId && rowTag === recordTag) return 'present';
    mismatch = true;
  }
  return mismatch ? 'mismatch' : 'absent';
}

// ---- snapshot object (JSON) ----

export interface SnapshotRecord {
  subjectId: string;
  name: string;
  recordTag: string;
}

export function snapshotJson(caseId: string, recordTag: string): string {
  const record: SnapshotRecord = { subjectId: SUBJECT.id, name: SUBJECT.name, recordTag };
  return JSON.stringify({ snapshotId: SNAPSHOT_ID, caseId, synthetic: true, records: [record] });
}

export type SnapshotInvalidCode = 'READ_INVALID' | 'SNAPSHOT_ROW_INVALID' | 'SNAPSHOT_ROW_AMBIGUOUS';

export type SnapshotRead =
  | { kind: 'absent' | 'mismatch' }
  | { kind: 'invalid'; code: SnapshotInvalidCode }
  | { kind: 'record'; record: SnapshotRecord };

/** Row shape rules. Module-internal except for tests. */
export const SUBJECT_ID = /^[A-Z]{3}-[0-9]{4}$/;
export const MAX_NAME_CHARS = 128;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
const ROW_KEYS = ['name', 'recordTag', 'subjectId'].join(',');

/** NFKC, trim, collapse whitespace to one space, lowercase. */
export function normalizeName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (!isObject(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

function rowInvalid(row: unknown): boolean {
  if (!isPlainObject(row) || Object.keys(row).sort().join(',') !== ROW_KEYS) return true;
  const { subjectId, name, recordTag } = row;
  return (
    typeof subjectId !== 'string' || !SUBJECT_ID.test(subjectId) ||
    typeof name !== 'string' || name.length < 1 || name.length > MAX_NAME_CHARS || CONTROL_CHARS.test(name) ||
    typeof recordTag !== 'string' || !RECORD_TAG.test(recordTag)
  );
}

/** Call only on rows that passed `rowInvalid`. */
function rowAmbiguous(row: Record<string, unknown>, recordTag: string): boolean {
  return (
    row.subjectId !== SUBJECT.id &&
    (normalizeName(row.name as string) === normalizeName(SUBJECT.name) || row.recordTag === recordTag)
  );
}

/** Parses a snapshot and returns the subject's record from it, if any. First failing check wins. */
export function readSnapshot(body: string, caseId: string, recordTag: string): SnapshotRead {
  if (body.length > MAX_OBJECT_CHARS) return { kind: 'invalid', code: 'READ_INVALID' };
  let doc: unknown;
  try {
    doc = JSON.parse(body);
  } catch {
    return { kind: 'invalid', code: 'READ_INVALID' };
  }
  if (!isObject(doc) || !Array.isArray(doc.records)) return { kind: 'invalid', code: 'READ_INVALID' };
  if (doc.snapshotId !== SNAPSHOT_ID || doc.caseId !== caseId) return { kind: 'mismatch' };
  const rows: unknown[] = doc.records;
  if (rows.some(rowInvalid)) return { kind: 'invalid', code: 'SNAPSHOT_ROW_INVALID' };
  const valid = rows as Record<string, unknown>[];
  if (valid.some((r) => rowAmbiguous(r, recordTag))) return { kind: 'invalid', code: 'SNAPSHOT_ROW_AMBIGUOUS' };
  const own = valid.filter((r) => r.subjectId === SUBJECT.id);
  if (own.length > 1) return { kind: 'invalid', code: 'READ_INVALID' };
  const [r] = own;
  if (!r) return { kind: 'absent' };
  return { kind: 'record', record: { subjectId: SUBJECT.id, name: r.name as string, recordTag: r.recordTag as string } };
}

export type RecognizedSnapshot = 'present' | 'absent' | 'mismatch' | { invalid: SnapshotInvalidCode };

export function recognizeSnapshot(body: string, caseId: string, recordTag: string): RecognizedSnapshot {
  const s = readSnapshot(body, caseId, recordTag);
  if (s.kind === 'invalid') return { invalid: s.code };
  if (s.kind !== 'record') return s.kind;
  return s.record.recordTag === recordTag ? 'present' : 'mismatch';
}

/** The primary item written by a restore: the payload read from the snapshot version, plus where it came from. */
export function restoredItem(
  caseId: string,
  record: SnapshotRecord,
  source: { snapshotVersionId: string; commandId: string },
  expiresAt: number,
): Record<string, unknown> {
  return {
    ...customerKey(caseId),
    caseId,
    subjectId: record.subjectId,
    name: record.name,
    recordTag: record.recordTag,
    synthetic: true,
    restoredFrom: { snapshotId: SNAPSHOT_ID, versionId: source.snapshotVersionId, commandId: source.commandId },
    expiresAt,
  };
}
