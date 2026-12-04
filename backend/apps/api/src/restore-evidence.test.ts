/**
 * Spec 05 task 1 (REPORT-1, REPORT-2): a restore leaves in `events` the primary read before the import
 * and a fresh primary read after it, each with a UTC time, `seq`, store and result, so the certificate
 * can compare them. Missing or failed evidence stays unverified.
 *
 * `certificateReads` picks the two reads the same way the frontend certificate does
 * (`lib/restore-evidence.ts`, `compareRestoreReads`): the last primary read before the newest
 * `restore` event, and the first primary read after it, preferring a `return`.
 */
import { describe, expect, it } from 'vitest';
import { parseCaseFile, type CaseEvent, type CaseFile } from '@afterimage/contracts';
import { CaseService, type Command } from './case-service.js';
import { InMemoryCaseStores, type SeedRecord, type StoreReader } from './case-stores.js';
import { InMemoryRestoreJournal } from './restore-journal.js';

function clock() {
  let t = 0;
  return () => new Date(Date.UTC(2026, 9, 31, 12, 0, t++));
}

const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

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

const isPrimaryRead = (e: CaseEvent) => e.store === 'primary' && (e.kind === 'inspection' || e.kind === 'return');

function certificateReads(file: CaseFile) {
  const imported = file.events.filter((e) => e.kind === 'restore').at(-1);
  if (!imported) return null;
  const reads = file.events.filter(isPrimaryRead);
  const before = reads.filter((e) => e.seq < imported.seq).at(-1);
  const following = reads.filter((e) => e.seq > imported.seq);
  const after = following.find((e) => e.kind === 'return') ?? following[0];
  return { imported, before, after };
}

const primary = (file: CaseFile) => file.stores.find((s) => s.id === 'primary')!;

function expectWellFormedEvents(file: CaseFile) {
  expect(parseCaseFile(file).ok).toBe(true);
  file.events.forEach((e, i) => {
    expect(e.at).toMatch(UTC_ISO);
    if (i > 0) expect(e.seq).toBe(file.events[i - 1]!.seq + 1);
  });
}

describe('restore events carry the before and after primary reads (spec 05 task 1, REPORT-1)', () => {
  it('records the read before the import and a fresh read after it, each with UTC time, seq, store and result', async () => {
    const service = new CaseService(new InMemoryCaseStores(), { now: clock() });
    const id = await scannedCase(service);
    const beforeRestore = (await service.get(id))!;
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expectWellFormedEvents(file);

    const reads = certificateReads(file)!;
    expect(reads).not.toBeNull();
    const { imported, before, after } = reads;

    // Before: the scan's direct read of the primary, which found it empty.
    expect(before).toMatchObject({ kind: 'inspection', store: 'primary' });
    expect(before!.seq).toBeLessThan(imported.seq);
    expect(before!.at).toBe(primary(beforeRestore).checkedAt);
    expect(before!.detail).toBe(`Primary database read at ${before!.at} found no matching customer record.`);

    // After: a new read of the primary, after the import, that found the restored record.
    expect(after).toMatchObject({ kind: 'return', store: 'primary', seq: imported.seq + 1 });
    expect(after!.at).toBe(primary(file).checkedAt);
    expect(Date.parse(after!.at)).toBeGreaterThanOrEqual(Date.parse(imported.at));
    expect(Date.parse(imported.at)).toBeGreaterThan(Date.parse(before!.at));
    expect(after!.detail).toBe(`Primary database read at ${after!.at} confirmed the record returned from snapshot SNP-0042 in the backup vault.`);
    expect(primary(file)).toMatchObject({ finding: 'returned', sourceId: 'backup', pendingCheck: false });
  });

  it('names the store and UTC read time in every read detail, so each event reads on its own', async () => {
    const service = new CaseService(new InMemoryCaseStores(), { now: clock() });
    const id = await scannedCase(service);
    const file = (await service.get(id))!;
    const reads = file.events.filter((e) => e.kind === 'inspection');
    expect(reads.map((e) => e.detail)).toEqual([
      `Primary database read at ${reads[0]!.at} found no matching customer record.`,
      `Analytics replica read at ${reads[1]!.at} returned a matching customer record.`,
      `File export read at ${reads[2]!.at} returned a matching customer record.`,
      `Backup vault read at ${reads[3]!.at} returned a matching customer record.`,
    ]);
  });
});

