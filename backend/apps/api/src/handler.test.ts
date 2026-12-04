import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MAX_REQUEST_BODY_BYTES, parseCaseFile, type CaseFile } from '@afterimage/contracts';
import { createHandler, type HttpRequest } from './handler.js';
import { InMemoryCaseState } from './case-state.js';
import { IN_MEMORY_SEED, InMemoryCaseStores } from './case-stores.js';
import { InMemoryRestoreJournal } from './restore-journal.js';
import type { RequestLogLine } from './log.js';

const ORIGIN = 'https://afterimage.example';

function setup(stores = new InMemoryCaseStores()) {
  let tick = 0;
  const handle = createHandler({
    allowedOrigin: ORIGIN,
    stores,
    now: () => new Date(Date.UTC(2026, 9, 31, 12, 0, tick++)),
  });
  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const req: HttpRequest = { method, path, headers, body: body === undefined ? undefined : JSON.stringify(body) };
    const res = await handle(req);
    return { res, json: res.body ? JSON.parse(res.body) : undefined };
  }
  async function open(): Promise<CaseFile> {
    const { res, json } = await call('POST', '/cases', {});
    expect(res.status).toBe(201);
    return json as CaseFile;
  }
  let n = 0;
  async function command(file: CaseFile, command: unknown, commandId = `cmd-${++n}`, expectedRevision = file.revision) {
    return call('POST', `/cases/${file.id}/commands`, { commandId, expectedRevision, command });
  }
  return { call, open, command, stores };
}

const finding = (file: CaseFile, id: string) => file.stores.find((s) => s.id === id)!;

describe('POST /cases', () => {
  it('creates a valid case with four unchecked stores and a random 128-bit ID', async () => {
    const { open } = setup();
    const a = await open();
    const b = await open();
    expect(parseCaseFile(a).ok).toBe(true);
    expect(a.revision).toBe(0);
    expect(a.subject).toEqual({ name: 'Evelyn Marlow', id: 'CUS-0713' });
    expect(a.stores.map((s) => s.finding)).toEqual(['unchecked', 'unchecked', 'unchecked', 'unchecked']);
    expect(a.id).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect(a.id).not.toBe(b.id);
  });

  it('rejects a non-empty body and malformed JSON', async () => {
    const { call } = setup();
    expect((await call('POST', '/cases', { x: 1 })).res.status).toBe(400);
    const bad = await createHandler({ allowedOrigin: ORIGIN })({ method: 'POST', path: '/cases', headers: {}, body: '{nope' });
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body).code).toBe('INVALID_JSON');
  });
});

describe('GET /cases/{id}', () => {
  it('returns the latest snapshot and 404 for unknown or malformed IDs', async () => {
    const { call, open } = setup();
    const file = await open();
    const got = await call('GET', `/cases/${file.id}`);
    expect(got.res.status).toBe(200);
    expect(got.json).toEqual(file);
    expect((await call('GET', '/cases/AAAAAAAAAAAAAAAAAAAAAA')).res.status).toBe(404);
    expect((await call('GET', '/cases/..%2Fetc')).res.status).toBe(404);
    expect((await call('GET', '/nothing')).res.status).toBe(404);
  });

  it('keeps cases isolated by ID', async () => {
    const { call, open, command } = setup();
    const a = await open();
    const b = await open();
    await command(a, { type: 'erase-primary' });
    expect((await call('GET', `/cases/${b.id}`)).json.erasureRequested).toBe(false);
  });
});

