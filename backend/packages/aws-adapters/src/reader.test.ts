import type { SeedRecord } from '@afterimage/contracts';
import { describe, expect, it } from 'vitest';
import { customerKey, exportKey, snapshotKey } from './keys.js';
import { createStoreReader } from './reader.js';
import { exportCsv, snapshotJson } from './records.js';
import { CASE_A, CASE_B, CONFIG, FakeAws, sdkError, type Fault } from './testing/fakes.js';
import { createStoreWriter } from './writer.js';

/** One fake account with a writer and a reader on separate port objects, as on AWS. */
async function setup(options: { timeoutMs?: number } = {}) {
  const aws = new FakeAws();
  const writer = createStoreWriter({ dynamo: aws.dynamoWrite(), s3: aws.s3Write() }, CONFIG);
  const reader = createStoreReader({ dynamo: aws.dynamoRead(), s3: aws.s3Read() }, CONFIG, options);
  const seed = await writer.seed(CASE_A);
  /** What the replica Lambda (task 6) would do: copy the primary item. */
  const replicate = () => aws.setItem(CONFIG.analyticsTable, aws.item(CONFIG.customersTable, customerKey(CASE_A))!);
  aws.calls.length = 0;
  return { aws, writer, reader, seed, replicate };
}

const ABSENT = { state: 'ABSENT' };
const PRESENT = { state: 'PRESENT' };
/** A stream sequence number as the replica stores it: zero-padded to 40 digits. */
const SEQ_KEY = '300000000000000000002'.padStart(40, '0');
const unknown = (errorCode: string) => ({ state: 'UNKNOWN', errorCode });

