import { describe, expect, it } from 'vitest';
import { customerKey, exportKey, snapshotKey } from './keys.js';
import { snapshotJson } from './records.js';
import { CASE_A, CASE_B, CONFIG, FakeAws, sdkError } from './testing/fakes.js';
import { createStoreWriter } from './writer.js';

const NOW = new Date(Date.UTC(2026, 9, 31, 12, 0, 0));
const NOW_S = Math.floor(NOW.getTime() / 1000);
let tags = 0;
function setup(config: Parameters<typeof createStoreWriter>[1] = CONFIG) {
  const aws = new FakeAws();
  const writer = createStoreWriter({ dynamo: aws.dynamoWrite(), s3: aws.s3Write() }, config, {
    now: () => NOW,
    newRecordTag: () => `tag-${String(++tags).padStart(6, '0')}`,
  });
  return { aws, writer };
}

describe('seed (AWS-2)', () => {
  it('writes the primary item with a TTL, then the export and the snapshot, and returns their VersionIds', async () => {
    const { aws, writer } = setup();
    const seed = await writer.seed(CASE_A);
    expect(aws.calls.map((c) => c.op)).toEqual(['putItem', 'putObject', 'putObject']);
    const [put, exp, snap] = aws.calls;
    expect(put!.input).toEqual({
      TableName: CONFIG.customersTable,
      Item: {
        pk: `CASE#${CASE_A}`, sk: 'SUBJECT#CUS-0713', caseId: CASE_A, subjectId: 'CUS-0713', name: 'Evelyn Marlow',
        recordTag: seed.recordTag, synthetic: true, expiresAt: NOW_S + 3600,
      },
      ConditionExpression: 'attribute_not_exists(#pk)',
      ExpressionAttributeNames: { '#pk': 'pk' },
    });
    expect(exp!.input).toMatchObject({ Bucket: CONFIG.bucketName, Key: `cases/${CASE_A}/exports/customers.csv` });
    expect(snap!.input).toMatchObject({ Bucket: CONFIG.bucketName, Key: `cases/${CASE_A}/snapshots/SNP-0042.json`, ContentType: 'application/json' });
    expect(seed).toEqual({
      exportVersionId: aws.versionsOf(CONFIG.bucketName, exportKey(CASE_A))[0]!.versionId,
      snapshotVersionId: aws.versionsOf(CONFIG.bucketName, snapshotKey(CASE_A))[0]!.versionId,
      recordTag: seed.recordTag,
    });
    expect(JSON.parse(String(snap!.input.Body))).toMatchObject({ snapshotId: 'SNP-0042', caseId: CASE_A, records: [{ subjectId: 'CUS-0713', recordTag: seed.recordTag }] });
  });

  it('never writes the analytics table: the replica Lambda copies the primary item (task 6)', async () => {
    const { aws, writer } = setup({ ...CONFIG });
    await writer.seed(CASE_A);
    expect(aws.calls.some((c) => c.input.TableName === CONFIG.analyticsTable)).toBe(false);
  });

  it.each([
    ['the bucket returns no VersionId', (aws: FakeAws) => { aws.versioning = false; }],
    ['the bucket returns the literal null version', (aws: FakeAws) => { aws.faults.set('putObject', async () => ({ versionId: 'null' })); }],
  ])('fails the seed when %s (versioning off is an error)', async (_name, arrange) => {
    const { aws, writer } = setup();
    arrange(aws);
    await expect(writer.seed(CASE_A)).rejects.toMatchObject({ name: 'BUCKET_NOT_VERSIONED', message: 'BUCKET_NOT_VERSIONED' });
    expect(aws.calls.filter((c) => c.op === 'putObject')).toHaveLength(1);
  });

  it('refuses to seed over an existing primary item', async () => {
    const { aws, writer } = setup();
    await writer.seed(CASE_A);
    aws.calls.length = 0;
    await expect(writer.seed(CASE_A)).rejects.toThrow('CASE_ALREADY_SEEDED');
    expect(aws.calls.map((c) => c.op)).toEqual(['putItem']);
  });

  it('reduces a failed write to its error name, without message text', async () => {
    const { aws, writer } = setup();
    aws.faults.set('putObject', async () => { throw sdkError('AccessDenied', 403); });
    const err = await writer.seed(CASE_A).catch((e: Error) => e);
    expect(err).toMatchObject({ name: 'AccessDenied', message: 'AccessDenied' });
    expect(JSON.stringify({ ...err, message: (err as Error).message })).not.toMatch(/arn:|123456789012/);
  });
});