describe('missing or failed restore evidence stays unverified (spec 05 task 1, REPORT-2)', () => {
  it('records a failed read after the import as unverified, with no return and no pass value', async () => {
    const mem = new InMemoryCaseStores();
    const service = new CaseService(mem, { now: clock() });
    const id = await scannedCase(service);
    const analyticsBefore = (await service.get(id))!.stores.find((s) => s.id === 'analytics')!;
    mem.failReadsAfterNextImport();
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expectWellFormedEvents(file);

    const { imported, before, after } = certificateReads(file)!;
    expect(before).toMatchObject({ kind: 'inspection', store: 'primary' });
    expect(after).toMatchObject({ kind: 'inspection', store: 'primary', seq: imported.seq + 1 });
    expect(after!.detail).toBe(`Primary database read at ${after!.at} failed after the import of snapshot SNP-0042. This location is unverified.`);
    expect(after!.detail).not.toMatch(/confirmed|returned|clear|matching/i);
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(primary(file)).toMatchObject({ finding: 'unreachable', checkedAt: null });
    const analyticsAfter = file.stores.find((s) => s.id === 'analytics')!;
    expect(analyticsAfter.pendingCheck).toBe(true);
    expect(analyticsAfter.finding).toBe(analyticsBefore.finding);
    expect(analyticsAfter.checkedAt).toBe(analyticsBefore.checkedAt);
  });

  it('records an import whose read finds nothing as an unverified read that found no record, never as a return', async () => {
    const mem = new InMemoryCaseStores();
    const service = new CaseService({ reader: mem.reader, writer: { ...mem.writer, importBackupToPrimary: async () => true } }, { now: clock() });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expectWellFormedEvents(file);

    const { imported, after } = certificateReads(file)!;
    expect(after).toMatchObject({ kind: 'inspection', store: 'primary', seq: imported.seq + 1 });
    expect(after!.detail).toBe(`Primary database read at ${after!.at} found no customer record after the import of snapshot SNP-0042. This location is unverified.`);
    expect(after!.detail).not.toMatch(/confirmed|returned|clear|matching/i);
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(primary(file)).toMatchObject({ finding: 'unreachable', checkedAt: null });
    expect(file.stores.find((s) => s.id === 'analytics')!.pendingCheck).toBe(true);
  });

  it('refuses a restore and adds no restore evidence when there is no read of the primary since the erasure', async () => {
    const service = new CaseService(new InMemoryCaseStores(), { now: clock() });
    const id = (await service.create()).id;
    await ok(service, id, 'erase', { type: 'erase-primary' });
    await ok(service, id, 'inspect-backup', { type: 'inspect', store: 'backup' });
    const before = (await service.get(id))!;
    expect(await service.apply(id, 'restore-1', before.revision, { type: 'restore' })).toEqual({ kind: 'rejected', code: 'RESTORE_NOT_ALLOWED' });
    const after = (await service.get(id))!;
    expect(after).toEqual(before);
    expect(certificateReads(after)).toBeNull();
  });

  it('refuses a restore and adds no restore evidence when the primary read before it failed', async () => {
    const mem = new InMemoryCaseStores();
    const service = new CaseService(mem, { now: clock() });
    const id = (await service.create()).id;
    await ok(service, id, 'erase', { type: 'erase-primary' });
    mem.setUnreachable('primary', true);
    const scanned = await ok(service, id, 'scan', { type: 'scan' });
    const failed = scanned.events.find((e) => e.kind === 'inspection' && e.store === 'primary')!;
    expect(failed.detail).toBe(`Primary database read at ${failed.at} failed. This location is unverified.`);
    expect(primary(scanned)).toMatchObject({ finding: 'unreachable', checkedAt: null });
    expect(await service.apply(id, 'restore-1', scanned.revision, { type: 'restore' })).toEqual({ kind: 'rejected', code: 'RESTORE_NOT_ALLOWED' });
    expect(certificateReads((await service.get(id))!)).toBeNull();
  });
});

