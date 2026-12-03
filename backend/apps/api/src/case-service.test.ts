import { describe, expect, it } from 'vitest';
import { parseCaseFile, type CaseFile, type CaseState, type CaseStateStore, type CaseStoreId } from '@afterimage/contracts';
import type { ActiveCaseCap } from '@afterimage/contracts';
import { InMemoryActiveCases } from './active-cases.js';
import { CaseLimitReached, CaseService, type Command } from './case-service.js';
import { InMemoryCaseState } from './case-state.js';
import { IN_MEMORY_SEED, InMemoryCaseStores, type CaseStores, type SeedRecord } from './case-stores.js';
import { InMemoryRestoreJournal, type RestoreJournalEntry, type RestorePhase } from './restore-journal.js';

function clock() {
  let t = 0;
  return () => new Date(Date.UTC(2026, 9, 31, 12, 0, t++));
}

/** In-memory stores with every read, every remove and every import counted. */
function countedStores(mem = new InMemoryCaseStores()) {
  const reads: CaseStoreId[] = [];
  let imports = 0;
  let removes = 0;
  const stores: CaseStores = {
    reader: { read: (caseId, store, seed) => { reads.push(store); return mem.reader.read(caseId, store, seed); } },
    writer: {
      ...mem.writer,
      remove: (caseId, store, seed) => { removes++; return mem.writer.remove(caseId, store, seed); },
      importBackupToPrimary: (caseId, seed, commandId) => { imports++; return mem.writer.importBackupToPrimary(caseId, seed, commandId); },
    },
  };
  return { mem, stores, reads, imports: () => imports, removes: () => removes };
}

/** Simulates an invocation that dies right after a journal write lands (the write is kept, the response is lost). */
class CrashOnceJournal extends InMemoryRestoreJournal {
  private crashed = false;
  constructor(private readonly crashAt: RestorePhase) { super(); }
  override async put(entry: RestoreJournalEntry): Promise<void> {
    await super.put(entry);
    if (!this.crashed && entry.phase === this.crashAt) {
      this.crashed = true;
      throw new Error('SIMULATED_CRASH');
    }
  }
}

async function ok(service: CaseService, id: string, commandId: string, command: Command): Promise<CaseFile> {
  const revision = (await service.get(id))!.revision;
  const r = await service.apply(id, commandId, revision, command);
  if (r.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r.file;
}

/** Opens a case, erases the primary and scans: primary clear, the three copies found (revision 2). */
async function scannedCase(service: CaseService): Promise<string> {
  const id = (await service.create()).id;
  await ok(service, id, 'erase', { type: 'erase-primary' });
  await ok(service, id, 'scan', { type: 'scan' });
  return id;
}

const store = (file: CaseFile, id: CaseStoreId) => file.stores.find((s) => s.id === id)!;

describe('every finding comes from a Verifier read (spec 03 task 1, VERIFY-1)', () => {
  it('changes a finding or checkedAt only for a store read during that command', async () => {
    const { stores, reads } = countedStores();
    const service = new CaseService(stores, { now: clock() });
    const id = (await service.create()).id;
    const steps: Array<[Command, CaseStoreId[]]> = [
      [{ type: 'erase-primary' }, []],
      [{ type: 'scan' }, ['primary', 'analytics', 'export', 'backup']],
      [{ type: 'inspect', store: 'export' }, ['export']],
      [{ type: 'erase-copy', store: 'export' }, []],
      [{ type: 'inspect', store: 'export' }, ['export']],
      [{ type: 'restore' }, ['primary']],
    ];
    for (const [i, [command, expectedReads]] of steps.entries()) {
      const before = (await service.get(id))!;
      reads.length = 0;
      const after = await ok(service, id, `c${i}`, command);
      expect(reads).toEqual(expectedReads);
      for (const s of after.stores) {
        const prev = store(before, s.id);
        if (s.finding !== prev.finding || s.checkedAt !== prev.checkedAt) expect(reads).toContain(s.id);
      }
    }
  });

  it('never sets clear from a successful delete response: the read still sees the record', async () => {
    const mem = new InMemoryCaseStores();
    const service = new CaseService({ reader: mem.reader, writer: { ...mem.writer, remove: async () => {} } }, { now: clock() });
    const id = await scannedCase(service);
    expect(store((await service.get(id))!, 'primary').finding).toBe('found');
  });

  it('never reports a return from a successful import response: the read finds nothing', async () => {
    const mem = new InMemoryCaseStores();
    const service = new CaseService({ reader: mem.reader, writer: { ...mem.writer, importBackupToPrimary: async () => true } }, { now: clock() });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'restore', { type: 'restore' });
    expect(file.events.some((e) => e.kind === 'restore')).toBe(true);
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(store(file, 'primary').finding).not.toBe('returned');
    expect(store(file, 'analytics').pendingCheck).toBe(false);
  });

  it('dates each read event and checkedAt with the time of that read', async () => {
    const service = new CaseService(new InMemoryCaseStores(), { now: clock() });
    const id = await scannedCase(service);
    const file = (await service.get(id))!;
    const inspections = file.events.filter((e) => e.kind === 'inspection');
    expect(inspections.map((e) => e.store)).toEqual(['primary', 'analytics', 'export', 'backup']);
    for (const e of inspections) expect(store(file, e.store!).checkedAt).toBe(e.at);
  });
});

