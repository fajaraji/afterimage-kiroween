/**
 * TEST HELPER: conformance cases for the case-state port (`case-state.ts`). Nothing calls it at run time.
 *
 * It is runner-agnostic so that `apps/api` (in-memory implementation) and `packages/aws-adapters`
 * (DynamoDB implementation over a fake table) run the same cases with their own vitest:
 *
 *   for (const c of caseStateConformance((now) => make(now))) it(c.name, c.run);
 *
 * The factory gets a clock the suite controls and must use `DEFAULT_CASE_TTL_SECONDS`.
 * All data is fictional.
 */
import type { CaseFile } from './casefile.js';
import type { SeedRecord } from './case-stores.js';
import { DEFAULT_CASE_TTL_SECONDS, type CaseState, type CaseStateStore, type RestoreJournal } from './case-state.js';
import { ACTIVE_CASE_LEASE_MARGIN_SECONDS, type ActiveCaseCap } from './limits.js';

export interface CaseStateFixture {
  cases: CaseStateStore;
  journal: RestoreJournal;
}
export interface ConformanceCase {
  name: string;
  run: () => Promise<void>;
}

class ConformanceFailure extends Error {
  override name = 'ConformanceFailure';
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ConformanceFailure(message);
}

/** JSON with sorted object keys, so key order (which a store may not keep) does not matter. */
function canonical(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (typeof v === 'object' && v !== null) {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])]));
    }
    return v;
  };
  return JSON.stringify(sort(value)) ?? 'undefined';
}

function same(actual: unknown, expected: unknown, message: string): void {
  const a = canonical(actual);
  const e = canonical(expected);
  check(a === e, `${message}: expected ${e}, got ${a}`);
}

async function rejectsWith(run: () => Promise<unknown>, code: string, message: string): Promise<void> {
  try {
    await run();
  } catch (err) {
    check((err as { message?: unknown } | null)?.message === code, `${message}: expected ${code}, got ${String((err as Error)?.message)}`);
    return;
  }
  throw new ConformanceFailure(`${message}: expected ${code}, nothing was thrown`);
}

const T0 = Date.UTC(2026, 9, 31, 12, 0, 0);
/** Case IDs in the API's format: 22 base64url characters. */
const caseId = (n: number) => `conformance${n}`.padEnd(22, 'A');
/** The frontend sends `crypto.randomUUID()` command IDs. */
const UUID_COMMAND = 'babfb798-0015-4bcb-9ea7-18728e6b9411';
const SEED: SeedRecord = { exportVersionId: 'conformance-export-v1', snapshotVersionId: 'conformance-snapshot-v1', recordTag: 'conformance-tag-01' };
const STORES = ['primary', 'analytics', 'export', 'backup'] as const;

function file(id: string, revision: number, label = 'a'): CaseFile {
  const at = new Date(T0).toISOString();
  return {
    version: 1, id, revision, reference: 'ER-017', subject: { name: 'Evelyn Marlow', id: 'CUS-0713' }, startedAt: at,
    erasureRequested: revision > 0,
    stores: STORES.map((s) => ({ id: s, finding: 'unchecked', pendingCheck: false, checkedAt: null, sourceId: s === 'primary' ? null : 'primary' })),
    events: Array.from({ length: revision + 1 }, (_, i) => ({
      seq: i + 1, at, kind: i === 0 ? 'opened' : 'inspection', title: `Event ${i + 1} ${label}`, detail: 'Fictional conformance event.', store: i === 0 ? null : 'primary',
    })),
  };
}

const opened = (id: string): CaseState => ({ file: file(id, 0), seed: { ...SEED } });
const after = (id: string, revision: number, commandId: string, label = 'a'): CaseState => ({
  file: file(id, revision, label),
  seed: { ...SEED },
  lastCommand: { commandId, fingerprint: JSON.stringify([revision - 1, { type: 'scan', label }]) },
});