describe('primary and analytics reads (VERIFY-3)', () => {
  it('uses GetItem with ConsistentRead on the base table and the case key', async () => {
    const { aws, reader, seed, replicate } = await setup();
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(PRESENT);
    expect(await reader.read(CASE_A, 'analytics', seed)).toEqual(ABSENT);
    replicate();
    expect(await reader.read(CASE_A, 'analytics', seed)).toEqual(PRESENT);
    expect(aws.calls.map((c) => c.input)).toEqual([
      { TableName: CONFIG.customersTable, Key: customerKey(CASE_A), ConsistentRead: true },
      { TableName: CONFIG.analyticsTable, Key: customerKey(CASE_A), ConsistentRead: true },
      { TableName: CONFIG.analyticsTable, Key: customerKey(CASE_A), ConsistentRead: true },
    ]);
  });

  it('reads a replicated analytics copy that carries its sequence guard as PRESENT (spec 06 task 6)', async () => {
    const { aws, reader, seed } = await setup();
    const primary = aws.item(CONFIG.customersTable, customerKey(CASE_A))!;
    aws.setItem(CONFIG.analyticsTable, { ...primary, replicaSeq: SEQ_KEY, expiresAt: 1793451600 });
    expect(await reader.read(CASE_A, 'analytics', seed)).toEqual(PRESENT);
  });

  it('reads a replica tombstone in analytics as ABSENT, and only an exact tombstone (spec 06 task 6)', async () => {
    const { aws, reader, seed } = await setup();
    const tombstone = { ...customerKey(CASE_A), replicaSeq: SEQ_KEY, replicaRemoved: true, expiresAt: 1793451600 };
    aws.setItem(CONFIG.analyticsTable, tombstone);
    expect(await reader.read(CASE_A, 'analytics', seed)).toEqual(ABSENT);

    // Anything that is not exactly a tombstone is not evidence of absence.
    for (const notTombstone of [
      { ...tombstone, name: 'Evelyn Marlow' },
      { ...tombstone, recordTag: seed.recordTag },
      { ...tombstone, replicaRemoved: false },
      { ...tombstone, replicaRemoved: 'true' },
      { ...tombstone, replicaSeq: '300000000000000000002' },
      { ...tombstone, expiresAt: '1793451600' },
      { pk: tombstone.pk, sk: tombstone.sk, replicaSeq: SEQ_KEY, replicaRemoved: true },
    ]) {
      aws.setItem(CONFIG.analyticsTable, notTombstone);
      expect(await reader.read(CASE_A, 'analytics', seed), JSON.stringify(notTombstone)).toEqual(unknown('RECORD_MISMATCH'));
    }

    // The primary store never holds tombstones, so one there is not evidence of absence either.
    aws.setItem(CONFIG.customersTable, tombstone);
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(unknown('RECORD_MISMATCH'));
  });

  it('reads ABSENT after the erase and PRESENT again after a restore import', async () => {
    const { writer, reader, seed } = await setup();
    await writer.remove(CASE_A, 'primary', seed);
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(ABSENT);
    expect(await writer.importBackupToPrimary(CASE_A, seed, 'restore-1')).toBe(true);
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(PRESENT);
  });

  it('does not count a record with another identity or record tag as present or absent', async () => {
    const { aws, reader, seed } = await setup();
    const item = aws.item(CONFIG.customersTable, customerKey(CASE_A))!;
    aws.setItem(CONFIG.customersTable, { ...item, recordTag: 'tag-someone-else' });
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(unknown('RECORD_MISMATCH'));
    aws.setItem(CONFIG.customersTable, { ...item, caseId: CASE_B });
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(unknown('RECORD_MISMATCH'));
  });

  it('with an expected import, reads PRESENT only when restoredFrom names that snapshot version and command (CMD-8)', async () => {
    const { writer, reader, seed } = await setup();
    await writer.remove(CASE_A, 'primary', seed);
    expect(await writer.importBackupToPrimary(CASE_A, seed, 'restore-1')).toBe(true);
    const expected = { snapshotVersionId: seed.snapshotVersionId, commandId: 'restore-1' };
    expect(await reader.read(CASE_A, 'primary', seed, expected)).toEqual(PRESENT);
    expect(await reader.read(CASE_A, 'primary', seed, { ...expected, commandId: 'restore-2' })).toEqual(unknown('IMPORT_MISMATCH'));
    expect(await reader.read(CASE_A, 'primary', seed, { ...expected, snapshotVersionId: 'v-other' })).toEqual(unknown('IMPORT_MISMATCH'));
  });

  it('with an expected import, a matching record that names no import is not a match (CMD-8)', async () => {
    const { reader, seed } = await setup();
    // The seeded record is complete and matches identity and tag, but it was not imported by this restore.
    expect(await reader.read(CASE_A, 'primary', seed, { snapshotVersionId: seed.snapshotVersionId, commandId: 'restore-1' })).toEqual(unknown('IMPORT_MISMATCH'));
  });

  it('keeps two cases apart', async () => {
    const { aws, writer, reader, seed } = await setup();
    const b = await writer.seed(CASE_B);
    await writer.remove(CASE_A, 'primary', seed);
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(ABSENT);
    expect(await reader.read(CASE_B, 'primary', b)).toEqual(PRESENT);
    for (const c of aws.calls.filter((x) => x.op === 'getItem')) {
      expect([customerKey(CASE_A), customerKey(CASE_B)]).toContainEqual(c.input.Key);
    }
  });
});

describe('export read: current version, delete markers named (VERIFY-4)', () => {
  it('reads the current export object: PRESENT after seed, ABSENT after the erase deleted the seeded version', async () => {
    const { aws, writer, reader, seed } = await setup();
    expect(await reader.read(CASE_A, 'export', seed)).toEqual(PRESENT);
    await writer.remove(CASE_A, 'export', seed);
    expect(await reader.read(CASE_A, 'export', seed)).toEqual(ABSENT);
    expect(aws.calls.filter((c) => c.op === 'getObject').map((c) => c.input)).toEqual([
      { Bucket: CONFIG.bucketName, Key: exportKey(CASE_A) },
      { Bucket: CONFIG.bucketName, Key: exportKey(CASE_A) },
    ]);
  });

  it('never reports ABSENT when a delete marker hides the export, because older versions remain', async () => {
    const { aws, reader, seed } = await setup();
    aws.addDeleteMarker(CONFIG.bucketName, exportKey(CASE_A));
    expect(await reader.read(CASE_A, 'export', seed)).toEqual(unknown('DELETE_MARKER'));
  });

  it('never reports ABSENT for a 404 whose headers could not be seen', async () => {
    const { aws, reader, seed } = await setup();
    aws.faults.set('getObject', async () => ({ kind: 'missing', code: 'NoSuchKey', deleteMarker: undefined }));
    expect(await reader.read(CASE_A, 'export', seed)).toEqual(unknown('VERSION_SCOPE_UNKNOWN'));
  });

  it('reads an export without the subject row as ABSENT, a row with another tag as a mismatch and a broken file as invalid', async () => {
    const { aws, reader, seed } = await setup();
    const key = exportKey(CASE_A);
    aws.putVersion(CONFIG.bucketName, key, 'case_id,customer_id,name,record_tag\n');
    expect(await reader.read(CASE_A, 'export', seed)).toEqual(ABSENT);
    aws.putVersion(CONFIG.bucketName, key, exportCsv(CASE_A, 'tag-someone-else'));
    expect(await reader.read(CASE_A, 'export', seed)).toEqual(unknown('RECORD_MISMATCH'));
    aws.putVersion(CONFIG.bucketName, key, '<html>not an export</html>');
    expect(await reader.read(CASE_A, 'export', seed)).toEqual(unknown('READ_INVALID'));
  });
});

