import { describe, expect, it } from 'vitest';
import { caseStateConformance, parseCaseFile, type CaseFile, type CaseState } from '@afterimage/contracts';
import { readFileSync } from 'node:fs';
import { createCaseState, itemBytes, MAX_CASE_ITEM_BYTES } from './case-state.js';
import { CASES_TABLE, FakeCaseTable } from './testing/case-table.js';
import { CASE_A, CASE_B, sdkError } from './testing/fakes.js';

const T0 = Date.UTC(2026, 9, 31, 12, 0, 0);
const T0_S = T0 / 1000;
const SEED = { exportVersionId: 'v-export-1', snapshotVersionId: 'v-snapshot-1', recordTag: 'tag-0000000001' };

/** The restored-case fixture, moved to a case ID in the API's format. */
function fixtureFile(id = CASE_A): CaseFile {
  const raw = JSON.parse(readFileSync(new URL('../../../fixtures/case-restored.json', import.meta.url), 'utf8')) as CaseFile;
  return { ...raw, id, revision: 0 };
}
const opened = (id = CASE_A): CaseState => ({ file: fixtureFile(id), seed: { ...SEED } });
const next = (state: CaseState, commandId: string): CaseState => ({
  file: { ...state.file, revision: state.file.revision + 1 },
  seed: { ...state.seed },
  lastCommand: { commandId, fingerprint: JSON.stringify([state.file.revision, { type: 'scan' }]) },
});

function setup(table = new FakeCaseTable(), start = T0) {
  let t = start;
  const store = createCaseState(table.port(), { casesTable: CASES_TABLE }, { now: () => new Date(t) });
  return { table, ...store, advance: (s: number) => { t += s * 1000; } };
}

describe('DynamoDB case state passes the case-state conformance cases (spec 06 task 5)', () => {
  for (const c of caseStateConformance((now) => createCaseState(new FakeCaseTable().port(), { casesTable: CASES_TABLE }, { now }))) {
    it(c.name, c.run);
  }
});