describe('commands', () => {
  it('runs erase, scan, restore and proves the return by a fresh primary read', async () => {
    const { open, command } = setup();
    let file = await open();

    let r = await command(file, { type: 'erase-primary' });
    expect(r.res.status).toBe(200);
    file = r.json;
    expect(file.revision).toBe(1);
    expect(finding(file, 'primary')).toMatchObject({ pendingCheck: true, finding: 'unchecked' });

    file = (await command(file, { type: 'scan' })).json;
    expect(finding(file, 'primary')).toMatchObject({ finding: 'clear', pendingCheck: false });
    for (const id of ['analytics', 'export', 'backup']) expect(finding(file, id).finding).toBe('found');
    expect(finding(file, 'backup').checkedAt).toMatch(/Z$/);

    file = (await command(file, { type: 'restore' })).json;
    expect(finding(file, 'primary')).toMatchObject({ finding: 'returned', sourceId: 'backup' });
    expect(file.events.at(-1)!.kind).toBe('return');
    expect(file.events.map((e) => e.seq)).toEqual(file.events.map((_, i) => i + 1));
    expect(parseCaseFile(file).ok).toBe(true);
  });

  it('erases a copy, leaves it unverified until a read, then reports clear', async () => {
    const { open, command } = setup();
    let file = (await command(await open(), { type: 'erase-primary' })).json as CaseFile;
    file = (await command(file, { type: 'scan' })).json;
    file = (await command(file, { type: 'erase-copy', store: 'export' })).json;
    expect(finding(file, 'export')).toMatchObject({ pendingCheck: true });
    file = (await command(file, { type: 'inspect', store: 'export' })).json;
    expect(finding(file, 'export')).toMatchObject({ finding: 'clear', pendingCheck: false });
  });

  it('deduplicates a retried commandId without a second mutation', async () => {
    const { open, command } = setup();
    const file = await open();
    const first = await command(file, { type: 'erase-primary' }, 'retry-1');
    const again = await command(file, { type: 'erase-primary' }, 'retry-1');
    expect(again.res.status).toBe(200);
    expect(again.json).toEqual(first.json);
    expect(again.json.revision).toBe(1);
    expect(again.json.events).toHaveLength(2);
  });

  it('rejects reuse of a commandId for a different command', async () => {
    const { open, command } = setup();
    const file = await open();
    await command(file, { type: 'erase-primary' }, 'same');
    const r = await command(file, { type: 'scan' }, 'same');
    expect(r.res.status).toBe(409);
    expect(r.json.code).toBe('COMMAND_ID_REUSED');
  });

  it('returns 409 for a stale expectedRevision and does not mutate', async () => {
    const { call, open, command } = setup();
    const file = await open();
    await command(file, { type: 'erase-primary' });
    const stale = await command(file, { type: 'scan' }, 'other');
    expect(stale.res.status).toBe(409);
    expect(stale.json.code).toBe('STALE_REVISION');
    expect((await call('GET', `/cases/${file.id}`)).json.revision).toBe(1);
  });

  it('rejects commands whose preconditions are not met without mutating', async () => {
    const { call, open, command } = setup();
    const file = await open();
    expect((await command(file, { type: 'scan' })).res.status).toBe(422);
    expect((await command(file, { type: 'restore' })).res.status).toBe(422);
    expect((await call('GET', `/cases/${file.id}`)).json.revision).toBe(0);
    const erased = (await command(file, { type: 'erase-primary' })).json as CaseFile;
    expect((await command(erased, { type: 'erase-primary' })).res.status).toBe(422);
    // restore needs a verified-clear primary
    expect((await command(erased, { type: 'restore' })).res.status).toBe(422);
  });

  it('returns 404 for GET and commands once the case has expired (spec 06 task 5)', async () => {
    let t = Date.UTC(2026, 9, 31, 12);
    const handle = createHandler({ allowedOrigin: ORIGIN, state: new InMemoryCaseState({ now: () => new Date(t) }) });
    const id = JSON.parse((await handle({ method: 'POST', path: '/cases', headers: {}, body: '{}' })).body).id as string;
    expect((await handle({ method: 'GET', path: `/cases/${id}`, headers: {} })).status).toBe(200);
    t += 3600 * 1000;
    const got = await handle({ method: 'GET', path: `/cases/${id}`, headers: {} });
    expect(got.status).toBe(404);
    expect(JSON.parse(got.body)).toEqual({ code: 'CASE_NOT_FOUND' });
    const body = JSON.stringify({ commandId: 'c1', expectedRevision: 0, command: { type: 'erase-primary' } });
    expect((await handle({ method: 'POST', path: `/cases/${id}/commands`, headers: {}, body })).status).toBe(404);
  });

  it('returns 404 for commands on an unknown case', async () => {
    const { call } = setup();
    const r = await call('POST', '/cases/AAAAAAAAAAAAAAAAAAAAAA/commands', { commandId: 'c1', expectedRevision: 0, command: { type: 'scan' } });
    expect(r.res.status).toBe(404);
  });

  it.each([
    ['unknown type', { commandId: 'c1', expectedRevision: 0, command: { type: 'drop-table' } }],
    ['unknown store', { commandId: 'c1', expectedRevision: 0, command: { type: 'inspect', store: 'arn:aws:s3:::x' } }],
    ['store on scan', { commandId: 'c1', expectedRevision: 0, command: { type: 'scan', store: 'primary' } }],
    ['missing store', { commandId: 'c1', expectedRevision: 0, command: { type: 'inspect' } }],
    ['bad commandId', { commandId: '../x', expectedRevision: 0, command: { type: 'scan' } }],
    ['bad revision', { commandId: 'c1', expectedRevision: -1, command: { type: 'scan' } }],
    ['extra field', { commandId: 'c1', expectedRevision: 0, command: { type: 'scan' }, path: '/tmp' }],
    ['extra field on a store command', { commandId: 'c1', expectedRevision: 0, command: { type: 'erase-copy', store: 'backup', versionId: 'v1' } }],
    ['non-integer revision', { commandId: 'c1', expectedRevision: 1.5, command: { type: 'scan' } }],
    ['not an object', [1, 2]],
  ])('rejects an invalid body: %s', async (_name, body) => {
    const { call, open } = setup();
    const file = await open();
    const r = await call('POST', `/cases/${file.id}/commands`, body);
    expect(r.res.status).toBe(400);
    expect(r.json.code).toBe('INVALID_REQUEST');
    expect(JSON.stringify(r.json)).not.toMatch(/stack|at .*\.ts/);
  });

  it('rejects an oversized body', async () => {
    const { call, open } = setup();
    const file = await open();
    const r = await call('POST', `/cases/${file.id}/commands`, { commandId: 'x'.repeat(40_000) });
    expect(r.res.status).toBe(413);
  });
});