export function caseStateConformance(make: (now: () => Date) => CaseStateFixture): ConformanceCase[] {
  const setup = () => {
    let t = T0;
    const fixture = make(() => new Date(t));
    return { ...fixture, advance: (seconds: number) => { t += seconds * 1000; } };
  };
  const cases: ConformanceCase[] = [];
  const add = (name: string, run: () => Promise<void>) => cases.push({ name, run });

  add('create then get returns the stored case, as a copy', async () => {
    const { cases: store } = setup();
    const input = opened(caseId(1));
    await store.create(input);
    const expected = structuredClone(input);
    input.file.events.push({ ...input.file.events[0]!, seq: 99 });
    const got = await store.get(caseId(1));
    same(got, expected, 'get after create');
    got!.file.revision = 42;
    got!.seed.recordTag = 'changed-by-caller';
    same(await store.get(caseId(1)), expected, 'get after the caller changed a returned copy');
  });

  add('unknown and malformed IDs read as absent', async () => {
    const { cases: store, journal } = setup();
    await store.create(opened(caseId(1)));
    check((await store.get(caseId(2))) === undefined, 'unknown case ID');
    check((await store.get('../etc/passwd')) === undefined, 'malformed case ID');
    check((await store.get('')) === undefined, 'empty case ID');
    check((await store.getCommand(caseId(1), 'never-sent')) === undefined, 'unknown command ID');
    check((await store.getCommand(caseId(2), 'never-sent')) === undefined, 'command on an unknown case');
    check((await journal.get(caseId(1), 'never-sent')) === undefined, 'unknown journal entry');
  });

  add('create refuses an existing ID with CASE_EXISTS and keeps the first case', async () => {
    const { cases: store } = setup();
    await store.create(opened(caseId(1)));
    await rejectsWith(() => store.create({ ...opened(caseId(1)), seed: { ...SEED, recordTag: 'second-seed-tag' } }), 'CASE_EXISTS', 'second create');
    same(await store.get(caseId(1)), opened(caseId(1)), 'case after a refused create');
  });

  add('save at the expected revision replaces the case and its last command in one write', async () => {
    const { cases: store } = setup();
    await store.create(opened(caseId(1)));
    check((await store.save(after(caseId(1), 1, 'cmd-1'), 0)) === 'saved', 'save at revision 0');
    same(await store.get(caseId(1)), after(caseId(1), 1, 'cmd-1'), 'case after save');
    check((await store.save(after(caseId(1), 2, UUID_COMMAND), 1)) === 'saved', 'save at revision 1 with a UUID command ID');
    same(await store.get(caseId(1)), after(caseId(1), 2, UUID_COMMAND), 'case after the second save');
  });

  add('save with a stale revision writes nothing', async () => {
    const { cases: store } = setup();
    await store.create(opened(caseId(1)));
    await store.save(after(caseId(1), 1, 'cmd-1'), 0);
    check((await store.save(after(caseId(1), 1, 'cmd-2', 'b'), 0)) === 'stale', 'second writer at revision 0');
    check((await store.save(after(caseId(1), 3, 'cmd-3', 'c'), 2)) === 'stale', 'writer ahead of the stored revision');
    same(await store.get(caseId(1)), after(caseId(1), 1, 'cmd-1'), 'case after the stale saves');
  });

  add('of two concurrent saves at the same revision exactly one wins, and the case is the winner', async () => {
    const { cases: store } = setup();
    await store.create(opened(caseId(1)));
    const a = after(caseId(1), 1, 'cmd-a', 'a');
    const b = after(caseId(1), 1, 'cmd-b', 'b');
    const [ra, rb] = await Promise.all([store.save(a, 0), store.save(b, 0)]);
    same([ra, rb].sort(), ['saved', 'stale'], 'results of two concurrent saves');
    same(await store.get(caseId(1)), ra === 'saved' ? a : b, 'case after the race');
  });

  add('save never creates a case', async () => {
    const { cases: store } = setup();
    check((await store.save(after(caseId(3), 1, 'cmd-1'), 0)) === 'stale', 'save of an unknown case');
    check((await store.get(caseId(3))) === undefined, 'unknown case after save');
  });

  add('save refuses a malformed transition without writing', async () => {
    const { cases: store } = setup();
    await store.create(opened(caseId(1)));
    await rejectsWith(() => store.save(after(caseId(1), 3, 'cmd-1'), 0), 'INVALID_TRANSITION', 'revision jump');
    await rejectsWith(() => store.save({ file: file(caseId(1), 1), seed: { ...SEED } }, 0), 'INVALID_TRANSITION', 'save without lastCommand');
    same(await store.get(caseId(1)), opened(caseId(1)), 'case after refused saves');
  });

  add('the command log keeps the first entry per case and command ID', async () => {
    const { cases: store } = setup();
    await store.create(opened(caseId(1)));
    await store.create(opened(caseId(2)));
    const first = { fingerprint: '[0,{"type":"erase-primary"}]', response: file(caseId(1), 1, 'first') };
    await store.putCommand(caseId(1), UUID_COMMAND, first);
    same(await store.getCommand(caseId(1), UUID_COMMAND), first, 'logged command');
    await store.putCommand(caseId(1), UUID_COMMAND, { fingerprint: '[0,{"type":"scan"}]', response: file(caseId(1), 1, 'second') });
    same(await store.getCommand(caseId(1), UUID_COMMAND), first, 'logged command after a second put');
    check((await store.getCommand(caseId(2), UUID_COMMAND)) === undefined, 'same command ID on another case');
  });

  add('restore journal entries persist per case and command ID', async () => {
    const { journal } = setup();
    const base = { caseId: caseId(1), commandId: 'restore-1', snapshotRef: 'SNP-0042' };
    await journal.put({ ...base, phase: 'read' });
    same(await journal.get(caseId(1), 'restore-1'), { ...base, phase: 'read' }, 'entry after read');
    const written = { ...base, phase: 'written' as const, writtenAt: '2026-10-31T12:00:05.000Z' };
    await journal.put(written);
    same(await journal.get(caseId(1), 'restore-1'), written, 'entry after written');
    check((await journal.get(caseId(2), 'restore-1')) === undefined, 'same command ID on another case');
    check((await journal.get(caseId(1), 'restore-2')) === undefined, 'another command ID on the same case');
  });

  add(`every item expires ${DEFAULT_CASE_TTL_SECONDS} s after its last write and then reads as absent`, async () => {
    const { cases: store, journal, advance } = setup();
    await store.create(opened(caseId(1)));
    await store.putCommand(caseId(1), 'cmd-0', { fingerprint: 'f', response: file(caseId(1), 0) });
    await journal.put({ caseId: caseId(1), commandId: 'restore-1', snapshotRef: 'SNP-0042', phase: 'read' });

    advance(DEFAULT_CASE_TTL_SECONDS - 1);
    check((await store.get(caseId(1))) !== undefined, 'case one second before expiry');
    check((await store.save(after(caseId(1), 1, 'cmd-1'), 0)) === 'saved', 'save one second before expiry');

    advance(2);
    check((await store.get(caseId(1))) !== undefined, 'case after the save refreshed its expiry');
    check((await store.getCommand(caseId(1), 'cmd-0')) === undefined, 'expired command log entry');
    check((await journal.get(caseId(1), 'restore-1')) === undefined, 'expired journal entry');

    advance(DEFAULT_CASE_TTL_SECONDS);
    check((await store.get(caseId(1))) === undefined, 'expired case');
    check((await store.save(after(caseId(1), 2, 'cmd-2'), 1)) === 'stale', 'save of an expired case');
    check((await store.get(caseId(1))) === undefined, 'expired case after a refused save');
  });

  return cases;
}

