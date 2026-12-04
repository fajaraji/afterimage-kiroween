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

/** In-memory stores with every read, every remove and every import counted. A restore read counts as `'primary'`. */
function countedStores(mem = new InMemoryCaseStores()) {
  const reads: CaseStoreId[] = [];
  let imports = 0;
  let removes = 0;
  const stores: CaseStores = {
    reader: {
      read: (caseId, store, seed) => { reads.push(store); return mem.reader.read(caseId, store, seed); },
      readImport: (caseId, seed, commandId) => { reads.push('primary'); return mem.reader.readImport(caseId, seed, commandId); },
    },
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
      // CMD-6: precondition re-read of primary and backup, then the verifying read of primary.
      [{ type: 'restore' }, ['primary', 'backup', 'primary']],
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
    expect(store(file, 'primary')).toMatchObject({ finding: 'unreachable', checkedAt: null });
    expect(store(file, 'analytics').pendingCheck).toBe(true);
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
      reader: {
        read: (caseId, s, ref) => { seen.push(['read', s, ref]); return mem.reader.read(caseId, s, ref); },
        readImport: (caseId, ref, commandId) => { seen.push(['read', 'primary', ref]); return mem.reader.readImport(caseId, ref, commandId); },
      },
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

/** Journal whose `put` for one phase throws without storing the entry: the invocation dies before that checkpoint lands. */
class CrashBeforeJournal extends InMemoryRestoreJournal {
  private crashed = false;
  constructor(private readonly crashAt: RestorePhase) { super(); }
  override async put(entry: RestoreJournalEntry): Promise<void> {
    if (!this.crashed && entry.phase === this.crashAt) {
      this.crashed = true;
      throw new Error('SIMULATED_CRASH');
    }
    await super.put(entry);
  }
}

describe('interrupted written checkpoint (restore-verification-integrity-fix task 4, #35)', () => {
  /*
   * Bug condition exploration (RestoreRetry, journalPhase = 'read', primary holds this command's item).
   * EXPECTED TO FAIL on unfixed code. Counterexample (recorded on the unfixed code, see the run in the task notes):
   * the first delivery of `restore-1` imports (one successful conditional primary write) and dies before the
   * `written` journal put lands; the retry with the same commandId and expectedRevision finds the journal at
   * `read`, imports again, the conditional write fails and the service answers RESTORE_NOT_ALLOWED. The case
   * stays at revision 2 with primary `clear`, and the journal stays at `read`.
   */
  it('lets a retry at phase read decide from a direct read: one write overall, restore then return, journal verified', async () => {
    const mem = new InMemoryCaseStores();
    let writerCalls = 0;
    let writeSuccesses = 0;
    let detectionAndVerifyingReads = 0;
    const stores: CaseStores = {
      reader: {
        ...mem.reader,
        ...({
          readImport: (...args: unknown[]) => {
            detectionAndVerifyingReads++;
            return (mem.reader as unknown as { readImport: (...a: unknown[]) => Promise<unknown> }).readImport(...args);
          },
        } as object),
      } as CaseStores['reader'],
      writer: {
        ...mem.writer,
        importBackupToPrimary: async (caseId, seed, commandId) => {
          writerCalls++;
          const wrote = await mem.writer.importBackupToPrimary(caseId, seed, commandId);
          if (wrote) writeSuccesses++;
          return wrote;
        },
      },
    };
    const journal = new CrashBeforeJournal('written');
    const service = new CaseService(stores, { now: clock(), journal });
    const id = await scannedCase(service);
    const expectedRevision = (await service.get(id))!.revision;

    await expect(service.apply(id, 'restore-1', expectedRevision, { type: 'restore' })).rejects.toThrow('SIMULATED_CRASH');
    expect(writeSuccesses).toBe(1);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('read');

    detectionAndVerifyingReads = 0;
    const retry = await service.apply(id, 'restore-1', expectedRevision, { type: 'restore' });
    expect(retry.kind).toBe('ok');
    if (retry.kind !== 'ok') return;
    expect(retry.file.events.slice(-2).map((e) => e.kind)).toEqual(['restore', 'return']);
    expect(store(retry.file, 'primary')).toMatchObject({ finding: 'returned', sourceId: 'backup' });
    expect(retry.file.revision).toBe(expectedRevision + 1);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('verified');
    expect(writeSuccesses).toBe(1);
    expect(writerCalls).toBeLessThanOrEqual(1);
    expect(detectionAndVerifyingReads).toBe(2);
  });
});

describe('retry at phase read decides from a direct read (restore-verification-integrity-fix task 10, #35)', () => {
  type ReadImport = (caseId: string, seed: SeedRecord, commandId: string) => Promise<{ state: string; errorCode?: string }>;
  /** Stores whose `readImport` answers with `override(n)` for the n-th call (1 based) when it returns a value, else the real read. */
  function stores(mem: InMemoryCaseStores, override: (n: number) => { state: string; errorCode?: string } | undefined = () => undefined) {
    let n = 0;
    let successes = 0;
    let writes = 0;
    const real = mem.reader.readImport as unknown as ReadImport;
    const s: CaseStores = {
      reader: { ...mem.reader, readImport: (async (c: string, seed: SeedRecord, cmd: string) => override(++n) ?? real(c, seed, cmd)) as never },
      writer: {
        ...mem.writer,
        importBackupToPrimary: async (c, seed, cmd) => {
          writes++;
          const wrote = await mem.writer.importBackupToPrimary(c, seed, cmd);
          if (wrote) successes++;
          return wrote;
        },
      },
    };
    return { s, writes: () => writes, successes: () => successes, reads: () => n };
  }
  /** The first delivery imports, then dies before the `written` journal put lands. */
  async function crashedAfterImport(override?: (n: number) => { state: string; errorCode?: string } | undefined) {
    const mem = new InMemoryCaseStores();
    const t = stores(mem, override);
    const journal = new CrashBeforeJournal('written');
    const service = new CaseService(t.s, { now: clock(), journal });
    const id = await scannedCase(service);
    const rev = (await service.get(id))!.revision;
    await expect(service.apply(id, 'restore-1', rev, { type: 'restore' })).rejects.toThrow('SIMULATED_CRASH');
    expect(t.successes()).toBe(1);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('read');
    return { mem, t, journal, service, id, rev };
  }

  it('own item then matched verifying read: one successful write, restore then return, journal verified (2.9, 2.10)', async () => {
    const { t, journal, service, id, rev } = await crashedAfterImport();
    const r = await service.apply(id, 'restore-1', rev, { type: 'restore' });
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.file.events.slice(-2).map((e) => e.kind)).toEqual(['restore', 'return']);
    expect(store(r.file, 'primary')).toMatchObject({ finding: 'returned', sourceId: 'backup' });
    expect(r.file.revision).toBe(rev + 1);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('verified');
    expect(t.successes()).toBe(1);
    expect(parseCaseFile(r.file).ok).toBe(true);
  });

  it('own item then failed verifying read: one restore, no return, primary unreachable, journal failed (2.12)', async () => {
    // The first delivery died before any read, so read 1 of the retry is the detection read and read 2 the verifying read.
    const { journal, service, id, rev, t } = await crashedAfterImport((n) => (n === 2 ? { state: 'UNKNOWN', errorCode: 'AccessDenied' } : undefined));
    const before = (await service.get(id))!;
    const r = await service.apply(id, 'restore-1', rev, { type: 'restore' });
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.file.events.filter((e) => e.kind === 'restore')).toHaveLength(1);
    expect(r.file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(store(r.file, 'primary')).toMatchObject({ finding: 'unreachable', checkedAt: null });
    expect(r.file.revision).toBe(rev + 1);
    expect(before.revision).toBe(rev);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('failed');
    expect(t.successes()).toBe(1);
    expect(store(r.file, 'analytics').pendingCheck).toBe(true);
  });

  it('no item at phase read imports exactly once (3.5)', async () => {
    const mem = new InMemoryCaseStores();
    const t = stores(mem);
    let crashed = false;
    const s: CaseStores = {
      reader: t.s.reader,
      writer: { ...t.s.writer, importBackupToPrimary: async (c, seed, cmd) => { if (!crashed) { crashed = true; throw new Error('SIMULATED_CRASH'); } return t.s.writer.importBackupToPrimary(c, seed, cmd); } },
    };
    const journal = new InMemoryRestoreJournal();
    const service = new CaseService(s, { now: clock(), journal });
    const id = await scannedCase(service);
    const rev = (await service.get(id))!.revision;
    await expect(service.apply(id, 'restore-1', rev, { type: 'restore' })).rejects.toThrow('SIMULATED_CRASH');
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('read');
    const r = await service.apply(id, 'restore-1', rev, { type: 'restore' });
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.file.events.slice(-2).map((e) => e.kind)).toEqual(['restore', 'return']);
    expect(t.successes()).toBe(1);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('verified');
  });

  it.each([
    ['no import reference', undefined],
    ['another command', { commandId: 'restore-other', versionId: 'in-memory-snapshot' }],
    ['another version', { commandId: 'restore-1', versionId: 'v-other' }],
  ])('a foreign item (%s) gives RESTORE_CONFLICT and changes nothing (2.11)', async (_n, ref) => {
    const { mem, t, journal, service, id, rev } = await crashedAfterImport();
    mem.putOutOfBand(id, 'primary', ref);
    const before = await service.get(id);
    const writesBefore = t.writes();
    expect(await service.apply(id, 'restore-1', rev, { type: 'restore' })).toEqual({ kind: 'rejected', code: 'RESTORE_CONFLICT' });
    expect(await service.get(id)).toEqual(before);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('read');
    expect(await mem.reader.readImport(id, IN_MEMORY_SEED, 'restore-1')).toMatchObject({ state: 'FOREIGN' });
    expect(t.writes()).toBe(writesBefore);
  });

  it('a failed detection read gives RESTORE_STATE_UNKNOWN with no write, and a later retry reads again (2.17)', async () => {
    // The first delivery died before any read, so the retry's detection read is read 1: fail it.
    let failFirst = true;
    const { t, journal, service, id, rev } = await crashedAfterImport((n) => {
      if (n >= 1 && failFirst) { failFirst = false; return { state: 'UNKNOWN', errorCode: 'AccessDenied' }; }
      return undefined;
    });
    const before = await service.get(id);
    const readsBefore = t.reads();
    const writesBefore = t.writes();
    expect(await service.apply(id, 'restore-1', rev, { type: 'restore' })).toEqual({ kind: 'rejected', code: 'RESTORE_STATE_UNKNOWN' });
    expect(await service.get(id)).toEqual(before);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('read');
    expect(t.writes()).toBe(writesBefore);
    expect(t.reads()).toBe(readsBefore + 1);
    const again = await service.apply(id, 'restore-1', rev, { type: 'restore' });
    expect(again.kind).toBe('ok');
    expect(t.reads()).toBeGreaterThan(readsBefore + 1);
    expect(t.successes()).toBe(1);
  });
});describe('analytics after a recorded import (restore-verification-integrity-fix task 11, #36, 2.15)', () => {
  /** Restore with a primary that becomes unreadable right after the import, so the verifying read fails and no return is appended. */
  async function restoredWithFailedRead(analyticsCopyBeforeRestore: boolean) {
    const mem = new InMemoryCaseStores();
    const service = new CaseService(mem, { now: clock() });
    const id = await scannedCase(service);
    if (!analyticsCopyBeforeRestore) {
      await ok(service, id, 'erase-analytics', { type: 'erase-copy', store: 'analytics' });
      await ok(service, id, 'inspect-analytics-0', { type: 'inspect', store: 'analytics' });
    }
    const before = store((await service.get(id))!, 'analytics');
    mem.failReadsAfterNextImport();
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(store(file, 'analytics')).toEqual({ ...before, pendingCheck: true });
    return { mem, service, id };
  }
  it('a replica that copied the restored item before the read gives found and clears pendingCheck', async () => {
    const { mem, service, id } = await restoredWithFailedRead(false);
    mem.putOutOfBand(id, 'analytics');
    const file = await ok(service, id, 'inspect-analytics', { type: 'inspect', store: 'analytics' });
    expect(store(file, 'analytics')).toMatchObject({ finding: 'found', pendingCheck: false });
    expect(store(file, 'analytics').checkedAt).not.toBeNull();
  });
  it('a read before the replica applied the change gives clear at that read time', async () => {
    const { service, id } = await restoredWithFailedRead(false);
    const file = await ok(service, id, 'inspect-analytics', { type: 'inspect', store: 'analytics' });
    expect(store(file, 'analytics')).toMatchObject({ finding: 'clear', pendingCheck: false });
    const read = file.events.filter((e) => e.kind === 'inspection' && e.store === 'analytics').at(-1)!;
    expect(store(file, 'analytics').checkedAt).toBe(read.at);
  });
  it('an UNKNOWN analytics read gives unreachable and leaves the location unverified', async () => {
    const { mem, service, id } = await restoredWithFailedRead(true);
    mem.setUnreachable('analytics', true);
    const file = await ok(service, id, 'inspect-analytics', { type: 'inspect', store: 'analytics' });
    expect(store(file, 'analytics')).toMatchObject({ finding: 'unreachable', checkedAt: null });
  });
});
describe('restore outcomes: journal path x confirming read (restore-verification-integrity-fix task 11, Properties 1, 4, 5, 6)', () => {
  type Out = { state: string; errorCode?: string } | undefined;
  const reads: Array<[string, Out, boolean]> = [
    ['PRESENT', undefined, true],
    ['ABSENT', { state: 'ABSENT' }, false],
    ['FOREIGN-missing', { state: 'FOREIGN', errorCode: 'IMPORT_REF_MISSING' }, false],
    ['FOREIGN-version', { state: 'FOREIGN', errorCode: 'IMPORT_REF_MISMATCH' }, false],
    ['FOREIGN-command', { state: 'FOREIGN', errorCode: 'IMPORT_REF_MISMATCH' }, false],
    ['UNKNOWN', { state: 'UNKNOWN', errorCode: 'AccessDenied' }, false],
  ];
  const paths = [
    ['first delivery', 0],
    ['retry at read with own item', 1],
    ['retry at read with no item', 1],
    ['resume at written', 0],
  ] as const;
  const cases = paths.flatMap(([p, skip]) => reads.map(([r, out, returns]) => [p, skip, r, out, returns] as const));
  it.each(cases)('%s x %s', async (path, skip, _read, out, returns) => {
    const mem = new InMemoryCaseStores();
    let armed = false;
    let k = 0;
    let successes = 0;
    let crashImport = path === 'retry at read with no item';
    const real = mem.reader.readImport as unknown as (c: string, s: SeedRecord, cmd: string) => Promise<unknown>;
    const s: CaseStores = {
      reader: { ...mem.reader, readImport: (async (c: string, seed: SeedRecord, cmd: string) => {
        if (armed && ++k > skip && out !== undefined) return out;
        return real(c, seed, cmd);
      }) as never },
      writer: {
        ...mem.writer,
        importBackupToPrimary: async (c, seed, cmd) => {
          if (crashImport) { crashImport = false; throw new Error('SIMULATED_CRASH'); }
          const wrote = await mem.writer.importBackupToPrimary(c, seed, cmd);
          if (wrote) successes++;
          return wrote;
        },
      },
    };
    const crashAt: RestorePhase | undefined = path === 'retry at read with own item' ? 'written' : path === 'resume at written' ? 'verified' : undefined;
    const journal = crashAt ? new CrashBeforeJournal(crashAt) : path === 'retry at read with no item' ? new InMemoryRestoreJournal() : new InMemoryRestoreJournal();
    const service = new CaseService(s, { now: clock(), journal });
    const id = await scannedCase(service);
    const before = store((await service.get(id))!, 'analytics');
    const rev = (await service.get(id))!.revision;
    if (path !== 'first delivery') {
      await expect(service.apply(id, 'restore-1', rev, { type: 'restore' })).rejects.toThrow('SIMULATED_CRASH');
    }
    armed = true;
    const r = await service.apply(id, 'restore-1', rev, { type: 'restore' });
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.file.events.some((e) => e.kind === 'return')).toBe(returns);
    expect(r.file.events.filter((e) => e.kind === 'restore')).toHaveLength(1);
    expect(store(r.file, 'analytics')).toEqual({ ...before, pendingCheck: true });
    expect(successes).toBeLessThanOrEqual(1);
    expect(parseCaseFile(r.file).ok).toBe(true);
    const json = JSON.stringify(r.file);
    for (const secret of [IN_MEMORY_SEED.snapshotVersionId, IN_MEMORY_SEED.exportVersionId, IN_MEMORY_SEED.recordTag, 'restore-other']) {
      expect(json).not.toContain(secret);
    }
  });
});