describe('command effects (spec 02 task 2: CMD-1, CMD-3, CMD-5)', () => {
  it('increments the revision by one and appends events with increasing seq for every accepted command', async () => {
    const { open, command } = setup();
    let file = await open();
    const steps = [
      { type: 'erase-primary' },
      { type: 'scan' },
      { type: 'inspect', store: 'analytics' },
      { type: 'erase-copy', store: 'analytics' },
      { type: 'inspect', store: 'analytics' },
      { type: 'restore' },
    ];
    for (const step of steps) {
      const r = await command(file, step);
      expect(r.res.status).toBe(200);
      const next = r.json as CaseFile;
      expect(next.revision).toBe(file.revision + 1);
      expect(next.events.slice(0, file.events.length)).toEqual(file.events);
      expect(next.events.length).toBeGreaterThan(file.events.length);
      next.events.forEach((e, i) => { if (i > 0) expect(e.seq).toBeGreaterThan(next.events[i - 1]!.seq); });
      expect(parseCaseFile(next).ok).toBe(true);
      file = next;
    }
  });

  it('erase-primary deletes only the primary record, sets erasureRequested and pendingCheck, and logs an erasure (CMD-1)', async () => {
    const { open, command, stores } = setup();
    const file = (await command(await open(), { type: 'erase-primary' })).json as CaseFile;
    expect(file.erasureRequested).toBe(true);
    expect(finding(file, 'primary')).toMatchObject({ finding: 'unchecked', pendingCheck: true, checkedAt: null });
    expect(file.events.at(-1)).toMatchObject({ kind: 'erasure', store: 'primary' });
    expect(await stores.reader.read(file.id, 'primary', IN_MEMORY_SEED)).toEqual({ state: 'ABSENT' });
    for (const id of ['analytics', 'export', 'backup'] as const) expect(await stores.reader.read(file.id, id, IN_MEMORY_SEED)).toEqual({ state: 'PRESENT' });
  });

  it('inspect reads only the named store and leaves the other three unchanged (CMD-3)', async () => {
    const { open, command } = setup();
    const erased = (await command(await open(), { type: 'erase-primary' })).json as CaseFile;
    const file = (await command(erased, { type: 'inspect', store: 'export' })).json as CaseFile;
    expect(finding(file, 'export')).toMatchObject({ finding: 'found', pendingCheck: false });
    for (const id of ['primary', 'analytics', 'backup']) expect(finding(file, id)).toEqual(finding(erased, id));
    expect(file.events.slice(erased.events.length).map((e) => [e.kind, e.store])).toEqual([['inspection', 'export']]);
  });
});