describe('the verifying read must match the import reference (spec 02 task 5, CMD-8)', () => {
  it('appends a return after restore when the read names the imported snapshot version and command', async () => {
    const mem = new InMemoryCaseStores();
    const seen: unknown[] = [];
    const reader: StoreReader = {
      read: (c, s, seed, e) => mem.reader.read(c, s, seed, e),
      readImport: (c, seed, cmd) => { seen.push({ snapshotVersionId: seed.snapshotVersionId, commandId: cmd }); return mem.reader.readImport(c, seed, cmd); },
    };
    const service = new CaseService({ reader, writer: mem.writer }, { now: clock() });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    const restore = file.events.find((e) => e.kind === 'restore')!;
    const ret = file.events.find((e) => e.kind === 'return')!;
    expect(ret.seq).toBeGreaterThan(restore.seq);
    expect(primary(file)).toMatchObject({ finding: 'returned', sourceId: 'backup', pendingCheck: false });
    expect(seen).toEqual([{ snapshotVersionId: 'in-memory-snapshot', commandId: 'restore-1' }]);
  });

  it.each([
    ['another snapshot version', (s: SeedRecord, cmd: string): [SeedRecord, string] => [{ ...s, snapshotVersionId: 'v-other' }, cmd]],
    ['another command', (s: SeedRecord): [SeedRecord, string] => [s, 'someone-elses-command']],
  ])('adds no return when the record names %s, keeps the restore event and journals failed', async (_name, change) => {
    const mem = new InMemoryCaseStores();
    const journal = new InMemoryRestoreJournal();
    const writer = { ...mem.writer, importBackupToPrimary: (c: string, s: SeedRecord, cmd: string) => mem.writer.importBackupToPrimary(c, ...change(s, cmd)) };
    const service = new CaseService({ reader: mem.reader, writer }, { now: clock(), journal });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expectWellFormedEvents(file);
    expect(file.events.some((e) => e.kind === 'restore')).toBe(true);
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(primary(file)).toMatchObject({ finding: 'unreachable', checkedAt: null });
    expect(file.stores.find((s) => s.id === 'analytics')!.pendingCheck).toBe(true);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('failed');
  });
});

describe('a verifying read that does not match the backup leaves primary unverified (spec 02 task 6, CMD-9)', () => {
  // The verifying read is `readImport`. The AWS reader answers it with FOREIGN and one of these codes when
  // the record names another subject, another tag or another import (`recognizeImportedItem`). Here the
  // service must treat each answer as no verification.
  it.each([
    ['another subject', 'RECORD_MISMATCH'],
    ['another record tag', 'RECORD_MISMATCH'],
    ['the wrong source', 'IMPORT_REF_MISMATCH'],
  ] as const)('keeps the restore event, appends no return and journals failed when the read names %s', async (_name, errorCode) => {
    const mem = new InMemoryCaseStores();
    const journal = new InMemoryRestoreJournal();
    const reader: StoreReader = {
      read: (c, s, seed, e) => mem.reader.read(c, s, seed, e),
      readImport: async () => ({ state: 'FOREIGN', errorCode }),
    };
    const service = new CaseService({ reader, writer: mem.writer }, { now: clock(), journal });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expectWellFormedEvents(file);

    const { imported, after } = certificateReads(file)!;
    expect(imported.kind).toBe('restore');
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(after).toMatchObject({ kind: 'inspection', store: 'primary', seq: imported.seq + 1 });
    expect(after!.detail).toBe(`Primary database read at ${after!.at} found a customer record that the import of snapshot SNP-0042 did not write. This location is unverified.`);
    expect(after!.detail).not.toMatch(/confirmed|returned|matching/i);
    expect(after!.detail).not.toContain(errorCode);
    expect(primary(file).finding).toBe('unreachable');
    expect(primary(file).finding).not.toBe('returned');
    expect(primary(file).checkedAt).toBeNull();
    expect(file.stores.find((s) => s.id === 'analytics')!.pendingCheck).toBe(true);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('failed');
  });
});

