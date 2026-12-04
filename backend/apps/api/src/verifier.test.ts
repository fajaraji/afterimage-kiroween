import { describe, expect, it } from 'vitest';
import { IN_MEMORY_SEED, InMemoryCaseStores, type StoreReader } from './case-stores.js';
import { Verifier } from './verifier.js';

const T = new Date(Date.UTC(2026, 9, 31, 12, 0, 0));
const SEED = IN_MEMORY_SEED;
const noImport: StoreReader['readImport'] = async () => ({ state: 'UNKNOWN', errorCode: 'READ_FAILED' });
const verifierOver = (read: StoreReader['read']) => new Verifier({ read, readImport: noImport }, () => T);
const importOver = (readImport: unknown) => new Verifier({ read: async () => ({ state: 'ABSENT' }), readImport } as unknown as StoreReader, () => T);

describe('Verifier (spec 03 task 1: VERIFY-1, VERIFY-2, VERIFY-6, VERIFY-7)', () => {
  it('passes a successful read through with the UTC time of the read', async () => {
    const stores = new InMemoryCaseStores();
    const seed = await stores.writer.seed('case-a');
    await stores.writer.remove('case-a', 'primary', seed);
    const verifier = new Verifier(stores.reader, () => T);
    expect(await verifier.observe('case-a', 'backup', seed)).toEqual({ store: 'backup', state: 'PRESENT', checkedAt: T.toISOString() });
    expect(await verifier.observe('case-a', 'primary', seed)).toEqual({ store: 'primary', state: 'ABSENT', checkedAt: T.toISOString() });
  });

  it('passes the server-held seed record to the reader unchanged', async () => {
    const seen: unknown[] = [];
    await verifierOver(async (caseId, store, seed) => { seen.push([caseId, store, seed]); return { state: 'ABSENT' }; }).observe('case-a', 'backup', SEED);
    expect(seen).toEqual([['case-a', 'backup', SEED]]);
  });

  it('stamps the time after the read settles, not before', async () => {
    let t = 0;
    const calls: string[] = [];
    const verifier = new Verifier(
      { read: async () => { await Promise.resolve(); calls.push('read'); return { state: 'ABSENT' }; }, readImport: noImport },
      () => { calls.push('clock'); return new Date(Date.UTC(2026, 9, 31, 12, 0, t++)); },
    );
    await verifier.observe('case-a', 'export', SEED);
    expect(calls).toEqual(['read', 'clock']);
  });

  it('keeps a denied read UNKNOWN with its short code', async () => {
    const obs = await verifierOver(async () => ({ state: 'UNKNOWN', errorCode: 'AccessDenied' })).observe('case-a', 'analytics', SEED);
    expect(obs).toEqual({ store: 'analytics', state: 'UNKNOWN', checkedAt: T.toISOString(), errorCode: 'AccessDenied' });
  });

  it.each([
    ['a failed read', Object.assign(new Error('connect ECONNREFUSED 10.0.0.7:443'), { name: 'NetworkingError' }), 'NetworkingError'],
    ['a client-reported time-out', Object.assign(new Error('Request timed out after 3000ms'), { name: 'TimeoutError' }), 'TimeoutError'],
    ['a denied read', Object.assign(new Error('User arn:aws:iam::123456789012:role/x is not authorized on arn:aws:dynamodb:eu-west-1:123456789012:table/customers'), { name: 'AccessDeniedException' }), 'AccessDeniedException'],
    ['a thrown non-error', 'boom: arn:aws:s3:::secret-bucket', 'READ_FAILED'],
    ['an error with an unsafe name', Object.assign(new Error('x'), { name: 'arn:aws:s3:::b denied' }), 'READ_FAILED'],
  ])('turns %s into UNKNOWN with a short code and no raw error text', async (_name, thrown, code) => {
    for (const read of [async () => { throw thrown; }, () => { throw thrown; }] as StoreReader['read'][]) {
      const obs = await verifierOver(read).observe('case-a', 'primary', SEED);
      expect(obs).toEqual({ store: 'primary', state: 'UNKNOWN', checkedAt: T.toISOString(), errorCode: code });
      expect(JSON.stringify(obs)).not.toMatch(/arn:|123456789012|ECONNREFUSED|timed out|10\.0\.0\.7/);
    }
  });

  it.each([
    ['undefined', undefined],
    ['a bare string', 'present'],
    ['an unknown state', { state: 'CLEAR' }],
    ['a lower-case state', { state: 'absent' }],
  ])('treats a malformed read result (%s) as UNKNOWN, never ABSENT', async (_name, result) => {
    const obs = await verifierOver(async () => result as never).observe('case-a', 'backup', SEED);
    expect(obs).toEqual({ store: 'backup', state: 'UNKNOWN', checkedAt: T.toISOString(), errorCode: 'READ_INVALID' });
  });

  it('replaces an unsafe error code from the reader with a generic one', async () => {
    const obs = await verifierOver(async () => ({ state: 'UNKNOWN', errorCode: 'denied on arn:aws:s3:::b' })).observe('case-a', 'export', SEED);
    expect(obs.errorCode).toBe('READ_FAILED');
  });

  it('is built from a read-only adapter: the reader exposes no write and the writer exposes no read (VERIFY-7)', () => {
    const stores = new InMemoryCaseStores();
    expect(Object.keys(stores.reader)).toEqual(['read', 'readImport']);
    expect(Object.keys(stores.writer).sort()).toEqual(['importBackupToPrimary', 'remove', 'seed']);
    expect(stores.reader).not.toBe(stores.writer as unknown);
  });
});