describe('state rules (spec 02 task 9, CMD-12)', () => {
  async function expectRefused(ctx: ReturnType<typeof setup>, file: CaseFile, command: unknown, code: string) {
    const before = (await ctx.call('GET', `/cases/${file.id}`)).json;
    const r = await ctx.command(file, command);
    expect(r.res.status).toBe(422);
    expect(r.json).toEqual({ code });
    expect((await ctx.call('GET', `/cases/${file.id}`)).json).toEqual(before);
  }

  it('refuses every other command before erase-primary', async () => {
    const ctx = setup();
    const file = await ctx.open();
    for (const c of [{ type: 'scan' }, { type: 'restore' }, { type: 'inspect', store: 'backup' }, { type: 'erase-copy', store: 'export' }]) {
      await expectRefused(ctx, file, c, 'ERASE_PRIMARY_FIRST');
    }
  });

  it('refuses erase-primary once erasure has started', async () => {
    const ctx = setup();
    const file = (await ctx.command(await ctx.open(), { type: 'erase-primary' })).json as CaseFile;
    await expectRefused(ctx, file, { type: 'erase-primary' }, 'ALREADY_REQUESTED');
  });

  it('refuses erase-copy unless that store was last read as found', async () => {
    const stores = new InMemoryCaseStores();
    const ctx = setup(stores);
    let file = (await ctx.command(await ctx.open(), { type: 'erase-primary' })).json as CaseFile;
    await expectRefused(ctx, file, { type: 'erase-copy', store: 'export' }, 'INSPECT_FIRST'); // unchecked
    await expectRefused(ctx, file, { type: 'erase-copy', store: 'primary' }, 'INSPECT_FIRST'); // pending
    stores.setUnreachable('analytics', true);
    file = (await ctx.command(file, { type: 'scan' })).json;
    await expectRefused(ctx, file, { type: 'erase-copy', store: 'primary' }, 'INSPECT_FIRST'); // clear
    await expectRefused(ctx, file, { type: 'erase-copy', store: 'analytics' }, 'INSPECT_FIRST'); // unreachable
    file = (await ctx.command(file, { type: 'erase-copy', store: 'export' })).json;
    await expectRefused(ctx, file, { type: 'erase-copy', store: 'export' }, 'INSPECT_FIRST'); // pending again
  });

  it('refuses restore unless primary is clear and backup is found', async () => {
    const stores = new InMemoryCaseStores();
    const ctx = setup(stores);
    let file = (await ctx.command(await ctx.open(), { type: 'erase-primary' })).json as CaseFile;
    await expectRefused(ctx, file, { type: 'restore' }, 'RESTORE_NOT_ALLOWED'); // primary pending
    stores.setUnreachable('backup', true);
    file = (await ctx.command(file, { type: 'scan' })).json;
    await expectRefused(ctx, file, { type: 'restore' }, 'RESTORE_NOT_ALLOWED'); // backup unreachable
    stores.setUnreachable('backup', false);
    file = (await ctx.command(file, { type: 'inspect', store: 'backup' })).json;
    file = (await ctx.command(file, { type: 'erase-copy', store: 'backup' })).json;
    await expectRefused(ctx, file, { type: 'restore' }, 'RESTORE_NOT_ALLOWED'); // backup pending
    file = (await ctx.command(file, { type: 'inspect', store: 'backup' })).json;
    expect(finding(file, 'backup')).toMatchObject({ finding: 'clear', pendingCheck: false });
    await expectRefused(ctx, file, { type: 'restore' }, 'RESTORE_NOT_ALLOWED'); // backup clear
  });

  it('erasing every copy and rechecking gives four verified-clear stores, and restore is then refused (in memory only)', async () => {
    const ctx = setup();
    let file = (await ctx.command(await ctx.open(), { type: 'erase-primary' })).json as CaseFile;
    file = (await ctx.command(file, { type: 'scan' })).json;
    for (const store of ['analytics', 'export', 'backup']) {
      file = (await ctx.command(file, { type: 'erase-copy', store })).json;
      file = (await ctx.command(file, { type: 'inspect', store })).json;
    }
    expect(file.stores.map((s) => [s.finding, s.pendingCheck])).toEqual(Array(4).fill(['clear', false]));
    await expectRefused(ctx, file, { type: 'restore' }, 'RESTORE_NOT_ALLOWED');
  });
});

describe('analytics after a verified return (spec 02 task 8, CMD-11)', () => {
  it('sets analytics pendingCheck without changing its finding, and a later inspect reports the read', async () => {
    const { open, command } = setup();
    let file = (await command(await open(), { type: 'erase-primary' })).json as CaseFile;
    file = (await command(file, { type: 'scan' })).json;
    const before = finding(file, 'analytics');
    file = (await command(file, { type: 'restore' })).json;
    expect(file.events.at(-1)!.kind).toBe('return');
    expect(finding(file, 'analytics')).toEqual({ ...before, pendingCheck: true });
    for (const id of ['export', 'backup']) expect(finding(file, id).pendingCheck).toBe(false);
    file = (await command(file, { type: 'inspect', store: 'analytics' })).json;
    expect(finding(file, 'analytics')).toMatchObject({ finding: 'found', pendingCheck: false });
  });

  it.each([
    ['the replica stays empty', false, 'clear'],
    ['the stream repopulates the replica', true, 'found'],
  ])('keeps a cleared replica clear but pending after the return; the next read reports what it holds when %s', async (_name, repopulated, expected) => {
    const stores = new InMemoryCaseStores();
    const { open, command } = setup(stores);
    let file = (await command(await open(), { type: 'erase-primary' })).json as CaseFile;
    file = (await command(file, { type: 'scan' })).json;
    file = (await command(file, { type: 'erase-copy', store: 'analytics' })).json;
    file = (await command(file, { type: 'inspect', store: 'analytics' })).json;
    file = (await command(file, { type: 'restore' })).json;
    expect(finding(file, 'analytics')).toMatchObject({ finding: 'clear', pendingCheck: true });
    if (repopulated) stores.putOutOfBand(file.id, 'analytics');
    file = (await command(file, { type: 'scan' })).json;
    expect(finding(file, 'analytics')).toMatchObject({ finding: expected, pendingCheck: false });
  });

  it("keeps analytics' finding and sets pendingCheck when the verifying read fails", async () => {
    const stores = new InMemoryCaseStores();
    const { open, command } = setup(stores);
    let file = (await command(await open(), { type: 'erase-primary' })).json as CaseFile;
    file = (await command(file, { type: 'scan' })).json;
    const before = finding(file, 'analytics');
    stores.failReadsAfterNextImport();
    file = (await command(file, { type: 'restore' })).json;
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(finding(file, 'analytics')).toEqual({ ...before, pendingCheck: true });
  });
});