describe('restore re-reads primary and backup before it imports (spec 02 task 4, CMD-6)', () => {
  async function refusedWithNoChange(mem: InMemoryCaseStores, service: CaseService, id: string) {
    const before = (await service.get(id))!;
    expect(await service.apply(id, 'restore-x', before.revision, { type: 'restore' })).toEqual({ kind: 'rejected', code: 'RESTORE_NOT_ALLOWED' });
    expect((await service.get(id))!).toEqual(before);
    // No import happened: the primary is still what the re-read saw.
    return before;
  }

  it('refuses when the recorded primary is clear but a re-read finds the record, and does not import', async () => {
    const mem = new InMemoryCaseStores();
    const service = new CaseService(mem, { now: clock() });
    const id = await scannedCase(service);
    expect(primary((await service.get(id))!)).toMatchObject({ finding: 'clear' });
    mem.putOutOfBand(id, 'primary');
    await refusedWithNoChange(mem, service, id);
    expect(await mem.reader.read(id, 'primary', { exportVersionId: '', snapshotVersionId: '', recordTag: '' })).toEqual({ state: 'PRESENT' });
  });

  it('refuses when the recorded backup is found but a re-read finds it clear', async () => {
    const mem = new InMemoryCaseStores();
    const service = new CaseService(mem, { now: clock() });
    const id = await scannedCase(service);
    await mem.writer.remove(id, 'backup', { exportVersionId: '', snapshotVersionId: '', recordTag: '' });
    const before = await refusedWithNoChange(mem, service, id);
    expect(before.stores.find((s) => s.id === 'backup')).toMatchObject({ finding: 'found' });
  });

  it('refuses when the recorded backup is found but a re-read fails, never treating it as clear', async () => {
    const mem = new InMemoryCaseStores();
    const service = new CaseService(mem, { now: clock() });
    const id = await scannedCase(service);
    mem.setUnreachable('backup', true);
    await refusedWithNoChange(mem, service, id);
  });

  it('still restores when the re-reads agree with the recorded findings', async () => {
    const service = new CaseService(new InMemoryCaseStores(), { now: clock() });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expect(primary(file)).toMatchObject({ finding: 'returned' });
  });
});

/**
 * Spec restore-verification-integrity-fix task 2 (#32), service level. BUG CONDITION EXPLORATION.
 * Scenario: the import "succeeds" but the primary then holds a same-subject item without an import
 * reference (`putOutOfBand`). Expected: restore kept, no return, primary unreachable, unverified inspection.
 * NOTE: the in-memory fake already answers IMPORT_MISMATCH for such an item, so this service-level test may
 * pass on unfixed code; the failing evidence is the adapter test in aws-adapters `reader.test.ts` and the
 * AWS-reader-backed trace in `scripts/restore-trace.test.mjs`.
 */
describe('a foreign primary item after the import never confirms a return (#32)', () => {
  it('keeps the restore event, appends no return and records an unverified inspection', async () => {
    const mem = new InMemoryCaseStores();
    const writer = {
      ...mem.writer,
      importBackupToPrimary: async (c: string) => {
        mem.putOutOfBand(c, 'primary');
        return true;
      },
    };
    const service = new CaseService({ reader: mem.reader, writer }, { now: clock() });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expectWellFormedEvents(file);

    const { imported, after } = certificateReads(file)!;
    expect(imported.kind).toBe('restore');
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(primary(file)).toMatchObject({ finding: 'unreachable', checkedAt: null });
    expect(after).toMatchObject({ kind: 'inspection', store: 'primary', seq: imported.seq + 1 });
    expect(after!.detail).toContain('Primary database');
    expect(after!.detail).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
    expect(after!.detail).toContain('SNP-0042');
    expect(after!.detail).not.toMatch(/confirmed|returned|clear|matching/i);
  });
});