describe('backup read: the VersionId recorded at seed (VERIFY-4)', () => {
  it('reads the snapshot by its recorded VersionId', async () => {
    const { aws, reader, seed } = await setup();
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(PRESENT);
    expect(aws.calls.map((c) => c.input)).toEqual([{ Bucket: CONFIG.bucketName, Key: snapshotKey(CASE_A), VersionId: seed.snapshotVersionId }]);
  });

  it('still finds the recorded version when a delete marker is the current version of the key', async () => {
    const { aws, reader, seed } = await setup();
    aws.addDeleteMarker(CONFIG.bucketName, snapshotKey(CASE_A));
    expect(aws.versionsOf(CONFIG.bucketName, snapshotKey(CASE_A)).at(-1)!.deleteMarker).toBe(true);
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(PRESENT);
  });

  it('reads ABSENT (NoSuchVersion) once that exact version is deleted, even if a newer version exists', async () => {
    const { aws, writer, reader, seed } = await setup();
    aws.putVersion(CONFIG.bucketName, snapshotKey(CASE_A), snapshotJson(CASE_A, seed.recordTag));
    await writer.remove(CASE_A, 'backup', seed);
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(ABSENT);
  });

  it('does not accept a snapshot for another case or record tag, or an answer for another version', async () => {
    const { aws, reader, seed } = await setup();
    const answer = (body: string, versionId: string): Fault => async () => ({ kind: 'object', body, versionId });
    aws.faults.set('getObject', answer(snapshotJson(CASE_B, seed.recordTag), seed.snapshotVersionId));
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(unknown('RECORD_MISMATCH'));
    aws.faults.set('getObject', answer(snapshotJson(CASE_A, 'tag-someone-else'), seed.snapshotVersionId));
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(unknown('RECORD_MISMATCH'));
    aws.faults.set('getObject', answer(snapshotJson(CASE_A, seed.recordTag), 'v-other'));
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(unknown('VERSION_MISMATCH'));
    aws.faults.set('getObject', answer('{"snapshotId":', seed.snapshotVersionId));
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(unknown('READ_INVALID'));
  });
});

describe('backup read: snapshot rows (2.5, 2.6)', () => {
  it.each([
    ['an unreadable row', (tag: string) => [{ name: 'Evelyn Marlow', recordTag: tag }], 'SNAPSHOT_ROW_INVALID'],
    ['a non-object row beside the own row', (tag: string) => [{ subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: tag }, 42], 'SNAPSHOT_ROW_INVALID'],
    ['another subject with this name', () => [{ subjectId: 'CUS-0999', name: ' evelyn  MARLOW ', recordTag: 'zzzzzzzz' }], 'SNAPSHOT_ROW_AMBIGUOUS'],
    ['another subject with this record tag', (tag: string) => [{ subjectId: 'CUS-0999', name: 'Other Person', recordTag: tag }], 'SNAPSHOT_ROW_AMBIGUOUS'],
  ])('returns UNKNOWN for %s', async (_name, rows, code) => {
    const { aws, reader, seed } = await setup();
    const body = JSON.stringify({ snapshotId: 'SNP-0042', caseId: CASE_A, synthetic: true, records: rows(seed.recordTag) });
    aws.faults.set('getObject', async () => ({ kind: 'object', body, versionId: seed.snapshotVersionId }));
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(unknown(code));
  });
});

