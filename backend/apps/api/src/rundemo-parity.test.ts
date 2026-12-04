/**
 * Spec 02 task 11 (CMD-1 to CMD-13): the backend command handler is compared step by step with the
 * frontend simulator `runDemo` (lib/case.ts, read-only here) for the evaluation scenarios in
 * docs/backend-handoff.md. In-memory adapters only; no AWS.
 *
 * Normalized: the case ID and every timestamp (the two sides use different clocks).
 * Allowed difference: after a verified `return`, the backend sets analytics `pendingCheck: true` (CMD-11);
 * `runDemo` does not.
 */
import { describe, expect, it } from 'vitest';
import type { CaseFile } from '@afterimage/contracts';
import { createHandler } from './handler.js';
import { InMemoryCaseStores } from './case-stores.js';

// Loaded by variable path: the frontend file sits outside this package's tsconfig rootDir.
const DEMO_PATH = '../../../../lib/case.ts';
const demo = (await import(/* @vite-ignore */ DEMO_PATH)) as {
  startDemo(id: string, at: string): { file: CaseFile; copies: Record<string, boolean> };
  runDemo(s: unknown, c: unknown, at: string): { file: CaseFile; copies: Record<string, boolean> };
};

type Cmd = { type: string; store?: string };

function normalize(file: CaseFile): unknown {
  const copy = structuredClone(file) as CaseFile & Record<string, unknown>;
  copy.id = 'CASE';
  copy.startedAt = 'T';
  for (const s of copy.stores) if (s.checkedAt !== null) s.checkedAt = 'T';
  for (const e of copy.events) {
    e.at = 'T';
    // The backend names the store and the UTC read time in the detail; runDemo says only "The read".
    // Compare the observed outcome and nothing else in that sentence.
    const outcome = /(found no matching|returned a matching) customer record/.exec(e.detail);
    if (e.kind === 'inspection' && outcome) e.detail = outcome[0];
    if (e.kind === 'return') e.detail = e.detail.replace(/^(A|.+? read at \S+) (read )?confirmed/, 'A read confirmed');
  }
  return copy;
}

function harness() {
  const handle = createHandler({
    allowedOrigin: 'https://afterimage.example',
    stores: new InMemoryCaseStores(),
    now: () => new Date(Date.UTC(2026, 9, 31, 12, 0, 0)),
  });
  let n = 0;
  let file!: CaseFile;
  let sim!: ReturnType<typeof demo.startDemo>;
  const at = '2026-10-31T12:00:00.000Z';

  async function open() {
    const res = await handle({ method: 'POST', path: '/cases', headers: {}, body: '{}' });
    file = JSON.parse(res.body);
    sim = demo.startDemo(file.id, at);
    expect(normalize(file)).toEqual(normalize(sim.file));
  }

  async function send(command: Cmd, revision = file.revision, commandId = `c-${++n}`) {
    const res = await handle({
      method: 'POST', path: `/cases/${file.id}/commands`, headers: {},
      body: JSON.stringify({ commandId, expectedRevision: revision, command }),
    });
    return { res, json: res.body ? JSON.parse(res.body) : undefined };
  }

  /** Runs one command on both sides and compares. `analyticsPending` marks the CMD-11 difference. */
  async function step(command: Cmd, analyticsPending = false) {
    const r = await send(command);
    expect(r.res.status).toBe(200);
    file = r.json;
    sim = demo.runDemo(sim, command, at);
    const expected = normalize(sim.file) as CaseFile;
    if (analyticsPending) {
      const a = expected.stores.find((s) => s.id === 'analytics')!;
      expect(a.pendingCheck).toBe(false);
      a.pendingCheck = true;
    }
    expect(normalize(file)).toEqual(expected);
  }

  /** Both sides refuse and the backend leaves the case unchanged (CMD-12). */
  async function refused(command: Cmd, code: string) {
    const before = structuredClone(file);
    const r = await send(command);
    expect(r.res.status).toBe(422);
    expect(r.json).toEqual({ code });
    expect(() => demo.runDemo(sim, command, at)).toThrow();
    const again = await handle({ method: 'GET', path: `/cases/${file.id}`, headers: {} });
    expect(JSON.parse(again.body)).toEqual(before);
  }

  return { open, step, refused, send, handle, get file() { return file; } };
}

describe('backend matches runDemo for the handoff evaluation scenarios', () => {
  it('1. erase primary, then scan: 1 clear and 3 found (CMD-1, CMD-2)', async () => {
    const h = harness();
    await h.open();
    await h.step({ type: 'erase-primary' });
    await h.step({ type: 'scan' });
    expect(h.file.stores.map((s) => s.finding)).toEqual(['clear', 'found', 'found', 'found']);
  });

  it('2. restore straight after the scan, then compare the restore and return events (CMD-6 to CMD-8, CMD-11)', async () => {
    const h = harness();
    await h.open();
    await h.step({ type: 'erase-primary' });
    await h.step({ type: 'scan' });
    await h.step({ type: 'restore' }, true);
    expect(h.file.events.slice(-2).map((e) => e.kind)).toEqual(['restore', 'return']);
    expect(h.file.stores.find((s) => s.id === 'primary')).toMatchObject({ finding: 'returned', sourceId: 'backup' });
  });

  it('3. clear replica and export, keep backup, then restore (CMD-5, CMD-6, CMD-11)', async () => {
    const h = harness();
    await h.open();
    await h.step({ type: 'erase-primary' });
    await h.step({ type: 'scan' });
    for (const store of ['analytics', 'export']) {
      await h.step({ type: 'erase-copy', store });
      await h.step({ type: 'inspect', store });
    }
    expect(h.file.stores.map((s) => s.finding)).toEqual(['clear', 'clear', 'clear', 'found']);
    await h.step({ type: 'restore' }, true);
  });

  it('4. remove the backup copy and recheck: restore is refused, as in runDemo (CMD-12, CMD-13)', async () => {
    const h = harness();
    await h.open();
    await h.refused({ type: 'scan' }, 'ERASE_PRIMARY_FIRST');
    await h.step({ type: 'erase-primary' });
    await h.refused({ type: 'restore' }, 'RESTORE_NOT_ALLOWED');
    await h.step({ type: 'scan' });
    await h.step({ type: 'erase-copy', store: 'backup' });
    await h.refused({ type: 'restore' }, 'RESTORE_NOT_ALLOWED');
    await h.step({ type: 'inspect', store: 'backup' });
    expect(h.file.stores.find((s) => s.id === 'backup')).toMatchObject({ finding: 'clear', pendingCheck: false });
    await h.refused({ type: 'restore' }, 'RESTORE_NOT_ALLOWED');
    for (const store of ['analytics', 'export']) {
      await h.step({ type: 'erase-copy', store });
      await h.step({ type: 'inspect', store });
    }
    expect(h.file.stores.map((s) => s.finding)).toEqual(Array(4).fill('clear'));
  });

  it('5. identical envelope twice adds no event; a new command on the old revision gets 409 (CMD-4)', async () => {
    const h = harness();
    await h.open();
    const rev = h.file.revision;
    const first = await h.send({ type: 'erase-primary' }, rev, 'same');
    const again = await h.send({ type: 'erase-primary' }, rev, 'same');
    expect(again.res.status).toBe(200);
    expect(again.json).toEqual(first.json);
    expect(again.json.events).toHaveLength(2);
    const stale = await h.send({ type: 'scan' }, rev, 'new');
    expect(stale.res.status).toBe(409);
    expect(stale.json.code).toBe('STALE_REVISION');
  });
});