describe('remove (CMD-1, CMD-3, CMD-13)', () => {
  it('deletes only the named store of the named case; S3 deletes name the exact seeded VersionId', async () => {
    const { aws, writer } = setup();
    const a = await writer.seed(CASE_A);
    const b = await writer.seed(CASE_B);
    aws.setItem(CONFIG.analyticsTable, { ...aws.item(CONFIG.customersTable, customerKey(CASE_A))! });
    aws.setItem(CONFIG.analyticsTable, { ...aws.item(CONFIG.customersTable, customerKey(CASE_B))! });
    aws.calls.length = 0;

    for (const store of ['primary', 'analytics', 'export', 'backup'] as const) await writer.remove(CASE_A, store, a);
    expect(aws.calls).toEqual([
      { op: 'deleteItem', input: { TableName: CONFIG.customersTable, Key: customerKey(CASE_A) } },
      { op: 'deleteItem', input: { TableName: CONFIG.analyticsTable, Key: customerKey(CASE_A) } },
      { op: 'deleteObject', input: { Bucket: CONFIG.bucketName, Key: exportKey(CASE_A), VersionId: a.exportVersionId } },
      { op: 'deleteObject', input: { Bucket: CONFIG.bucketName, Key: snapshotKey(CASE_A), VersionId: a.snapshotVersionId } },
    ]);
    expect(aws.item(CONFIG.customersTable, customerKey(CASE_A))).toBeUndefined();
    expect(aws.versionsOf(CONFIG.bucketName, snapshotKey(CASE_A))).toEqual([]);
    // Case B is untouched.
    expect(aws.item(CONFIG.customersTable, customerKey(CASE_B))).toBeDefined();
    expect(aws.item(CONFIG.analyticsTable, customerKey(CASE_B))).toBeDefined();
    expect(aws.versionsOf(CONFIG.bucketName, exportKey(CASE_B)).map((v) => v.versionId)).toEqual([b.exportVersionId]);
    expect(aws.versionsOf(CONFIG.bucketName, snapshotKey(CASE_B)).map((v) => v.versionId)).toEqual([b.snapshotVersionId]);
  });

  it('erasing the backup deletes only the seeded version, not a newer one and not by delete marker', async () => {
    const { aws, writer } = setup();
    const seed = await writer.seed(CASE_A);
    const newer = aws.putVersion(CONFIG.bucketName, snapshotKey(CASE_A), snapshotJson(CASE_A, seed.recordTag));
    await writer.remove(CASE_A, 'backup', seed);
    expect(aws.versionsOf(CONFIG.bucketName, snapshotKey(CASE_A)).map((v) => v.versionId)).toEqual([newer]);
  });

  it('refuses to erase analytics when the Lambda has no ANALYTICS_TABLE', async () => {
    const { aws, writer } = setup({ customersTable: CONFIG.customersTable, bucketName: CONFIG.bucketName });
    const seed = await writer.seed(CASE_A);
    aws.calls.length = 0;
    await expect(writer.remove(CASE_A, 'analytics', seed)).rejects.toThrow('NOT_CONFIGURED');
    expect(aws.calls).toEqual([]);
  });
});