describe('failed reads are UNKNOWN, never ABSENT (VERIFY-2, VERIFY-6)', () => {
  const failures: Array<[string, Fault, string]> = [
    ['a denied read (403)', async () => { throw sdkError('AccessDenied', 403); }, 'AccessDenied'],
    ['a denied DynamoDB read', async () => { throw sdkError('AccessDeniedException', 400); }, 'AccessDeniedException'],
    ['throttling', async () => { throw sdkError('ThrottlingException', 400); }, 'ThrottlingException'],
    ['a missing bucket or table', async () => { throw sdkError('NoSuchBucket', 404); }, 'NoSuchBucket'],
    ['a generic error with an ARN in its message', async () => { throw new Error('arn:aws:s3:::afterimagedev-caseobjects 123456789012 down'); }, 'Error'],
    ['a thrown non-error', async () => { throw 'arn:aws:dynamodb:us-east-1:123456789012:table/x'; }, 'READ_FAILED'],
    ['an error with an unsafe name', async () => { throw Object.assign(new Error('x'), { name: 'denied on arn:aws:s3:::b' }); }, 'READ_FAILED'],
  ];

  it.each(failures)('%s, on every store', async (_name, fault, code) => {
    for (const store of ['primary', 'analytics', 'export', 'backup'] as const) {
      const { aws, reader, seed } = await setup();
      aws.faults.set('getItem', fault);
      aws.faults.set('getObject', fault);
      const read = await reader.read(CASE_A, store, seed);
      expect(read).toEqual(unknown(code));
      expect(JSON.stringify(read)).not.toMatch(/arn:|123456789012|down/);
    }
  });

  it.each([
    ['null', null],
    ['a string item', { Item: 'CUS-0713' }],
    ['an array item', { Item: [] }],
  ])('treats a malformed GetItem response (%s) as READ_INVALID', async (_name, response) => {
    const { aws, reader, seed } = await setup();
    aws.faults.set('getItem', async () => response);
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(unknown('READ_INVALID'));
  });

  it.each([
    ['null', null],
    ['an unknown kind', { kind: 'weird' }],
    ['a body that is not text', { kind: 'object', body: 42 }],
    ['a missing result with an unknown code', { kind: 'missing', code: 'Gone', deleteMarker: false }],
  ])('treats a malformed GetObject response (%s) as READ_INVALID', async (_name, response) => {
    for (const store of ['export', 'backup'] as const) {
      const { aws, reader, seed } = await setup();
      aws.faults.set('getObject', async () => response);
      expect(await reader.read(CASE_A, store, seed)).toEqual(unknown('READ_INVALID'));
    }
  });

  it('turns a read that hangs and ignores the abort signal into READ_TIMEOUT', async () => {
    const { aws, reader, seed } = await setup({ timeoutMs: 20 });
    aws.faults.set('getItem', () => new Promise(() => {}));
    const started = Date.now();
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(unknown('READ_TIMEOUT'));
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('aborts the request signal when the deadline passes', async () => {
    const { aws, reader, seed } = await setup({ timeoutMs: 20 });
    let signal: AbortSignal | undefined;
    aws.faults.set('getObject', (_input, s) => new Promise((_, reject) => {
      signal = s;
      s!.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(unknown('READ_TIMEOUT'));
    expect(signal?.aborted).toBe(true);
  });

  it('a read that answers before the deadline is not affected by it', async () => {
    const { reader, seed } = await setup({ timeoutMs: 50 });
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(PRESENT);
  });
});

describe('input and separation (VERIFY-7, AWS-6)', () => {
  it.each([
    ['a traversal case ID', ['../../../../etc/passwd', 'primary']],
    ['a case ID with a key separator', ['AAAAAAAAAAAAAAAAAAAAA#', 'primary']],
    ['an unknown store', [CASE_A, 'customers']],
    ['a store given as an ARN', [CASE_A, 'arn:aws:s3:::afterimagedev-caseobjects']],
  ])('throws before any client call for %s', async (_name, [caseId, store]) => {
    const { aws, reader, seed } = await setup();
    await expect(reader.read(caseId!, store as never, seed)).rejects.toThrow(/INVALID_CASE_ID|STORE_NOT_ALLOWED/);
    expect(aws.calls).toEqual([]);
  });

  it('throws before any client call for a seed record that names another key or version', async () => {
    const { aws, reader, seed } = await setup();
    for (const bad of [
      { ...seed, snapshotVersionId: 'null' },
      { ...seed, snapshotVersionId: '' },
      { ...seed, exportVersionId: 'v1?versionId=v2&x' },
      { ...seed, recordTag: 'x' },
      null,
    ]) {
      await expect(reader.read(CASE_A, 'backup', bad as SeedRecord)).rejects.toThrow('INVALID_SEED_RECORD');
    }
    expect(aws.calls).toEqual([]);
  });

  it('exposes only read and readImport, holds only read ports, and cannot be changed', () => {
    const aws = new FakeAws();
    const reader = createStoreReader({ dynamo: aws.dynamoRead(), s3: aws.s3Read() }, CONFIG);
    expect(Object.keys(reader)).toEqual(['read', 'readImport']);
    expect(Object.isFrozen(reader)).toBe(true);
    expect(Object.keys(aws.dynamoRead())).toEqual(['getItem']);
    expect(Object.keys(aws.s3Read())).toEqual(['getObject']);
  });

  it('rejects invalid config at construction', () => {
    const aws = new FakeAws();
    const ports = { dynamo: aws.dynamoRead(), s3: aws.s3Read() };
    expect(() => createStoreReader(ports, { ...CONFIG, analyticsTable: CONFIG.customersTable })).toThrow('TABLES_NOT_INDEPENDENT');
    expect(() => createStoreReader(ports, { ...CONFIG, bucketName: 'arn:aws:s3:::x' })).toThrow('INVALID_BUCKET_NAME');
    expect(() => createStoreReader(ports, CONFIG, { timeoutMs: 0 })).toThrow('INVALID_READ_TIMEOUT');
  });
});

/**
 * Spec restore-verification-integrity-fix task 2 (#32), adapter level. BUG CONDITION EXPLORATION:
 * EXPECTED TO FAIL on unfixed code. `StoreReader.readImport` does not exist yet, so every case below
 * throws "readImport is not a function" instead of answering FOREIGN. Counterexamples (primary item has this
 * case's key, case, subject and tag, but is not this import's): no `restoredFrom`; `restoredFrom.versionId`
 * 'v-other'; `restoredFrom.commandId` 'restore-other'. Today's `read` reports PRESENT for all three.
 */
describe('restore read rejects another operation\'s item (#32)', () => {
  const cases: Array<[string, (item: Record<string, unknown>) => Record<string, unknown>]> = [
    ['no restoredFrom', ({ restoredFrom: _drop, ...rest }) => rest],
    ['another versionId', (item) => ({ ...item, restoredFrom: { ...(item.restoredFrom as object), versionId: 'v-other' } })],
    ['commandId restore-other', (item) => ({ ...item, restoredFrom: { ...(item.restoredFrom as object), commandId: 'restore-other' } })],
  ];

  it.each(cases)('does not answer PRESENT for an item with %s', async (_name, change) => {
    const { aws, writer, reader, seed } = await setup();
    await writer.remove(CASE_A, 'primary', seed);
    expect(await writer.importBackupToPrimary(CASE_A, seed, 'restore-1')).toBe(true);
    const imported = aws.item(CONFIG.customersTable, customerKey(CASE_A))!;
    aws.setItem(CONFIG.customersTable, change(imported as Record<string, unknown>));
    const readImport = (reader as unknown as { readImport?: (c: string, s: SeedRecord, cmd: string) => Promise<{ state: string }> }).readImport;
    expect(typeof readImport).toBe('function');
    const got = await readImport!.call(reader, CASE_A, seed, 'restore-1');
    expect(got.state).not.toBe('PRESENT');
  });
});

/**
 * Preservation (restore-verification-integrity-fix task 7, design Property 2; requirements 3.2, 3.9 to 3.12, 3.14).
 * Observed on UNFIXED code; expected to PASS before and after the fix.
 */
describe('preservation: reads outside the bug condition', () => {
  it('primary: PRESENT with and without restoredFrom, ABSENT with no item, RECORD_MISMATCH for another identity or tag (3.2)', async () => {
    const { aws, writer, reader, seed } = await setup();
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(PRESENT);
    await writer.remove(CASE_A, 'primary', seed);
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(ABSENT);
    expect(await writer.importBackupToPrimary(CASE_A, seed, 'restore-1')).toBe(true);
    expect(aws.item(CONFIG.customersTable, customerKey(CASE_A))).toHaveProperty('restoredFrom');
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(PRESENT);
    const item = aws.item(CONFIG.customersTable, customerKey(CASE_A))!;
    for (const other of [
      { ...item, subjectId: 'CUS-0999' },
      { ...item, caseId: CASE_B },
      { ...item, recordTag: 'tag-someone-else' },
    ]) {
      aws.setItem(CONFIG.customersTable, other);
      expect(await reader.read(CASE_A, 'primary', seed)).toEqual(unknown('RECORD_MISMATCH'));
    }
  });

  it('snapshot enumeration through the backup read: one own row PRESENT, none ABSENT, several READ_INVALID (3.9 to 3.11)', async () => {
    const { aws, reader, seed } = await setup();
    const own = { subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: seed.recordTag };
    const other = { subjectId: 'CUS-0999', name: 'Other Person', recordTag: 'other-tag-01' };
    const kinds = [own, other];
    const sequences: unknown[][] = [[]];
    for (let length = 1; length <= 3; length++) {
      for (let n = 0; n < 2 ** length; n++) sequences.push(Array.from({ length }, (_, i) => kinds[(n >> i) & 1]));
    }
    for (const rows of sequences) {
      const body = JSON.stringify({ snapshotId: 'SNP-0042', caseId: CASE_A, synthetic: true, records: rows });
      aws.faults.set('getObject', async () => ({ kind: 'object', body, versionId: seed.snapshotVersionId }));
      const ownCount = rows.filter((r) => r === own).length;
      const expected = ownCount === 0 ? ABSENT : ownCount === 1 ? PRESENT : unknown('READ_INVALID');
      expect(await reader.read(CASE_A, 'backup', seed), JSON.stringify(rows)).toEqual(expected);
    }
  });

  it('backup: NoSuchVersion and NoSuchKey are ABSENT; other version, snapshot or case, bad JSON and oversized bodies keep their codes (3.11)', async () => {
    const { aws, reader, seed } = await setup();
    const answer = (body: string, versionId = seed.snapshotVersionId): Fault => async () => ({ kind: 'object', body, versionId });
    for (const code of ['NoSuchVersion', 'NoSuchKey']) {
      aws.faults.set('getObject', async () => ({ kind: 'missing', code }));
      expect(await reader.read(CASE_A, 'backup', seed)).toEqual(ABSENT);
    }
    aws.faults.set('getObject', answer(snapshotJson(CASE_A, seed.recordTag), 'v-other'));
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(unknown('VERSION_MISMATCH'));
    aws.faults.set('getObject', answer(JSON.stringify({ snapshotId: 'SNP-9999', caseId: CASE_A, records: [] })));
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(unknown('RECORD_MISMATCH'));
    aws.faults.set('getObject', answer(snapshotJson(CASE_B, seed.recordTag)));
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(unknown('RECORD_MISMATCH'));
    aws.faults.set('getObject', answer('not json'));
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(unknown('READ_INVALID'));
    aws.faults.set('getObject', answer(' '.repeat(64 * 1024 + 1)));
    expect(await reader.read(CASE_A, 'backup', seed)).toEqual(unknown('READ_INVALID'));
  });

  it('primary and analytics send a consistent GetItem on the base table; an exact replica tombstone reads ABSENT (3.12)', async () => {
    const { aws, reader, seed } = await setup();
    aws.setItem(CONFIG.analyticsTable, { ...customerKey(CASE_A), replicaSeq: SEQ_KEY, replicaRemoved: true, expiresAt: 1793451600 });
    expect(await reader.read(CASE_A, 'primary', seed)).toEqual(PRESENT);
    expect(await reader.read(CASE_A, 'analytics', seed)).toEqual(ABSENT);
    const gets = aws.calls.filter((c) => c.op === 'getItem').map((c) => c.input);
    expect(gets).toEqual([
      { TableName: CONFIG.customersTable, Key: customerKey(CASE_A), ConsistentRead: true },
      { TableName: CONFIG.analyticsTable, Key: customerKey(CASE_A), ConsistentRead: true },
    ]);
  });

  it('export: current version only, a delete marker is UNKNOWN, malformed rows are READ_INVALID (3.14)', async () => {
    const { aws, reader, seed } = await setup();
    const key = exportKey(CASE_A);
    expect(await reader.read(CASE_A, 'export', seed)).toEqual(PRESENT);
    for (const bad of ['case_id,customer_id,name,record_tag\nonly,three,cells', 'wrong,header\n']) {
      aws.putVersion(CONFIG.bucketName, key, bad);
      expect(await reader.read(CASE_A, 'export', seed), bad).toEqual(unknown('READ_INVALID'));
    }
    aws.putVersion(CONFIG.bucketName, key, exportCsv(CASE_A, seed.recordTag));
    expect(await reader.read(CASE_A, 'export', seed)).toEqual(PRESENT);
    aws.addDeleteMarker(CONFIG.bucketName, key);
    expect(await reader.read(CASE_A, 'export', seed)).toEqual(unknown('DELETE_MARKER'));
    for (const c of aws.calls.filter((x) => x.op === 'getObject' && x.input.Key === key)) {
      expect(c.input).not.toHaveProperty('VersionId');
    }
  });
});

/** Restore verification read (restore-verification-integrity-fix task 9.7; requirements 2.1 to 2.4, 3.12). */
describe('readImport: the restore verification read', () => {
  it('sends exactly one GetItem with ConsistentRead on the customers table and the case key', async () => {
    const { aws, writer, reader, seed } = await setup();
    await writer.remove(CASE_A, 'primary', seed);
    expect(await writer.importBackupToPrimary(CASE_A, seed, 'restore-1')).toBe(true);
    aws.calls.length = 0;
    expect(await reader.readImport(CASE_A, seed, 'restore-1')).toEqual(PRESENT);
    expect(aws.calls.map((c) => [c.op, c.input])).toEqual([
      ['getItem', { TableName: CONFIG.customersTable, Key: customerKey(CASE_A), ConsistentRead: true }],
    ]);
  });
  it('reads PRESENT after a real import, ABSENT with no item and FOREIGN for the seeded item', async () => {
    const { writer, reader, seed } = await setup();
    expect(await reader.readImport(CASE_A, seed, 'restore-1')).toEqual({ state: 'FOREIGN', errorCode: 'IMPORT_REF_MISSING' });
    await writer.remove(CASE_A, 'primary', seed);
    expect(await reader.readImport(CASE_A, seed, 'restore-1')).toEqual(ABSENT);
    expect(await writer.importBackupToPrimary(CASE_A, seed, 'restore-1')).toBe(true);
    expect(await reader.readImport(CASE_A, seed, 'restore-1')).toEqual(PRESENT);
    expect(await reader.readImport(CASE_A, seed, 'restore-other')).toEqual({ state: 'FOREIGN', errorCode: 'IMPORT_REF_MISMATCH' });
  });
  it.each([
    ['a denied read (403)', async () => { throw sdkError('AccessDenied', 403); }, 'AccessDenied'],
    ['throttling', async () => { throw sdkError('ThrottlingException', 400); }, 'ThrottlingException'],
  ] as Array<[string, Fault, string]>)('is UNKNOWN for %s, never ABSENT', async (_name, fault, code) => {
    const { aws, reader, seed } = await setup();
    aws.faults.set('getItem', fault);
    const got = await reader.readImport(CASE_A, seed, 'restore-1');
    expect(got).toEqual(unknown(code));
    expect(JSON.stringify(got)).not.toMatch(/arn:|123456789012/);
  });
  it('is UNKNOWN READ_TIMEOUT for a read that hangs', async () => {
    const { aws, reader, seed } = await setup({ timeoutMs: 20 });
    aws.faults.set('getItem', () => new Promise(() => {}));
    expect(await reader.readImport(CASE_A, seed, 'restore-1')).toEqual(unknown('READ_TIMEOUT'));
  });
  it('throws INVALID_COMMAND_ID before any client call', async () => {
    const { aws, reader, seed } = await setup();
    for (const bad of ['', 'restore 1', 'x'.repeat(65), 'arn:aws:dynamodb:us-east-1:123456789012:table/x', 42]) {
      await expect(reader.readImport(CASE_A, seed, bad as string)).rejects.toThrow('INVALID_COMMAND_ID');
    }
    expect(aws.calls).toEqual([]);
  });
});