describe('Verifier.observeImport (restore-verification-integrity-fix 2.1, 2.2, 2.4)', () => {
  const obs = (v: Verifier) => v.observeImport('case-a', SEED, 'restore-1');

  it('passes PRESENT and ABSENT through with the read time', async () => {
    expect(await obs(importOver(async () => ({ state: 'PRESENT' })))).toEqual({ store: 'primary', state: 'PRESENT', checkedAt: T.toISOString() });
    expect((await obs(importOver(async () => ({ state: 'ABSENT' })))).state).toBe('ABSENT');
  });

  it('passes the arguments to the reader and keeps FOREIGN with its code', async () => {
    const seen: unknown[] = [];
    const v = importOver(async (...a: unknown[]) => { seen.push(a); return { state: 'FOREIGN', errorCode: 'IMPORT_MISMATCH' }; });
    expect(await obs(v)).toEqual({ store: 'primary', state: 'FOREIGN', checkedAt: T.toISOString(), errorCode: 'IMPORT_MISMATCH' });
    expect(seen).toEqual([['case-a', SEED, 'restore-1']]);
  });

  it('replaces an unsafe code and keeps the FOREIGN state', async () => {
    const r = await obs(importOver(async () => ({ state: 'FOREIGN', errorCode: 'arn:aws:s3:::b' })));
    expect(r).toMatchObject({ state: 'FOREIGN', errorCode: 'READ_FAILED' });
  });

  it('turns a throw, a missing readImport and a malformed result into UNKNOWN', async () => {
    const e = Object.assign(new Error('secret'), { name: 'AccessDenied' });
    expect(await obs(importOver(async () => { throw e; }))).toMatchObject({ state: 'UNKNOWN', errorCode: 'AccessDenied' });
    expect(await obs(importOver(undefined))).toMatchObject({ state: 'UNKNOWN', errorCode: 'TypeError' });
    const readOnly = new Verifier({ read: async () => ({ state: 'PRESENT' }) } as unknown as StoreReader, () => T);
    expect(await obs(readOnly)).toMatchObject({ state: 'UNKNOWN', errorCode: 'TypeError' });
    expect(await obs(importOver(async () => ({ state: 'present' })))).toMatchObject({ state: 'UNKNOWN', errorCode: 'READ_INVALID' });
    expect(await obs(importOver(async () => ({ state: 'UNKNOWN', errorCode: 'bad code!' })))).toMatchObject({ state: 'UNKNOWN', errorCode: 'READ_FAILED' });
  });
});