describe('Cases table layout (AWS-1, AWS-7)', () => {
  it('derives every key from the case ID and command ID, reads consistently, and sets expiresAt on every write', async () => {
    const { table, cases, journal } = setup();
    const s0 = opened();
    await cases.create(s0);
    await cases.get(CASE_A);
    await cases.save(next(s0, 'cmd-1'), 0);
    await cases.putCommand(CASE_A, 'cmd-0', { fingerprint: 'f', response: s0.file });
    await cases.getCommand(CASE_A, 'cmd-0');
    await journal.put({ caseId: CASE_A, commandId: 'restore-1', snapshotRef: 'SNP-0042', phase: 'read' });
    await journal.get(CASE_A, 'restore-1');

    const keys = table.calls.map((c) => {
      const key = (c.op === 'getItem' ? c.input.Key : c.input.Item) as { pk: string; sk: string };
      return [c.op, key.pk, key.sk];
    });
    expect(keys).toEqual([
      ['putItem', `CASE#${CASE_A}`, 'STATE'],
      ['getItem', `CASE#${CASE_A}`, 'STATE'],
      ['putItem', `CASE#${CASE_A}`, 'STATE'],
      ['putItem', `CASE#${CASE_A}`, 'COMMAND#cmd-0'],
      ['getItem', `CASE#${CASE_A}`, 'COMMAND#cmd-0'],
      ['putItem', `CASE#${CASE_A}`, 'RESTORE#restore-1'],
      ['getItem', `CASE#${CASE_A}`, 'RESTORE#restore-1'],
    ]);
    for (const c of table.calls) {
      expect(c.input.TableName).toBe(CASES_TABLE);
      if (c.op === 'getItem') expect(c.input.ConsistentRead).toBe(true);
      else expect((c.input.Item as { expiresAt: number }).expiresAt).toBe(T0_S + 3600);
    }

    const [create, , save, log, , restore] = table.calls.map((c) => c.input);
    expect(create).toMatchObject({ ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } });
    expect(create!.Item).toEqual({
      pk: `CASE#${CASE_A}`, sk: 'STATE', caseId: CASE_A, revision: 0, file: JSON.stringify(s0.file), seed: SEED,
      synthetic: true, expiresAt: T0_S + 3600,
    });
    expect(save).toMatchObject({
      ConditionExpression: '#revision = :expected AND #expiresAt > :now',
      ExpressionAttributeNames: { '#revision': 'revision', '#expiresAt': 'expiresAt' },
      ExpressionAttributeValues: { ':expected': 0, ':now': T0_S },
      Item: { revision: 1, lastCommandId: 'cmd-1', lastFingerprint: JSON.stringify([0, { type: 'scan' }]) },
    });
    expect(log).toMatchObject({ ConditionExpression: 'attribute_not_exists(#pk)', Item: { caseId: CASE_A, commandId: 'cmd-0', fingerprint: 'f' } });
    expect(restore!.ConditionExpression).toBeUndefined();
    expect(restore!.Item).toEqual({
      pk: `CASE#${CASE_A}`, sk: 'RESTORE#restore-1', caseId: CASE_A, commandId: 'restore-1', phase: 'read', snapshotRef: 'SNP-0042',
      synthetic: true, expiresAt: T0_S + 3600,
    });
  });

  it('refuses a malformed case or command ID on a write before any call, and reads it as absent without a call', async () => {
    const { table, cases, journal } = setup();
    await expect(cases.create(opened('../../etc/passwd#x'))).rejects.toThrow('INVALID_CASE_ID');
    await expect(cases.putCommand(CASE_A, 'a/b', { fingerprint: 'f', response: fixtureFile() })).rejects.toThrow('INVALID_COMMAND_ID');
    await expect(journal.put({ caseId: CASE_A, commandId: 'x'.repeat(65), snapshotRef: 'SNP-0042', phase: 'read' })).rejects.toThrow('INVALID_COMMAND_ID');
    expect(await cases.get(`${CASE_A}#STATE`)).toBeUndefined();
    expect(await cases.getCommand(CASE_A, 'COMMAND#x')).toBeUndefined();
    expect(await journal.get('short', 'restore-1')).toBeUndefined();
    expect(table.calls).toEqual([]);
  });

  it('refuses a case file that is not a valid CaseFile for this case', async () => {
    const { table, cases } = setup();
    await expect(cases.create({ file: { ...fixtureFile(), stores: [] }, seed: SEED })).rejects.toThrow('INVALID_CASE_FILE');
    await expect(cases.putCommand(CASE_A, 'cmd-1', { fingerprint: 'f', response: fixtureFile(CASE_B) })).rejects.toThrow('INVALID_CASE_FILE');
    await expect(cases.create({ file: fixtureFile(), seed: { ...SEED, recordTag: 'x' } })).rejects.toThrow('INVALID_SEED_RECORD');
    expect(table.calls).toEqual([]);
  });

  it.each([
    ['a file that is not JSON', { file: '{nope' }],
    ['a file of another case', { file: JSON.stringify(fixtureFile(CASE_B)) }],
    ['a revision that differs from the file', { revision: 5 }],
    ['a seed record without a version', { seed: { recordTag: SEED.recordTag } }],
    ['a last command without a fingerprint', { lastCommandId: 'cmd-1' }],
    ['no expiry', { expiresAt: undefined }],
  ])('reports a stored item with %s as CASE_STATE_INVALID, never as a case', async (_name, patch) => {
    const { table, cases } = setup();
    await cases.create(opened());
    const item: Record<string, unknown> = { ...table.item(`CASE#${CASE_A}`, 'STATE')!, ...patch };
    for (const [k, v] of Object.entries(item)) if (v === undefined) delete item[k];
    table.setItem(item);
    await expect(cases.get(CASE_A)).rejects.toMatchObject({ name: 'CASE_STATE_INVALID', message: 'CASE_STATE_INVALID' });
  });

  it('treats an item past expiresAt as absent although DynamoDB has not deleted it yet', async () => {
    const { table, cases, journal, advance } = setup();
    await cases.create(opened());
    await journal.put({ caseId: CASE_A, commandId: 'restore-1', snapshotRef: 'SNP-0042', phase: 'written', writtenAt: '2026-10-31T12:00:01.000Z' });
    advance(3600);
    expect(table.item(`CASE#${CASE_A}`, 'STATE')).toBeDefined();
    expect(await cases.get(CASE_A)).toBeUndefined();
    expect(await journal.get(CASE_A, 'restore-1')).toBeUndefined();
  });
});