/**
 * Conformance cases for the active-case cap (`limits.ts`, spec 06 task 7, AWS-7). The factory gets a
 * clock the suite controls and the cap to enforce, and must use `DEFAULT_CASE_TTL_SECONDS`.
 */
export function activeCaseCapConformance(make: (now: () => Date, maxActive: number) => ActiveCaseCap): ConformanceCase[] {
  const LEASE = DEFAULT_CASE_TTL_SECONDS + ACTIVE_CASE_LEASE_MARGIN_SECONDS;
  const setup = (maxActive: number) => {
    let t = T0;
    const cap = make(() => new Date(t), maxActive);
    return { cap, advance: (seconds: number) => { t += seconds * 1000; } };
  };
  const cases: ConformanceCase[] = [];
  const add = (name: string, run: () => Promise<void>) => cases.push({ name, run });

  add('claims up to the cap, then refuses without taking a slot, and a released slot can be claimed once', async () => {
    const { cap } = setup(3);
    for (const n of [1, 2, 3]) check((await cap.claim(caseId(n))) === 'claimed', `claim ${n} of 3`);
    check((await cap.claim(caseId(4))) === 'full', 'claim over the cap');
    check((await cap.claim(caseId(4))) === 'full', 'second claim over the cap');
    await cap.release(caseId(1));
    check((await cap.claim(caseId(4))) === 'claimed', 'claim after a release');
    check((await cap.claim(caseId(5))) === 'full', 'claim after the freed slot was taken');
  });

  add('a case that already holds a lease is claimed again without a second slot', async () => {
    const { cap } = setup(2);
    check((await cap.claim(caseId(1))) === 'claimed', 'first claim');
    check((await cap.claim(caseId(1))) === 'claimed', 'same case again');
    check((await cap.claim(caseId(2))) === 'claimed', 'second case');
    check((await cap.claim(caseId(3))) === 'full', 'third case over a cap of 2');
  });

  add(`a lease stops counting ${LEASE} s after its last claim, so expired cases free their slots`, async () => {
    const { cap, advance } = setup(1);
    check((await cap.claim(caseId(1))) === 'claimed', 'claim');
    advance(LEASE - 1);
    check((await cap.claim(caseId(2))) === 'full', 'one second before the lease ends');
    advance(1);
    check((await cap.claim(caseId(2))) === 'claimed', 'when the lease ends');
  });

  add('refresh extends the lease, so a case kept alive by commands keeps counting', async () => {
    const { cap, advance } = setup(1);
    await cap.claim(caseId(1));
    advance(DEFAULT_CASE_TTL_SECONDS);
    await cap.refresh(caseId(1));
    advance(ACTIVE_CASE_LEASE_MARGIN_SECONDS + 10);
    check((await cap.claim(caseId(2))) === 'full', 'past the first lease, within the refreshed one');
    advance(DEFAULT_CASE_TTL_SECONDS);
    check((await cap.claim(caseId(2))) === 'claimed', 'past the refreshed lease');
  });

  add('refresh never refuses: a case without a live lease gets one, also at the cap', async () => {
    const { cap } = setup(1);
    await cap.claim(caseId(1));
    await cap.refresh(caseId(2));
    await cap.release(caseId(1));
    check((await cap.claim(caseId(3))) === 'full', 'the refreshed case holds the only slot');
  });

  add('release of a case without a lease changes nothing', async () => {
    const { cap } = setup(1);
    await cap.release(caseId(9));
    check((await cap.claim(caseId(1))) === 'claimed', 'claim after an empty release');
    await cap.release(caseId(9));
    check((await cap.claim(caseId(2))) === 'full', 'the slot is still taken');
  });

  add('of two concurrent claims for the last slot exactly one wins', async () => {
    const { cap } = setup(2);
    await cap.claim(caseId(1));
    const results = await Promise.all([cap.claim(caseId(2)), cap.claim(caseId(3))]);
    same([...results].sort(), ['claimed', 'full'], 'results of two concurrent claims');
    check((await cap.claim(caseId(4))) === 'full', 'the cap after the race');
  });

  add('refuses a malformed case ID before writing', async () => {
    const { cap } = setup(1);
    await rejectsWith(() => cap.claim('../etc/passwd'), 'INVALID_CASE_ID', 'claim');
    await rejectsWith(() => cap.refresh('short'), 'INVALID_CASE_ID', 'refresh');
    await rejectsWith(() => cap.release(`${caseId(1)}#x`), 'INVALID_CASE_ID', 'release');
    check((await cap.claim(caseId(1))) === 'claimed', 'the slot is still free');
  });

  return cases;
}