describe('server-held seed record (spec 06 task 4)', () => {
  it('passes the seed record returned by the seed to every read, delete and import, and keeps it out of the CaseFile', async () => {
    const mem = new InMemoryCaseStores();
    const seed: SeedRecord = { exportVersionId: 'v-export-1', snapshotVersionId: 'v-snapshot-1', recordTag: 'tag-1' };
    const seen: unknown[] = [];
    const service = new CaseService({
      reader: { read: (caseId, s, ref) => { seen.push(['read', s, ref]); return mem.reader.read(caseId, s, ref); } },
      writer: {
        seed: async (caseId) => { await mem.writer.seed(caseId); return seed; },
        remove: (caseId, s, ref) => { seen.push(['remove', s, ref]); return mem.writer.remove(caseId, s, ref); },
        importBackupToPrimary: (caseId, ref, commandId) => { seen.push(['import', commandId, ref]); return mem.writer.importBackupToPrimary(caseId, ref, commandId); },
      },
    }, { now: clock() });
    const created = await service.create();
    expect(JSON.stringify(created)).not.toMatch(/v-export-1|v-snapshot-1|tag-1/);
    const id = created.id;
    await ok(service, id, 'erase', { type: 'erase-primary' });
    await ok(service, id, 'scan', { type: 'scan' });
    await ok(service, id, 'erase-export', { type: 'erase-copy', store: 'export' });
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expect(seen.length).toBeGreaterThan(0);
    for (const entry of seen) expect((entry as unknown[])[2]).toEqual(seed);
    expect(seen).toContainEqual(['import', 'restore-1', seed]);
    expect(JSON.stringify(file)).not.toMatch(/v-export-1|v-snapshot-1|tag-1/);
  });
});

describe('commands on one case run one at a time (CMD-5 with async stores)', () => {
  it('lets only one of two concurrent commands with the same expectedRevision through', async () => {
    const service = new CaseService(new InMemoryCaseStores(), { now: clock() });
    const id = (await service.create()).id;
    await ok(service, id, 'erase', { type: 'erase-primary' });
    const [a, b] = await Promise.all([
      service.apply(id, 'scan-a', 1, { type: 'scan' }),
      service.apply(id, 'inspect-b', 1, { type: 'inspect', store: 'export' }),
    ]);
    expect([a.kind, b.kind]).toEqual(['ok', 'stale']);
    expect((await service.get(id))!.revision).toBe(2);
  });

  it('keeps serving the case after a command throws', async () => {
    const mem = new InMemoryCaseStores();
    let fail = true;
    const service = new CaseService({
      reader: mem.reader,
      writer: { ...mem.writer, remove: async (...args) => { if (fail) { fail = false; throw new Error('WRITE_FAILED'); } return mem.writer.remove(...args); } },
    }, { now: clock() });
    const id = (await service.create()).id;
    await expect(service.apply(id, 'erase-1', 0, { type: 'erase-primary' })).rejects.toThrow('WRITE_FAILED');
    expect((await service.get(id))!.revision).toBe(0);
    expect((await service.apply(id, 'erase-2', 0, { type: 'erase-primary' })).kind).toBe('ok');
  });
});

