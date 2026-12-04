/**
 * Spec restore-verification-integrity-fix task 6: PRESERVATION tests (design Properties 2 and 6).
 * Written on the unfixed code from observed outputs; they must pass before and after the fix.
 * Only inputs outside the bug condition are used: matching restores, failed confirming reads,
 * refusals, replays and command sequences with no recorded import.
 * Already covered elsewhere (not repeated): CMD-10 resume from written, verified, failed, the crash at
 * `read` and the other-case journal entry (`case-service.test.ts`), the stale and reused paths over
 * several invocations (`case-service.test.ts`). This file adds the restore-specific replay checks.
 * Analytics `pendingCheck` after a failed confirming read is deliberately not asserted (2.13 replaces it).
 */
import { describe, expect, it } from 'vitest';
import { parseCaseFile, type CaseFile, type CaseStoreId } from '@afterimage/contracts';
import { CaseService, type Command } from './case-service.js';
import { IN_MEMORY_SEED, InMemoryCaseStores, type CaseStores } from './case-stores.js';
import { InMemoryRestoreJournal } from './restore-journal.js';

function clock() {
  let t = 0;
  return () => new Date(Date.UTC(2026, 9, 31, 12, 0, t++));
}

async function ok(service: CaseService, id: string, commandId: string, command: Command): Promise<CaseFile> {
  const revision = (await service.get(id))!.revision;
  const r = await service.apply(id, commandId, revision, command);
  if (r.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r.file;
}

async function scannedCase(service: CaseService): Promise<string> {
  const id = (await service.create()).id;
  await ok(service, id, 'erase', { type: 'erase-primary' });
  await ok(service, id, 'scan', { type: 'scan' });
  return id;
}

const store = (file: CaseFile, id: CaseStoreId) => file.stores.find((s) => s.id === id)!;

describe('matching restore is unchanged (3.1)', () => {
  it('appends one restore then one return with today\'s detail, primary returned, analytics kept and pending, journal verified', async () => {
    const journal = new InMemoryRestoreJournal();
    const service = new CaseService(new InMemoryCaseStores(), { now: clock(), journal });
    const id = await scannedCase(service);
    const before = (await service.get(id))!;
    const file = await ok(service, id, 'restore-1', { type: 'restore' });

    expect(file.events.filter((e) => e.kind === 'restore')).toHaveLength(1);
    expect(file.events.filter((e) => e.kind === 'return')).toHaveLength(1);
    const [restore, ret] = file.events.slice(-2);
    expect([restore!.kind, ret!.kind]).toEqual(['restore', 'return']);
    expect(ret!.detail).toBe(`Primary database read at ${ret!.at} confirmed the record returned from snapshot SNP-0042 in the backup vault.`);
    expect(store(file, 'primary')).toMatchObject({ finding: 'returned', sourceId: 'backup', pendingCheck: false, checkedAt: ret!.at });
    const a = store(file, 'analytics');
    expect(a.pendingCheck).toBe(true);
    expect(a.finding).toBe(store(before, 'analytics').finding);
    expect(a.checkedAt).toBe(store(before, 'analytics').checkedAt);
    expect(file.revision).toBe(before.revision + 1);
    expect(await journal.get(id, 'restore-1')).toMatchObject({ phase: 'verified', snapshotRef: 'SNP-0042', writtenAt: restore!.at });
  });

  it('journals read, written and verified in that order', async () => {
    const phases: string[] = [];
    class Spy extends InMemoryRestoreJournal {
      override async put(entry: Parameters<InMemoryRestoreJournal['put']>[0]) {
        phases.push(entry.phase);
        await super.put(entry);
      }
    }
    const service = new CaseService(new InMemoryCaseStores(), { now: clock(), journal: new Spy() });
    const id = await scannedCase(service);
    await ok(service, id, 'restore-1', { type: 'restore' });
    expect(phases).toEqual(['read', 'written', 'verified']);
  });
});

describe('failed or empty confirming read keeps the restore event and journals failed (3.3, 3.4)', () => {
  it('failed read: restore kept, no return, primary unreachable with checkedAt null, unchanged detail, journal failed', async () => {
    const mem = new InMemoryCaseStores();
    const journal = new InMemoryRestoreJournal();
    const service = new CaseService(mem, { now: clock(), journal });
    const id = await scannedCase(service);
    mem.failReadsAfterNextImport();
    const file = await ok(service, id, 'restore-1', { type: 'restore' });

    expect(file.events.filter((e) => e.kind === 'restore')).toHaveLength(1);
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(store(file, 'primary')).toMatchObject({ finding: 'unreachable', checkedAt: null });
    const last = file.events.at(-1)!;
    expect(last).toMatchObject({ kind: 'inspection', store: 'primary' });
    expect(last.detail).toBe(`Primary database read at ${last.at} failed after the import of snapshot SNP-0042. This location is unverified.`);
    expect(last.detail).not.toMatch(/STORE_UNREACHABLE|[A-Z]+_[A-Z_]+/);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('failed');
  });

  it('empty read: restore kept, no return, journal failed', async () => {
    const mem = new InMemoryCaseStores();
    const journal = new InMemoryRestoreJournal();
    const service = new CaseService({ reader: mem.reader, writer: { ...mem.writer, importBackupToPrimary: async () => true } }, { now: clock(), journal });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expect(file.events.filter((e) => e.kind === 'restore')).toHaveLength(1);
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('failed');
  });
});

describe('replay, reuse and stale revision on restore (3.6)', () => {
  it('replays a saved restore without store reads or writes, answers reused for another body and stale for an old revision', async () => {
    const mem = new InMemoryCaseStores();
    let reads = 0;
    let writes = 0;
    const stores: CaseStores = {
      reader: { read: (...a) => { reads++; return mem.reader.read(...a); }, readImport: (...a) => mem.reader.readImport(...a) },
      writer: {
        seed: (...a) => mem.writer.seed(...a),
        remove: (...a) => { writes++; return mem.writer.remove(...a); },
        importBackupToPrimary: (...a) => { writes++; return mem.writer.importBackupToPrimary(...a); },
      },
    };
    const service = new CaseService(stores, { now: clock() });
    const id = await scannedCase(service);
    const revision = (await service.get(id))!.revision;
    const first = await service.apply(id, 'restore-1', revision, { type: 'restore' });
    expect(first.kind).toBe('ok');
    reads = 0;
    writes = 0;
    expect(await service.apply(id, 'restore-1', revision, { type: 'restore' })).toEqual(first);
    expect(await service.apply(id, 'restore-1', revision, { type: 'scan' })).toEqual({ kind: 'reused' });
    expect(await service.apply(id, 'restore-2', revision, { type: 'scan' })).toEqual({ kind: 'stale' });
    expect({ reads, writes }).toEqual({ reads: 0, writes: 0 });
  });
});

describe('refused restores change nothing (3.7, 3.8)', () => {
  async function pendingAnalyticsCase() {
    const mem = new InMemoryCaseStores();
    const service = new CaseService(mem, { now: clock() });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'copy', { type: 'erase-copy', store: 'analytics' });
    expect(store(file, 'analytics').pendingCheck).toBe(true);
    return { mem, service, id };
  }
  async function expectRefused(service: CaseService, id: string) {
    const before = (await service.get(id))!;
    expect(await service.apply(id, 'restore-x', before.revision, { type: 'restore' })).toEqual({ kind: 'rejected', code: 'RESTORE_NOT_ALLOWED' });
    const after = (await service.get(id))!;
    expect(after).toEqual(before);
    expect(store(after, 'analytics')).toEqual(store(before, 'analytics'));
    expect(store(after, 'analytics').pendingCheck).toBe(true);
  }

  it('primary not clear (found by a re-read)', async () => {
    const { mem, service, id } = await pendingAnalyticsCase();
    mem.putOutOfBand(id, 'primary');
    await expectRefused(service, id);
  });

  it('backup not found (removed before the re-read)', async () => {
    const { mem, service, id } = await pendingAnalyticsCase();
    await mem.writer.remove(id, 'backup', IN_MEMORY_SEED);
    await expectRefused(service, id);
  });

  it('no read of the primary since the erasure', async () => {
    const mem = new InMemoryCaseStores();
    const service = new CaseService(mem, { now: clock() });
    const id = (await service.create()).id;
    await ok(service, id, 'erase', { type: 'erase-primary' });
    const before = (await service.get(id))!;
    expect(await service.apply(id, 'restore-x', before.revision, { type: 'restore' })).toEqual({ kind: 'rejected', code: 'RESTORE_NOT_ALLOWED' });
    expect((await service.get(id))!).toEqual(before);
  });
});