/**
 * Spec restore-verification-integrity-fix task 3 (D4). BUG CONDITION EXPLORATION.
 * Scenario: ConfirmingRead with importRecorded = true and item = NONE (the import reports success, the
 * confirming read finds no item). Expected: unverified, never clear.
 * Counterexample on unfixed code: primary finding `clear` with a `checkedAt`, journal `verified`/not `failed`,
 * detail "Primary database read at T found no matching customer record after the import of snapshot SNP-0042."
 * (no "This location is unverified.").
 */
describe('an empty confirming read after a successful import is unverified, never clear (D4)', () => {
  it('keeps the restore event, appends no return, sets primary unreachable and journals failed', async () => {
    const mem = new InMemoryCaseStores();
    const journal = new InMemoryRestoreJournal();
    const writer = { ...mem.writer, importBackupToPrimary: async () => true };
    const service = new CaseService({ reader: mem.reader, writer }, { now: clock(), journal });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expectWellFormedEvents(file);

    const { imported, after } = certificateReads(file)!;
    expect(imported.kind).toBe('restore');
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(primary(file)).toMatchObject({ finding: 'unreachable', checkedAt: null });
    expect(after).toMatchObject({ kind: 'inspection', store: 'primary', seq: imported.seq + 1 });
    expect(after!.detail).toBe(`Primary database read at ${after!.at} found no customer record after the import of snapshot SNP-0042. This location is unverified.`);
    expect(after!.detail).not.toMatch(/confirmed|returned|clear|matching/i);
    expect((await journal.get(id, 'restore-1'))?.phase).toBe('failed');
  });
});

/**
 * Spec restore-verification-integrity-fix task 5 (#36). BUG CONDITION EXPLORATION.
 * Scenario: AnalyticsAfterImport with importRecorded = true and confirmingReadMatched = false.
 * Expected: analytics equals { ...analyticsBefore, pendingCheck: true } (same finding and checkedAt).
 * Counterexamples on unfixed code (all three): analytics stays { finding: 'found', checkedAt: <scan time>,
 * pendingCheck: false } because the service sets pendingCheck only when a `return` is appended:
 *   - failed read:  failReadsAfterNextImport()                    -> pendingCheck false (expected true)
 *   - no item:      importBackupToPrimary: async () => true       -> pendingCheck false (expected true)
 *   - foreign item: importBackupToPrimary calls putOutOfBand(id, 'primary') -> pendingCheck false (expected true)
 */
describe('a recorded import makes analytics pending whatever the confirming read finds (#36)', () => {
  const analytics = (file: CaseFile) => file.stores.find((s) => s.id === 'analytics')!;

  const scenarios: Array<[string, (mem: InMemoryCaseStores) => CaseService]> = [
    ['a failed confirming read', (mem) => new CaseService(mem, { now: clock() })],
    ['no item after the import', (mem) => new CaseService(
      { reader: mem.reader, writer: { ...mem.writer, importBackupToPrimary: async () => true } }, { now: clock() })],
    ['a foreign item after the import', (mem) => new CaseService(
      {
        reader: mem.reader,
        writer: {
          ...mem.writer,
          importBackupToPrimary: async (c: string) => {
            mem.putOutOfBand(c, 'primary');
            return true;
          },
        },
      }, { now: clock() })],
  ];

  it.each(scenarios)('keeps analytics finding and checkedAt and sets pendingCheck after %s', async (_name, build) => {
    const mem = new InMemoryCaseStores();
    const service = build(mem);
    const id = (await service.create()).id;
    await ok(service, id, 'erase', { type: 'erase-primary' });
    const scanned = await ok(service, id, 'scan', { type: 'scan' });
    const before = analytics(scanned);
    // Failed-read scenario: arm after the scan so the scan reads succeed.
    if (_name === 'a failed confirming read') mem.failReadsAfterNextImport();
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expect(file.events.some((e) => e.kind === 'restore')).toBe(true);
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
    expect(analytics(file)).toEqual({ ...before, pendingCheck: true });
  });
});