describe('restore journal and resume after a retry (spec 02 task 7, CMD-10)', () => {
  it('journals read, written and verified for a restore that completes', async () => {
    const journal = new InMemoryRestoreJournal();
    const service = new CaseService(new InMemoryCaseStores(), { now: clock(), journal });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    const restore = file.events.find((e) => e.kind === 'restore')!;
    expect(await journal.get(id, 'restore-1')).toEqual({ caseId: id, commandId: 'restore-1', phase: 'verified', snapshotRef: 'SNP-0042', writtenAt: restore.at });
  });

  it('journals failed when the verifying read fails, and a retry returns the stored result without importing', async () => {
    const { mem, stores, imports, reads } = countedStores();
    const journal = new InMemoryRestoreJournal();
    const service = new CaseService(stores, { now: clock(), journal });
    const id = await scannedCase(service);
    mem.failReadsAfterNextImport();
    const first = await ok(service, id, 'restore-1', { type: 'restore' });
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('failed');
    reads.length = 0;
    const again = await service.apply(id, 'restore-1', 2, { type: 'restore' });
    expect(again).toEqual({ kind: 'ok', file: first });
    expect(imports()).toBe(1);
    expect(reads).toEqual([]);
  });

  it('resumes at the verifying read when a retry arrives after the write, without importing again', async () => {
    const { stores, imports, reads } = countedStores();
    const journal = new CrashOnceJournal('written');
    const service = new CaseService(stores, { now: clock(), journal });
    const id = await scannedCase(service);

    await expect(service.apply(id, 'restore-1', 2, { type: 'restore' })).rejects.toThrow('SIMULATED_CRASH');
    const unsaved = (await service.get(id))!;
    expect(unsaved.revision).toBe(2);
    expect(unsaved.events.some((e) => e.kind === 'restore')).toBe(false);
    expect(imports()).toBe(1);
    const written = await journal.get(id, 'restore-1');
    expect(written?.phase).toBe('written');

    reads.length = 0;
    const retry = await service.apply(id, 'restore-1', 2, { type: 'restore' });
    if (retry.kind !== 'ok') throw new Error(retry.kind);
    expect(imports()).toBe(1);
    expect(reads).toEqual(['primary']);
    const kinds = retry.file.events.map((e) => e.kind);
    expect(kinds.filter((k) => k === 'restore')).toHaveLength(1);
    expect(kinds.slice(-2)).toEqual(['restore', 'return']);
    const [restore, ret] = retry.file.events.slice(-2);
    expect(restore!.at).toBe(written?.phase === 'written' ? written.writtenAt : undefined);
    expect(ret!.seq).toBeGreaterThan(restore!.seq);
    expect(store(retry.file, 'primary')).toMatchObject({ finding: 'returned', sourceId: 'backup', pendingCheck: false });
    expect(retry.file.revision).toBe(3);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('verified');

    // A third delivery is a plain duplicate: same snapshot, no import, no read.
    reads.length = 0;
    expect(await service.apply(id, 'restore-1', 2, { type: 'restore' })).toEqual({ kind: 'ok', file: retry.file });
    expect(imports()).toBe(1);
    expect(reads).toEqual([]);
  });

  it('re-reads the primary, without importing, when the invocation died after verification but before the case was saved', async () => {
    const { stores, imports, reads } = countedStores();
    const service = new CaseService(stores, { now: clock(), journal: new CrashOnceJournal('verified') });
    const id = await scannedCase(service);
    await expect(service.apply(id, 'restore-1', 2, { type: 'restore' })).rejects.toThrow('SIMULATED_CRASH');
    expect((await service.get(id))!.revision).toBe(2);
    reads.length = 0;
    const retry = await service.apply(id, 'restore-1', 2, { type: 'restore' });
    if (retry.kind !== 'ok') throw new Error(retry.kind);
    expect(imports()).toBe(1);
    expect(reads).toEqual(['primary']);
    expect(retry.file.events.slice(-2).map((e) => e.kind)).toEqual(['restore', 'return']);
  });

  it('starts over when the invocation died before the write (phase read), importing exactly once', async () => {
    const { stores, imports } = countedStores();
    const journal = new CrashOnceJournal('read');
    const service = new CaseService(stores, { now: clock(), journal });
    const id = await scannedCase(service);
    await expect(service.apply(id, 'restore-1', 2, { type: 'restore' })).rejects.toThrow('SIMULATED_CRASH');
    expect(imports()).toBe(0);
    const retry = await service.apply(id, 'restore-1', 2, { type: 'restore' });
    if (retry.kind !== 'ok') throw new Error(retry.kind);
    expect(imports()).toBe(1);
    expect(retry.file.events.slice(-2).map((e) => e.kind)).toEqual(['restore', 'return']);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('verified');
  });

  it('does not resume a journal entry for a different case', async () => {
    const { stores, imports } = countedStores();
    const journal = new CrashOnceJournal('written');
    const service = new CaseService(stores, { now: clock(), journal });
    const a = await scannedCase(service);
    const b = await scannedCase(service);
    await expect(service.apply(a, 'restore-1', 2, { type: 'restore' })).rejects.toThrow('SIMULATED_CRASH');
    const r = await service.apply(b, 'restore-1', 2, { type: 'restore' });
    if (r.kind !== 'ok') throw new Error(r.kind);
    expect(imports()).toBe(2);
    expect((await journal.get(b, 'restore-1'))?.phase).toBe('verified');
    expect((await journal.get(a, 'restore-1'))?.phase).toBe('written');
  });
});