describe('importBackupToPrimary (CMD-7)', () => {
  it('reads the recorded snapshot version and writes its payload to the primary only if the item is absent', async () => {
    const { aws, writer } = setup();
    const seed = await writer.seed(CASE_A);
    await writer.remove(CASE_A, 'primary', seed);
    aws.addDeleteMarker(CONFIG.bucketName, snapshotKey(CASE_A));
    aws.calls.length = 0;

    expect(await writer.importBackupToPrimary(CASE_A, seed, 'restore-1')).toBe(true);
    expect(aws.calls.map((c) => [c.op, c.input.Key, c.input.VersionId])).toEqual([
      ['getObjectVersion', snapshotKey(CASE_A), seed.snapshotVersionId],
      ['putItem', undefined, undefined],
    ]);
    expect(aws.calls[1]!.input).toMatchObject({ TableName: CONFIG.customersTable, ConditionExpression: 'attribute_not_exists(#pk)' });
    expect(aws.item(CONFIG.customersTable, customerKey(CASE_A))).toEqual({
      pk: `CASE#${CASE_A}`, sk: 'SUBJECT#CUS-0713', caseId: CASE_A, subjectId: 'CUS-0713', name: 'Evelyn Marlow',
      recordTag: seed.recordTag, synthetic: true, expiresAt: NOW_S + 3600,
      restoredFrom: { snapshotId: 'SNP-0042', versionId: seed.snapshotVersionId, commandId: 'restore-1' },
    });
  });

  it('returns false and leaves a live primary record untouched', async () => {
    const { aws, writer } = setup();
    const seed = await writer.seed(CASE_A);
    const before = aws.item(CONFIG.customersTable, customerKey(CASE_A));
    expect(await writer.importBackupToPrimary(CASE_A, seed, 'restore-1')).toBe(false);
    expect(aws.item(CONFIG.customersTable, customerKey(CASE_A))).toEqual(before);
  });

  it.each([
    ['the recorded version was deleted', async (aws: FakeAws, seed: { snapshotVersionId: string }) => {
      aws.versions.set(`${CONFIG.bucketName}/${snapshotKey(CASE_A)}`, aws.versionsOf(CONFIG.bucketName, snapshotKey(CASE_A)).filter((v) => v.versionId !== seed.snapshotVersionId));
    }],
    ['the snapshot names another case', async (aws: FakeAws) => {
      aws.faults.set('getObjectVersion', async (input) => ({ kind: 'object', body: snapshotJson(CASE_B, 'tag-other-case'), versionId: input.VersionId }));
    }],
    ['the snapshot holds another record tag', async (aws: FakeAws) => {
      aws.faults.set('getObjectVersion', async (input) => ({ kind: 'object', body: snapshotJson(CASE_A, 'tag-someone-else'), versionId: input.VersionId }));
    }],
    ['S3 answers with another version', async (aws: FakeAws, seed: { recordTag: string }) => {
      aws.faults.set('getObjectVersion', async () => ({ kind: 'object', body: snapshotJson(CASE_A, seed.recordTag), versionId: 'v-other' }));
    }],
  ])('imports nothing when %s', async (_name, arrange) => {
    const { aws, writer } = setup();
    const seed = await writer.seed(CASE_A);
    await writer.remove(CASE_A, 'primary', seed);
    await arrange(aws, seed);
    aws.calls.length = 0;
    expect(await writer.importBackupToPrimary(CASE_A, seed, 'restore-1')).toBe(false);
    expect(aws.calls.map((c) => c.op)).toEqual(['getObjectVersion']);
    expect(aws.item(CONFIG.customersTable, customerKey(CASE_A))).toBeUndefined();
  });
});

/**
 * Bug condition exploration (restore-verification-integrity-fix task 1, #33, requirement 2.8).
 * EXPECTED TO FAIL ON UNFIXED CODE: with one valid own row plus `{ name: 'Evelyn Marlow' }` (no subjectId)
 * the unfixed `readSnapshot` skips the malformed row, so `importBackupToPrimary` returns true and sends PutItem.
 */
describe('importBackupToPrimary with an unreadable snapshot row (#33)', () => {
  it('returns false and sends no PutItem on the customers table', async () => {
    const { aws, writer } = setup();
    const seed = await writer.seed(CASE_A);
    await writer.remove(CASE_A, 'primary', seed);
    const key = `${CONFIG.bucketName}/${snapshotKey(CASE_A)}`;
    const body = JSON.stringify({
      snapshotId: 'SNP-0042', caseId: CASE_A, synthetic: true,
      records: [{ subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: seed.recordTag }, { name: 'Evelyn Marlow' }],
    });
    aws.versions.set(key, aws.versionsOf(CONFIG.bucketName, snapshotKey(CASE_A)).map((v) => (v.versionId === seed.snapshotVersionId ? { ...v, body } : v)));
    aws.calls.length = 0;
    expect(await writer.importBackupToPrimary(CASE_A, seed, 'restore-1')).toBe(false);
    expect(aws.calls.filter((c) => c.op === 'putItem' && c.input.TableName === CONFIG.customersTable)).toEqual([]);
    expect(aws.item(CONFIG.customersTable, customerKey(CASE_A))).toBeUndefined();
  });
});