describe('progress survives an invocation that dies (AWS-8, CMD-10)', () => {
  it('keeps journal phases and the case for a new store instance after a crash between the import write and the case save', async () => {
    const table = new FakeCaseTable();
    const first = setup(table);
    const s0 = opened();
    await first.cases.create(s0);
    await first.cases.save(next(s0, 'scan'), 0);
    const base = { caseId: CASE_A, commandId: 'restore-1', snapshotRef: 'SNP-0042' };
    await first.journal.put({ ...base, phase: 'read' });
    await first.journal.put({ ...base, phase: 'written', writtenAt: '2026-10-31T12:00:05.000Z' });
    // The invocation dies here: the case save for the restore never happens.

    const second = setup(table, T0 + 5000);
    expect(await second.journal.get(CASE_A, 'restore-1')).toEqual({ ...base, phase: 'written', writtenAt: '2026-10-31T12:00:05.000Z' });
    const reloaded = await second.cases.get(CASE_A);
    expect(reloaded?.file.revision).toBe(1);
    expect(parseCaseFile(reloaded!.file).ok).toBe(true);
    expect(reloaded?.lastCommand?.commandId).toBe('scan');
  });

  it('leaves the stored case unchanged when the save call fails', async () => {
    const { table, cases } = setup();
    const s0 = opened();
    await cases.create(s0);
    table.faults.set('putItem', async () => { throw sdkError('InternalServerError', 500); });
    await expect(cases.save(next(s0, 'cmd-1'), 0)).rejects.toMatchObject({ name: 'InternalServerError', message: 'InternalServerError' });
    table.faults.delete('putItem');
    expect(await cases.get(CASE_A)).toEqual(s0);
  });
});

describe('errors and item size', () => {
  it('reduces a failed call to a short code without ARNs or account IDs', async () => {
    const { table, cases } = setup();
    table.faults.set('getItem', async () => { throw sdkError('AccessDeniedException', 400); });
    const err = await cases.get(CASE_A).catch((e: unknown) => e as Error);
    expect(err).toMatchObject({ name: 'AccessDeniedException', message: 'AccessDeniedException' });
    expect(String((err as Error).message)).not.toMatch(/arn:|\d{12}/);
    table.faults.set('getItem', () => Promise.reject(Object.assign(new Error('socket hang up'), { name: 'socket hang up at 10.0.0.1' })));
    await expect(cases.get(CASE_A)).rejects.toMatchObject({ message: 'CASE_STATE_FAILED' });
  });

  it('estimates item size from attribute names and values, as DynamoDB counts it', () => {
    expect(itemBytes({ pk: 'CASE#x' })).toBe(2 + 6);
    expect(itemBytes({ n: 1, b: true, s: 'é' })).toBe(1 + 21 + 1 + 1 + 1 + 2);
    expect(itemBytes({ m: { a: 'xy' } })).toBe(1 + 3 + 1 + 1 + 2);
  });

  it('keeps a restored demo case far below the limit and refuses an item over it without calling DynamoDB', async () => {
    const { table, cases } = setup();
    await cases.create(opened());
    expect(itemBytes(table.item(`CASE#${CASE_A}`, 'STATE')!)).toBeLessThan(8 * 1024);

    const huge = fixtureFile(CASE_B);
    huge.events = Array.from({ length: Math.ceil(MAX_CASE_ITEM_BYTES / 300) }, (_, i) => ({ ...huge.events[0]!, seq: i + 1, detail: 'd'.repeat(300) }));
    const before = table.calls.length;
    await expect(cases.create({ file: huge, seed: SEED })).rejects.toMatchObject({ name: 'CASE_STATE_TOO_LARGE' });
    expect(table.calls.length).toBe(before);
    expect(MAX_CASE_ITEM_BYTES).toBeLessThan(400 * 1024);
  });
});