/**
 * Separate services over the same stores, case state and journal, like two Lambda invocations. They share
 * no in-process queue, so only the case-state store's conditional save keeps them apart.
 */
function invocations(stores: CaseStores, state: CaseStateStore = new InMemoryCaseState(), journal: InMemoryRestoreJournal = new InMemoryRestoreJournal()) {
  const now = clock();
  return () => new CaseService(stores, { now, state, journal });
}

/** Case state whose next save lands and then throws, like an invocation that dies before it can answer. */
function crashAfterNextSave(inner = new InMemoryCaseState()): CaseStateStore {
  let crash = true;
  return {
    create: (s) => inner.create(s),
    get: (id) => inner.get(id),
    getCommand: (id, cmd) => inner.getCommand(id, cmd),
    putCommand: (id, cmd, entry) => inner.putCommand(id, cmd, entry),
    save: async (s: CaseState, expected: number) => {
      const out = await inner.save(s, expected);
      if (crash) {
        crash = false;
        throw new Error('SIMULATED_CRASH');
      }
      return out;
    },
  };
}

describe('case state across invocations (spec 06 task 5: AWS-8, CMD-5)', () => {
  it('lets exactly one of two invocations at the same revision save; the other gets stale and the case is the winner', async () => {
    const make = invocations(new InMemoryCaseStores());
    const [first, second] = [make(), make()];
    const id = (await first.create()).id;
    await ok(first, id, 'erase', { type: 'erase-primary' });
    const [a, b] = await Promise.all([
      first.apply(id, 'scan-a', 1, { type: 'scan' }),
      second.apply(id, 'inspect-b', 1, { type: 'inspect', store: 'export' }),
    ]);
    expect([a.kind, b.kind].sort()).toEqual(['ok', 'stale']);
    const winner = a.kind === 'ok' ? a.file : b.kind === 'ok' ? b.file : undefined;
    const stored = await make().get(id);
    expect(stored).toEqual(winner);
    expect(stored!.revision).toBe(2);
  });

  it('answers two concurrent deliveries of one command with the one saved result', async () => {
    const { stores, removes } = countedStores();
    const make = invocations(stores);
    const [first, second] = [make(), make()];
    const id = (await first.create()).id;
    const [a, b] = await Promise.all([
      first.apply(id, 'erase-1', 0, { type: 'erase-primary' }),
      second.apply(id, 'erase-1', 0, { type: 'erase-primary' }),
    ]);
    expect(a.kind).toBe('ok');
    expect(b).toEqual(a);
    const stored = (await make().get(id))!;
    expect(stored.revision).toBe(1);
    expect(stored.events.filter((e) => e.kind === 'erasure')).toHaveLength(1);
    // Both deliveries ran the (idempotent) delete before one of them saved. Only the saved one is recorded.
    expect(removes()).toBe(2);
  });

  it('replays an older commandId from the command log, also in a new invocation, without a store read or write', async () => {
    const { stores, removes, reads } = countedStores();
    const make = invocations(stores);
    const service = make();
    const id = (await service.create()).id;
    const erased = await ok(service, id, 'erase', { type: 'erase-primary' });
    const scanned = await ok(service, id, 'scan', { type: 'scan' });
    await ok(service, id, 'inspect', { type: 'inspect', store: 'backup' });
    reads.length = 0;
    const fresh = make();
    expect(await fresh.apply(id, 'erase', 0, { type: 'erase-primary' })).toEqual({ kind: 'ok', file: erased });
    expect(await fresh.apply(id, 'scan', 1, { type: 'scan' })).toEqual({ kind: 'ok', file: scanned });
    expect(await fresh.apply(id, 'scan', 1, { type: 'inspect', store: 'export' })).toEqual({ kind: 'reused' });
    expect(removes()).toBe(1);
    expect(reads).toEqual([]);
    expect((await fresh.get(id))!.revision).toBe(3);
  });

  it('leaves the earlier revision when an invocation dies after a store write but before the case save (AWS-8)', async () => {
    const mem = new InMemoryCaseStores();
    let crash = true;
    const stores: CaseStores = {
      reader: mem.reader,
      writer: {
        ...mem.writer,
        remove: async (caseId, store, seed) => {
          await mem.writer.remove(caseId, store, seed);
          if (crash) {
            crash = false;
            throw new Error('SIMULATED_CRASH');
          }
        },
      },
    };
    const make = invocations(stores);
    const opened = await make().create();
    await expect(make().apply(opened.id, 'erase-1', 0, { type: 'erase-primary' })).rejects.toThrow('SIMULATED_CRASH');
    // The delete landed even though the case was never saved.
    expect(await mem.reader.read(opened.id, 'primary', IN_MEMORY_SEED)).toEqual({ state: 'ABSENT' });

    const reloaded = await make().get(opened.id);
    expect(reloaded).toEqual(opened);
    expect(parseCaseFile(reloaded).ok).toBe(true);

    // The next command starts from the reloaded revision, and the finding still comes from a read.
    await ok(make(), opened.id, 'erase-2', { type: 'erase-primary' });
    const scanned = await ok(make(), opened.id, 'scan', { type: 'scan' });
    expect(scanned.revision).toBe(2);
    expect(store(scanned, 'primary')).toMatchObject({ finding: 'clear', pendingCheck: false });
  });

  it('leaves the later revision when an invocation dies right after the case save, and a retry returns it without running again (AWS-8)', async () => {
    const { stores, removes } = countedStores();
    const make = invocations(stores, crashAfterNextSave());
    const id = (await make().create()).id;
    await expect(make().apply(id, 'erase-1', 0, { type: 'erase-primary' })).rejects.toThrow('SIMULATED_CRASH');
    const reloaded = (await make().get(id))!;
    expect(reloaded.revision).toBe(1);
    expect(parseCaseFile(reloaded).ok).toBe(true);
    expect(await make().apply(id, 'erase-1', 0, { type: 'erase-primary' })).toEqual({ kind: 'ok', file: reloaded });
    expect(removes()).toBe(1);
  });

  it('resumes a restore at the verifying read in a new invocation after a crash between the import write and the case save', async () => {
    const { stores, imports, reads } = countedStores();
    const make = invocations(stores, new InMemoryCaseState(), new CrashOnceJournal('written'));
    const id = await scannedCase(make());
    await expect(make().apply(id, 'restore-1', 2, { type: 'restore' })).rejects.toThrow('SIMULATED_CRASH');

    const reloaded = (await make().get(id))!;
    expect(reloaded.revision).toBe(2);
    expect(parseCaseFile(reloaded).ok).toBe(true);
    expect(reloaded.events.some((e) => e.kind === 'restore')).toBe(false);

    reads.length = 0;
    const retry = await make().apply(id, 'restore-1', 2, { type: 'restore' });
    if (retry.kind !== 'ok') throw new Error(retry.kind);
    expect(imports()).toBe(1);
    expect(reads).toEqual(['primary']);
    expect(retry.file.revision).toBe(3);
    expect(retry.file.events.slice(-2).map((e) => e.kind)).toEqual(['restore', 'return']);
  });

  it('reads an expired case as not found and refuses commands on it', async () => {
    let t = Date.UTC(2026, 9, 31, 12);
    const service = new CaseService(new InMemoryCaseStores(), { now: clock(), state: new InMemoryCaseState({ now: () => new Date(t) }) });
    const id = (await service.create()).id;
    t += 3599 * 1000;
    expect((await service.get(id))?.revision).toBe(0);
    t += 1000;
    expect(await service.get(id)).toBeUndefined();
    expect(await service.apply(id, 'erase-1', 0, { type: 'erase-primary' })).toEqual({ kind: 'not-found' });
    expect(await service.get('AAAAAAAAAAAAAAAAAAAAAA')).toBeUndefined();
  });

  it('keeps a full demo run far below the 400 KB DynamoDB item limit, with every event under 400 bytes', async () => {
    const state = new InMemoryCaseState();
    const service = new CaseService(new InMemoryCaseStores(), { now: clock(), state });
    const id = (await service.create()).id;
    const run: Command[] = [
      { type: 'erase-primary' },
      { type: 'scan' },
      { type: 'erase-copy', store: 'analytics' },
      { type: 'inspect', store: 'analytics' },
      { type: 'erase-copy', store: 'export' },
      { type: 'inspect', store: 'export' },
      { type: 'restore' },
      { type: 'inspect', store: 'analytics' },
      { type: 'scan' },
    ];
    for (const [i, command] of run.entries()) await ok(service, id, `babfb798-0015-4bcb-9ea7-18728e6b94${String(i).padStart(2, '0')}`, command);
    const saved = (await state.get(id))!;
    expect(saved.file.revision).toBe(run.length);
    expect(saved.file.events.some((e) => e.kind === 'return')).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(saved), 'utf8')).toBeLessThan(16 * 1024);
    for (const e of saved.file.events) expect(Buffer.byteLength(JSON.stringify(e), 'utf8')).toBeLessThan(400);
  });
});