/**
 * Spec restore-verification-integrity-fix task 5 (#36), local failed-read control (2.14). BUG CONDITION EXPLORATION.
 * Counterexample on unfixed code: analytics { finding: 'found', pendingCheck: false } after the failed read;
 * expected { ...before, pendingCheck: true }.
 */
describe('failed confirming read over HTTP makes analytics pending (#36, 2.14)', () => {
  it('answers 200 with the restore event, primary unreachable, analytics pending and no return event', async () => {
    const stores = new InMemoryCaseStores();
    const { open, command } = setup(stores);
    let file = (await command(await open(), { type: 'erase-primary' })).json as CaseFile;
    file = (await command(file, { type: 'scan' })).json;
    const before = finding(file, 'analytics');
    stores.failReadsAfterNextImport();
    const res = await command(file, { type: 'restore' });
    expect(res.res.status).toBe(200);
    file = res.json as CaseFile;
    expect(file.events.some((e) => e.kind === 'restore')).toBe(true);
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(finding(file, 'primary')).toMatchObject({ finding: 'unreachable', checkedAt: null });
    expect(finding(file, 'analytics')).toEqual({ ...before, pendingCheck: true });
  });
});

describe('evidence honesty', () => {
  it('marks an unreadable store unreachable, never clear', async () => {
    const stores = new InMemoryCaseStores();
    const { open, command } = setup(stores);
    let file = (await command(await open(), { type: 'erase-primary' })).json as CaseFile;
    stores.setUnreachable('analytics', true);
    file = (await command(file, { type: 'scan' })).json;
    expect(finding(file, 'analytics')).toMatchObject({ finding: 'unreachable', checkedAt: null });
    expect(finding(file, 'primary').finding).toBe('clear');
    for (const id of ['export', 'backup']) expect(finding(file, id).finding).toBe('found');
  });

  it('does not report a return when the verifying primary read fails', async () => {
    const stores = new InMemoryCaseStores();
    const { open, command } = setup(stores);
    let file = (await command(await open(), { type: 'erase-primary' })).json as CaseFile;
    file = (await command(file, { type: 'scan' })).json;
    stores.failReadsAfterNextImport();
    file = (await command(file, { type: 'restore' })).json;
    expect(file.events.some((e) => e.kind === 'restore')).toBe(true);
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(finding(file, 'primary').finding).toBe('unreachable');
  });
});