describe('importBackupToPrimary: invalid or ambiguous rows (2.8)', () => {
  it.each([
    ['a non-object row', (tag: string) => [{ subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: tag }, 42]],
    ['an extra key', (tag: string) => [{ subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: tag, x: 1 }]],
    ['another subject with the same name', (tag: string) => [{ subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: tag }, { subjectId: 'CUS-0999', name: ' EVELYN  marlow', recordTag: 'zzzzzzzz' }]],
    ['another subject with the same record tag', (tag: string) => [{ subjectId: 'CUS-0713', name: 'Evelyn Marlow', recordTag: tag }, { subjectId: 'CUS-0999', name: 'Other Person', recordTag: tag }]],
  ])('sends no PutItem for %s', async (_name, rows) => {
    const { aws, writer } = setup();
    const seed = await writer.seed(CASE_A);
    await writer.remove(CASE_A, 'primary', seed);
    const key = `${CONFIG.bucketName}/${snapshotKey(CASE_A)}`;
    const body = JSON.stringify({ snapshotId: 'SNP-0042', caseId: CASE_A, synthetic: true, records: rows(seed.recordTag) });
    aws.versions.set(key, aws.versionsOf(CONFIG.bucketName, snapshotKey(CASE_A)).map((v) => (v.versionId === seed.snapshotVersionId ? { ...v, body } : v)));
    aws.calls.length = 0;
    expect(await writer.importBackupToPrimary(CASE_A, seed, 'restore-1')).toBe(false);
    expect(aws.calls.map((c) => c.op)).toEqual(['getObjectVersion']);
    expect(aws.item(CONFIG.customersTable, customerKey(CASE_A))).toBeUndefined();
  });
});

describe('input checks happen before any client call', () => {
  it.each([
    ['seed with a traversal ID', (w: ReturnType<typeof setup>['writer']) => w.seed('../../../../etc/passwd')],
    ['remove with a bad ID', (w: ReturnType<typeof setup>['writer'], seed: never) => w.remove('AAAA#BBBB', 'primary', seed)],
    ['remove with an unknown store', (w: ReturnType<typeof setup>['writer'], seed: never) => w.remove(CASE_A, 'cases' as never, seed)],
    ['remove with a malformed seed record', (w: ReturnType<typeof setup>['writer']) => w.remove(CASE_A, 'export', { exportVersionId: 'v1?versionId=v2 &x', snapshotVersionId: 'v1', recordTag: 'tag-000001' })],
    ['remove with the literal null version', (w: ReturnType<typeof setup>['writer']) => w.remove(CASE_A, 'backup', { exportVersionId: 'v1', snapshotVersionId: 'null', recordTag: 'tag-000001' })],
    ['import with a bad command ID', (w: ReturnType<typeof setup>['writer'], seed: never) => w.importBackupToPrimary(CASE_A, seed, '../x')],
  ])('%s', async (_name, call) => {
    const { aws, writer } = setup();
    const seed = await writer.seed(CASE_B);
    aws.calls.length = 0;
    await expect(call(writer, seed as never)).rejects.toThrow(/^INVALID_|STORE_NOT_ALLOWED/);
    expect(aws.calls).toEqual([]);
  });

  it('exposes only seed, remove and importBackupToPrimary, and no read', () => {
    const { writer } = setup();
    expect(Object.keys(writer).sort()).toEqual(['importBackupToPrimary', 'remove', 'seed']);
    expect(Object.isFrozen(writer)).toBe(true);
  });

  it('rejects invalid config at construction', () => {
    const aws = new FakeAws();
    const ports = { dynamo: aws.dynamoWrite(), s3: aws.s3Write() };
    expect(() => createStoreWriter(ports, { ...CONFIG, bucketName: 'Bad Bucket' })).toThrow('INVALID_BUCKET_NAME');
    expect(() => createStoreWriter(ports, { ...CONFIG, analyticsTable: CONFIG.customersTable })).toThrow('TABLES_NOT_INDEPENDENT');
    expect(() => createStoreWriter(ports, CONFIG, { ttlSeconds: 0 })).toThrow('INVALID_TTL');
  });
});