/** The in-memory cap with every call recorded. */
function recordedCap(maxActive: number) {
  const inner = new InMemoryActiveCases({ maxActive });
  const calls: string[] = [];
  const cap: ActiveCaseCap = {
    claim: async (id) => { const r = await inner.claim(id); calls.push(`claim:${r}`); return r; },
    refresh: async (id) => { calls.push('refresh'); return inner.refresh(id); },
    release: async (id) => { calls.push('release'); return inner.release(id); },
  };
  return { cap, calls };
}

describe('global active-case cap (spec 06 task 7, AWS-7)', () => {
  it('claims a slot before the seed and refuses a case over the cap without any store write', async () => {
    let seeds = 0;
    const mem = new InMemoryCaseStores();
    const { cap, calls } = recordedCap(1);
    const service = new CaseService({ reader: mem.reader, writer: { ...mem.writer, seed: (id) => { seeds++; return mem.writer.seed(id); } } }, { now: clock(), activeCases: cap });
    await service.create();
    await expect(service.create()).rejects.toBeInstanceOf(CaseLimitReached);
    await expect(service.create()).rejects.toMatchObject({ name: 'CASE_LIMIT_REACHED', message: 'CASE_LIMIT_REACHED' });
    expect(seeds).toBe(1);
    expect(calls).toEqual(['claim:claimed', 'claim:full', 'claim:full']);
  });

  it('frees the slot of a case whose seed failed, so a failed create does not hold capacity', async () => {
    const mem = new InMemoryCaseStores();
    let fail = true;
    const { cap, calls } = recordedCap(1);
    const service = new CaseService({
      reader: mem.reader,
      writer: { ...mem.writer, seed: async (id) => { if (fail) { fail = false; throw new Error('WRITE_FAILED'); } return mem.writer.seed(id); } },
    }, { now: clock(), activeCases: cap });
    await expect(service.create()).rejects.toThrow('WRITE_FAILED');
    expect((await service.create()).revision).toBe(0);
    expect(calls).toEqual(['claim:claimed', 'release', 'claim:claimed']);
  });

  it('refreshes the lease only for a command that is about to be saved', async () => {
    const { cap, calls } = recordedCap(5);
    const service = new CaseService(new InMemoryCaseStores(), { now: clock(), activeCases: cap });
    const id = (await service.create()).id;
    calls.length = 0;
    expect((await service.apply(id, 'scan-early', 0, { type: 'scan' })).kind).toBe('rejected');
    expect((await service.apply(id, 'stale', 7, { type: 'erase-primary' })).kind).toBe('stale');
    expect(calls).toEqual([]);
    const erased = await service.apply(id, 'erase', 0, { type: 'erase-primary' });
    expect(erased.kind).toBe('ok');
    expect(calls).toEqual(['refresh']);
    expect(await service.apply(id, 'erase', 0, { type: 'erase-primary' })).toEqual(erased);
    expect(calls).toEqual(['refresh']);
  });
});