describe('CORS and cookies', () => {
  it('answers preflight for the exact origin only', async () => {
    const { call } = setup();
    const ok = await call('OPTIONS', '/cases', undefined, { origin: ORIGIN, 'access-control-request-method': 'POST' });
    expect(ok.res.status).toBe(204);
    expect(ok.res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(ok.res.headers['access-control-allow-credentials']).toBe('true');
    expect(ok.res.headers['access-control-allow-methods']).toBe('GET, POST, OPTIONS');
    expect(ok.res.headers['access-control-allow-headers']).toBe('Content-Type');
    expect(ok.res.headers['vary']).toContain('Origin');

    const bad = await call('OPTIONS', '/cases', undefined, { origin: 'https://evil.example' });
    expect(bad.res.status).toBe(403);
    expect(bad.res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('adds CORS headers on real responses and rejects other origins', async () => {
    const { call, open } = setup();
    const file = await open();
    const good = await call('GET', `/cases/${file.id}`, undefined, { origin: ORIGIN });
    expect(good.res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(good.res.headers['access-control-allow-credentials']).toBe('true');
    const bad = await call('GET', `/cases/${file.id}`, undefined, { origin: 'https://evil.example' });
    expect(bad.res.status).toBe(403);
    expect(bad.res.headers['access-control-allow-origin']).toBeUndefined();
    expect(bad.res.headers['access-control-allow-origin']).not.toBe('*');
  });

  it('never sets cookies on any response', async () => {
    const { call, open, command } = setup();
    const file = await open();
    const responses = [
      await call('POST', '/cases', {}, { origin: ORIGIN, cookie: 'sid=abc' }),
      await call('GET', `/cases/${file.id}`),
      await command(file, { type: 'erase-primary' }),
      await call('GET', '/cases/AAAAAAAAAAAAAAAAAAAAAA'),
      await call('OPTIONS', '/cases', undefined, { origin: ORIGIN }),
      await call('PUT', '/cases'),
    ];
    for (const { res } of responses) {
      expect(Object.keys(res.headers).map((k) => k.toLowerCase())).not.toContain('set-cookie');
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('answers 405 with Allow for a wrong method on a known path', async () => {
    const { call } = setup();
    const r = await call('DELETE', '/cases/AAAAAAAAAAAAAAAAAAAAAA');
    expect(r.res.status).toBe(405);
    expect(r.res.headers['allow']).toBe('GET, OPTIONS');
  });
});

describe('abuse limits, expiry and privacy (spec 06 task 7; AWS-3, AWS-7)', () => {
  const T0 = Date.UTC(2026, 9, 31, 12);
  /** Default TTL plus the lease margin (`ACTIVE_CASE_LEASE_MARGIN_SECONDS`). */
  const LEASE = 3600 + 60;
  const VISITOR = { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'Mozilla/5.0 (VisitorAgent/9.9)', cookie: 'sid=visitor-cookie' };

  /** One handler whose default state, journal and cap all run on this test's clock. */
  function limited(maxActiveCases = 100, stores = new InMemoryCaseStores()) {
    let t = T0;
    const lines: RequestLogLine[] = [];
    let seeds = 0;
    const counted = { reader: stores.reader, writer: { ...stores.writer, seed: (id: string) => { seeds++; return stores.writer.seed(id); } } };
    const handle = createHandler({ allowedOrigin: ORIGIN, stores: counted, now: () => new Date(t), maxActiveCases, log: (l) => lines.push(l) });
    async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
      const res = await handle({ method, path, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { res, json: res.body ? JSON.parse(res.body) : undefined };
    }
    const open = async () => {
      const r = await call('POST', '/cases', {});
      expect(r.res.status).toBe(201);
      return r.json as CaseFile;
    };
    let n = 0;
    const command = (file: CaseFile, cmd: unknown, expectedRevision = file.revision) =>
      call('POST', `/cases/${file.id}/commands`, { commandId: `limit-${++n}`, expectedRevision, command: cmd });
    return { handle, call, open, command, lines, stores, seeds: () => seeds, advance: (s: number) => { t += s * 1000; } };
  }

  it('isolates two cases created back to back: different IDs, and commands on one leave the other unchanged', async () => {
    const { call, open, command, stores } = limited();
    const a = await open();
    const b = await open();
    expect(a.id).not.toBe(b.id);
    const bBefore = (await call('GET', `/cases/${b.id}`)).json;
    let file = (await command(a, { type: 'erase-primary' })).json as CaseFile;
    file = (await command(file, { type: 'scan' })).json;
    file = (await command(file, { type: 'restore' })).json;
    expect(file.events.at(-1)!.kind).toBe('return');
    expect((await call('GET', `/cases/${b.id}`)).json).toEqual(bBefore);
    for (const id of ['primary', 'analytics', 'export', 'backup'] as const) expect(await stores.reader.read(b.id, id, IN_MEMORY_SEED)).toEqual({ state: 'PRESENT' });
    // A's revision and command ID sent to B's URL are judged against B only.
    const cross = await call('POST', `/cases/${b.id}/commands`, { commandId: 'limit-1', expectedRevision: file.revision, command: { type: 'scan' } });
    expect(cross.res.status).toBe(409);
    expect(cross.json).toEqual({ code: 'STALE_REVISION' });
    expect((await call('GET', `/cases/${b.id}`)).json).toEqual(bBefore);
  });

  it('answers 404 CASE_NOT_FOUND for an unknown ID on GET and on commands', async () => {
    const { call } = limited();
    for (const r of [
      await call('GET', '/cases/AAAAAAAAAAAAAAAAAAAAAA'),
      await call('POST', '/cases/AAAAAAAAAAAAAAAAAAAAAA/commands', { commandId: 'c1', expectedRevision: 0, command: { type: 'erase-primary' } }),
    ]) {
      expect(r.res.status).toBe(404);
      expect(r.json).toEqual({ code: 'CASE_NOT_FOUND' });
    }
  });

  it('expires a case 1 hour after its last write on the handler clock: 404 on GET and on commands', async () => {
    const { call, open, command, advance } = limited();
    const file = await open();
    advance(1800);
    const erased = (await command(file, { type: 'erase-primary' })).json as CaseFile;
    advance(3599);
    expect((await call('GET', `/cases/${file.id}`)).res.status).toBe(200);
    advance(1);
    const got = await call('GET', `/cases/${file.id}`);
    expect(got.res.status).toBe(404);
    expect(got.json).toEqual({ code: 'CASE_NOT_FOUND' });
    const cmd = await command(erased, { type: 'scan' });
    expect(cmd.res.status).toBe(404);
    expect(cmd.json).toEqual({ code: 'CASE_NOT_FOUND' });
  });

  it('answers 429 CASE_LIMIT_REACHED at the active-case cap without seeding, and opens cases again once earlier ones expire', async () => {
    const { call, open, advance, seeds } = limited(2);
    const a = await open();
    await open();
    const refused = await call('POST', '/cases', {}, { origin: ORIGIN });
    expect(refused.res.status).toBe(429);
    expect(refused.json).toEqual({ code: 'CASE_LIMIT_REACHED' });
    expect(refused.res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(seeds()).toBe(2);

    advance(3600);
    expect((await call('GET', `/cases/${a.id}`)).res.status).toBe(404);
    // The lease outlives the case by the margin, so the slot frees a minute later.
    expect((await call('POST', '/cases', {})).res.status).toBe(429);
    advance(LEASE - 3600);
    await open();
    await open();
    expect((await call('POST', '/cases', {})).res.status).toBe(429);
    expect(seeds()).toBe(4);
  });

  it('keeps counting a case that commands keep alive past its first lease', async () => {
    const { call, open, command, advance } = limited(1);
    const a = await open();
    advance(3000);
    expect((await command(a, { type: 'erase-primary' })).res.status).toBe(200);
    advance(LEASE - 3000 + 1);
    expect((await call('GET', `/cases/${a.id}`)).res.status).toBe(200);
    expect((await call('POST', '/cases', {})).res.status).toBe(429);
    advance(3000);
    expect((await call('GET', `/cases/${a.id}`)).res.status).toBe(404);
    expect((await call('POST', '/cases', {})).res.status).toBe(201);
  });

  it('refuses a body over the size limit with 413 BODY_TOO_LARGE on both write routes, before touching the case', async () => {
    const { handle, call, open } = limited();
    const file = await open();
    const over = 'x'.repeat(MAX_REQUEST_BODY_BYTES + 1);
    for (const path of ['/cases', `/cases/${file.id}/commands`, '/cases/AAAAAAAAAAAAAAAAAAAAAA/commands']) {
      const r = await handle({ method: 'POST', path, headers: { origin: ORIGIN }, body: over });
      expect(r.status).toBe(413);
      expect(JSON.parse(r.body)).toEqual({ code: 'BODY_TOO_LARGE' });
      expect(r.headers['access-control-allow-origin']).toBe(ORIGIN);
    }
    // Multi-byte characters count as bytes, not characters.
    const wide = await handle({ method: 'POST', path: '/cases', headers: {}, body: 'é'.repeat(MAX_REQUEST_BODY_BYTES / 2 + 1) });
    expect(wide.status).toBe(413);
    // Exactly at the limit is parsed (and here refused as invalid JSON, not as too large).
    const atLimit = await handle({ method: 'POST', path: '/cases', headers: {}, body: 'x'.repeat(MAX_REQUEST_BODY_BYTES) });
    expect(atLimit.status).toBe(400);
    // A transport that refused the body (Fastify bodyLimit) gets the same answer.
    const refused = await handle({ method: 'POST', path: `/cases/${file.id}/commands`, headers: {}, bodyTooLarge: true });
    expect(refused.status).toBe(413);
    expect(JSON.parse(refused.body)).toEqual({ code: 'BODY_TOO_LARGE' });
    expect((await call('GET', `/cases/${file.id}`)).json).toEqual(file);
  });

  it('sets no cookie on any response, including 404, 413 and 429', async () => {
    const { handle, call, open } = limited(1);
    const file = await open();
    const responses = [
      (await call('GET', `/cases/${file.id}`, undefined, VISITOR)).res,
      (await call('POST', '/cases', {}, VISITOR)).res,
      (await call('GET', '/cases/AAAAAAAAAAAAAAAAAAAAAA', undefined, VISITOR)).res,
      await handle({ method: 'POST', path: '/cases', headers: VISITOR, body: 'x'.repeat(MAX_REQUEST_BODY_BYTES + 1) }),
    ];
    expect(responses.map((r) => r.status)).toEqual([200, 429, 404, 413]);
    for (const r of responses) expect(Object.keys(r.headers).map((k) => k.toLowerCase())).not.toContain('set-cookie');
  });

  it('logs one line per request with method, route, status, short codes and a 12-hex case hash only', async () => {
    const { handle, call, open, command, lines } = limited(1);
    const file = await open();
    await command(file, { type: 'erase-primary' });
    await call('POST', `/cases/${file.id}/commands`, { commandId: 'x', expectedRevision: 0, command: { type: 'scan' } }, VISITOR);
    await call('POST', '/cases', {}, VISITOR);
    await call('GET', '/cases/AAAAAAAAAAAAAAAAAAAAAA', undefined, VISITOR);
    await handle({ method: 'POST', path: '/cases', headers: VISITOR, body: 'x'.repeat(MAX_REQUEST_BODY_BYTES + 1) });
    await call('OPTIONS', '/cases', undefined, { ...VISITOR, origin: ORIGIN });
    await call('GET', '/cases', undefined, { ...VISITOR, origin: 'https://evil.example' });
    await call('BREW', '/../../etc/passwd', undefined, VISITOR);

    const hash = createHash('sha256').update(file.id, 'utf8').digest('hex').slice(0, 12);
    expect(lines).toEqual([
      { method: 'POST', route: '/cases', status: 201, case: hash },
      { method: 'POST', route: '/cases/{id}/commands', status: 200, case: hash, command: 'erase-primary' },
      { method: 'POST', route: '/cases/{id}/commands', status: 409, case: hash, command: 'scan', code: 'STALE_REVISION' },
      { method: 'POST', route: '/cases', status: 429, code: 'CASE_LIMIT_REACHED' },
      { method: 'GET', route: '/cases/{id}', status: 404, case: createHash('sha256').update('AAAAAAAAAAAAAAAAAAAAAA').digest('hex').slice(0, 12), code: 'CASE_NOT_FOUND' },
      { method: 'POST', route: '/cases', status: 413, code: 'BODY_TOO_LARGE' },
      { method: 'OPTIONS', route: '/cases', status: 204 },
      { method: 'GET', route: '/cases', status: 403, code: 'ORIGIN_NOT_ALLOWED' },
      { method: 'OTHER', route: 'other', status: 404, code: 'NOT_FOUND' },
    ]);
    const text = JSON.stringify(lines);
    for (const secret of [file.id, '203.0.113.7', 'VisitorAgent', 'visitor-cookie', 'evil.example', 'Evelyn', 'CUS-0713', 'passwd']) expect(text).not.toContain(secret);
  });

  it('logs a thrown store error as status 500 with its short code, and still throws it', async () => {
    const lines: RequestLogLine[] = [];
    const mem = new InMemoryCaseStores();
    const handle = createHandler({
      allowedOrigin: ORIGIN,
      stores: { reader: mem.reader, writer: { ...mem.writer, seed: async () => { throw Object.assign(new Error('WRITE_FAILED'), { name: 'WRITE_FAILED' }); } } },
      log: (l) => lines.push(l),
    });
    await expect(handle({ method: 'POST', path: '/cases', headers: VISITOR, body: '{}' })).rejects.toThrow('WRITE_FAILED');
    expect(lines).toEqual([{ method: 'POST', route: '/cases', status: 500, code: 'WRITE_FAILED' }]);
  });
});

/**
 * Spec restore-verification-integrity-fix task 10 (#35), over HTTP. The first delivery imported and died
 * before its `written` checkpoint: the journal holds `read` and the primary holds the item.
 */
describe('retry at phase read over HTTP (#35)', () => {
  async function crashedDelivery(foreign: boolean) {
    const stores = new InMemoryCaseStores();
    const journal = new InMemoryRestoreJournal();
    const handle = createHandler({ allowedOrigin: ORIGIN, stores, journal, now: () => new Date(Date.UTC(2026, 9, 31, 12, 0, 0)) });
    const call = async (path: string, body?: unknown) => {
      const res = await handle({ method: 'POST', path, headers: {}, body: body === undefined ? undefined : JSON.stringify(body) });
      return { res, json: JSON.parse(res.body) };
    };
    let file = (await call('/cases', {})).json as CaseFile;
    file = (await call(`/cases/${file.id}/commands`, { commandId: 'erase', expectedRevision: file.revision, command: { type: 'erase-primary' } })).json;
    file = (await call(`/cases/${file.id}/commands`, { commandId: 'scan', expectedRevision: file.revision, command: { type: 'scan' } })).json;
    await journal.put({ caseId: file.id, commandId: 'restore-1', snapshotRef: 'SNP-0042', phase: 'read' });
    await stores.writer.importBackupToPrimary(file.id, IN_MEMORY_SEED, 'restore-1');
    if (foreign) stores.putOutOfBand(file.id, 'primary', { commandId: 'restore-other', versionId: IN_MEMORY_SEED.snapshotVersionId });
    return { call, file, journal };
  }

  it('answers 200 with restore and return, and no Set-Cookie', async () => {
    const { call, file, journal } = await crashedDelivery(false);
    const r = await call(`/cases/${file.id}/commands`, { commandId: 'restore-1', expectedRevision: file.revision, command: { type: 'restore' } });
    expect(r.res.status).toBe(200);
    expect(Object.keys(r.res.headers).map((k) => k.toLowerCase())).not.toContain('set-cookie');
    expect((r.json as CaseFile).events.slice(-2).map((e) => e.kind)).toEqual(['restore', 'return']);
    expect((await journal.get(file.id, 'restore-1'))?.phase).toBe('verified');
  });

  it('answers 422 RESTORE_CONFLICT with a body holding only the code for a foreign item', async () => {
    const { call, file } = await crashedDelivery(true);
    const r = await call(`/cases/${file.id}/commands`, { commandId: 'restore-1', expectedRevision: file.revision, command: { type: 'restore' } });
    expect(r.res.status).toBe(422);
    expect(r.json).toEqual({ code: 'RESTORE_CONFLICT' });
    expect(Object.keys(r.res.headers).map((k) => k.toLowerCase())).not.toContain('set-cookie');
    expect(r.res.body).not.toContain('restore-other');
  });
});