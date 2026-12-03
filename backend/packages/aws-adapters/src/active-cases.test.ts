import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { activeCaseCapConformance, MAX_ACTIVE_CASES_LIMIT } from '@afterimage/contracts';
import { ACTIVE_CASES_KEY, createActiveCaseCap, LEASE_VERSION_CONDITION, MAX_LEASE_WRITE_ATTEMPTS } from './active-cases.js';
import { CASES_TABLE, FakeCaseTable } from './testing/case-table.js';
import { CASE_A, CASE_B, sdkError } from './testing/fakes.js';

const T0 = Date.UTC(2026, 9, 31, 12, 0, 0);
const T0_S = T0 / 1000;
const LEASE = 3600 + 60;
const leaseKey = (caseId: string) => createHash('sha256').update(caseId, 'utf8').digest('hex').slice(0, 12);

function setup(maxActive = 2, table = new FakeCaseTable()) {
  let t = T0;
  const cap = createActiveCaseCap(table.port(), { casesTable: CASES_TABLE }, { maxActive, now: () => new Date(t) });
  return { table, cap, advance: (s: number) => { t += s * 1000; } };
}
const leaseItem = (table: FakeCaseTable) => table.item(ACTIVE_CASES_KEY.pk, ACTIVE_CASES_KEY.sk);

describe('DynamoDB active-case cap passes the cap conformance cases (spec 06 task 7, AWS-7)', () => {
  for (const c of activeCaseCapConformance((now, maxActive) => createActiveCaseCap(new FakeCaseTable().port(), { casesTable: CASES_TABLE }, { now, maxActive }))) {
    it(c.name, c.run);
  }
});

describe('lease item on the Cases table (AWS-7)', () => {
  it('keeps every lease in one fixed item, reads it consistently and writes it only under a version condition', async () => {
    const { table, cap } = setup(2);
    await cap.claim(CASE_A);
    await cap.claim(CASE_B);
    expect(table.calls.map((c) => c.op)).toEqual(['getItem', 'putItem', 'getItem', 'putItem']);
    for (const c of table.calls) {
      expect(c.input.TableName).toBe(CASES_TABLE);
      if (c.op === 'getItem') expect(c.input).toEqual({ TableName: CASES_TABLE, Key: { pk: 'ACTIVE_CASES', sk: 'LEASES' }, ConsistentRead: true });
    }
    expect(table.calls[1]!.input).toMatchObject({ ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } });
    expect(table.calls[3]!.input).toMatchObject({
      ConditionExpression: LEASE_VERSION_CONDITION,
      ExpressionAttributeNames: { '#version': 'version' },
      ExpressionAttributeValues: { ':version': 1 },
    });
    expect(leaseItem(table)).toEqual({
      pk: 'ACTIVE_CASES', sk: 'LEASES',
      leases: { [leaseKey(CASE_A)]: T0_S + LEASE, [leaseKey(CASE_B)]: T0_S + LEASE },
      version: 2, synthetic: true, expiresAt: T0_S + LEASE,
    });
    // Leases are keyed by a truncated hash: the item never holds a case ID, the access credential.
    expect(JSON.stringify(leaseItem(table))).not.toMatch(new RegExp(`${CASE_A}|${CASE_B}`));
  });

  it('drops expired leases on the next write and sets the item TTL to its latest lease', async () => {
    const { table, cap, advance } = setup(2);
    await cap.claim(CASE_A);
    advance(LEASE + 10);
    await cap.claim(CASE_B);
    expect(leaseItem(table)).toMatchObject({ leases: { [leaseKey(CASE_B)]: T0_S + LEASE + 10 + LEASE }, expiresAt: T0_S + LEASE + 10 + LEASE, version: 2 });
  });

  it('writes nothing for a refused claim or for releasing a case without a lease', async () => {
    const { table, cap } = setup(1);
    await cap.claim(CASE_A);
    const before = table.calls.length;
    expect(await cap.claim(CASE_B)).toBe('full');
    await cap.release(CASE_B);
    expect(table.calls.slice(before).map((c) => c.op)).toEqual(['getItem', 'getItem']);
  });

  it('starts over after a lost race and gives up with ACTIVE_CASES_CONTENDED, without counting the case', async () => {
    const { table, cap } = setup(2);
    table.faults.set('putItem', async () => 'condition-failed');
    await expect(cap.claim(CASE_A)).rejects.toMatchObject({ name: 'ACTIVE_CASES_CONTENDED', message: 'ACTIVE_CASES_CONTENDED' });
    expect(table.calls.map((c) => c.op)).toEqual(Array.from({ length: MAX_LEASE_WRITE_ATTEMPTS }, () => ['getItem', 'putItem']).flat());
    table.faults.delete('putItem');
    expect(leaseItem(table)).toBeUndefined();
  });

  it.each([
    ['leases that are not a map', { leases: 'x' }],
    ['a lease key that is not a 12-hex hash', { leases: { [CASE_A]: T0_S + 10 } }],
    ['a lease expiry that is not a whole number', { leases: { [leaseKey(CASE_A)]: '1' } }],
    ['no version', { version: undefined }],
    ['a version below 1', { version: 0 }],
  ])('reports a stored lease item with %s as ACTIVE_CASES_INVALID, never as free capacity', async (_name, patch) => {
    const { table, cap } = setup(2);
    await cap.claim(CASE_A);
    const item: Record<string, unknown> = { ...leaseItem(table)!, ...patch };
    for (const [k, v] of Object.entries(item)) if (v === undefined) delete item[k];
    table.setItem(item);
    await expect(cap.claim(CASE_B)).rejects.toMatchObject({ name: 'ACTIVE_CASES_INVALID' });
    await expect(cap.refresh(CASE_A)).rejects.toMatchObject({ name: 'ACTIVE_CASES_INVALID' });
  });

  it('reduces a failed call to a short code without ARNs or account IDs', async () => {
    const { table, cap } = setup(2);
    table.faults.set('getItem', async () => { throw sdkError('AccessDeniedException', 400); });
    const err = (await cap.claim(CASE_A).catch((e: unknown) => e)) as Error;
    expect(err).toMatchObject({ name: 'AccessDeniedException', message: 'AccessDeniedException' });
    expect(err.message).not.toMatch(/arn:|\d{12}/);
  });

  it('refuses a cap outside 1 to the limit and a TTL outside 60 to 86400 s at construction', () => {
    const port = new FakeCaseTable().port();
    for (const maxActive of [0, MAX_ACTIVE_CASES_LIMIT + 1, 2.5]) {
      expect(() => createActiveCaseCap(port, { casesTable: CASES_TABLE }, { maxActive })).toThrow('INVALID_MAX_ACTIVE_CASES');
    }
    for (const ttlSeconds of [59, 86_401]) expect(() => createActiveCaseCap(port, { casesTable: CASES_TABLE }, { ttlSeconds })).toThrow('INVALID_TTL');
    expect(() => createActiveCaseCap(port, { casesTable: 'bad name!' })).toThrow('INVALID_CASES_TABLE');
  });

  it('keeps a full lease item at the highest cap below the case-state item size limit', async () => {
    const { itemBytes, MAX_CASE_ITEM_BYTES } = await import('./case-state.js');
    const leases = Object.fromEntries(Array.from({ length: MAX_ACTIVE_CASES_LIMIT }, (_, i) => [leaseKey(`case-${i}`), T0_S + LEASE]));
    expect(itemBytes({ ...ACTIVE_CASES_KEY, leases, version: 1, synthetic: true, expiresAt: T0_S + LEASE })).toBeLessThan(MAX_CASE_ITEM_BYTES / 4);
  });
});
