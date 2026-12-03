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
import { InMemoryCaseStores } from './case-stores.js';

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
    expect(file.stores.find((s) => s.id === 'analytics')!.pendingCheck).toBe(false);
  });

  it('records an import whose read finds nothing as a read that found no record, never as a return', async () => {
    const mem = new InMemoryCaseStores();
    const service = new CaseService({ reader: mem.reader, writer: { ...mem.writer, importBackupToPrimary: async () => true } }, { now: clock() });
    const id = await scannedCase(service);
    const file = await ok(service, id, 'restore-1', { type: 'restore' });
    expectWellFormedEvents(file);

    const { imported, after } = certificateReads(file)!;
    expect(after).toMatchObject({ kind: 'inspection', store: 'primary', seq: imported.seq + 1 });
    expect(after!.detail).toBe(`Primary database read at ${after!.at} found no matching customer record after the import of snapshot SNP-0042.`);
    expect(file.events.some((e) => e.kind === 'return')).toBe(false);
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