describe('erase-copy pending rules (3.13)', () => {
  it('erase-copy sets pendingCheck and a later definite read sets the finding and clears it', async () => {
    const service = new CaseService(new InMemoryCaseStores(), { now: clock() });
    const id = await scannedCase(service);
    const erased = await ok(service, id, 'copy', { type: 'erase-copy', store: 'analytics' });
    expect(store(erased, 'analytics').pendingCheck).toBe(true);
    const inspected = await ok(service, id, 'inspect', { type: 'inspect', store: 'analytics' });
    expect(store(inspected, 'analytics')).toMatchObject({ finding: 'clear', pendingCheck: false });
    expect(store(inspected, 'analytics').checkedAt).toBe(inspected.events.at(-1)!.at);
  });
});

describe('response hygiene over command sequences with no recorded import (3.15)', () => {
  const commands: Command[] = [
    { type: 'scan' },
    ...(['primary', 'analytics', 'export', 'backup'] as const).map((store): Command => ({ type: 'inspect', store })),
    { type: 'erase-primary' },
    ...(['analytics', 'export', 'backup'] as const).map((store): Command => ({ type: 'erase-copy', store })),
    { type: 'restore' },
  ];
  const sequences: Command[][] = [];
  for (const a of commands) {
    sequences.push([a]);
    for (const b of commands) {
      sequences.push([a, b]);
      for (const c of commands) sequences.push([a, b, c]);
    }
  }

  it('every returned CaseFile is valid and leaks nothing, over every sequence of one to three commands', async () => {
    const forbidden = [IN_MEMORY_SEED.snapshotVersionId, IN_MEMORY_SEED.exportVersionId, IN_MEMORY_SEED.recordTag];
    let checked = 0;
    for (const seq of sequences) {
      const service = new CaseService(new InMemoryCaseStores(), { now: clock() });
      const id = (await service.create()).id;
      const files: CaseFile[] = [];
      let recorded = false;
      for (const [i, command] of seq.entries()) {
        const revision = (await service.get(id))!.revision;
        const r = await service.apply(id, `cmd-${i}`, revision, command);
        if (r.kind === 'ok') {
          files.push(r.file);
          if (r.file.events.some((e) => e.kind === 'restore')) recorded = true;
        }
      }
      if (recorded) continue;
      for (const file of files) {
        checked++;
        const text = JSON.stringify(file);
        expect(parseCaseFile(file).ok, text).toBe(true);
        for (const ref of text.match(/SNP-\d+/g) ?? []) expect(ref).toBe('SNP-0042');
        for (const f of forbidden) expect(text).not.toContain(f);
        expect(text).not.toMatch(/arn:aws|\b\d{12}\b|STORE_UNREACHABLE|IMPORT_MISMATCH|CASE_NOT_SEEDED|restoredFrom|cmd-\d/);
      }
    }
    expect(sequences).toHaveLength(10 + 100 + 1000);
    expect(checked).toBeGreaterThan(400);
  });
});
