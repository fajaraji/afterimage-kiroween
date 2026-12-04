// Spec restore-verification-integrity-fix task 2 (#32), frontend trace level. BUG CONDITION EXPLORATION.
// Run from backend/ after `npm run build -w @afterimage/api`: npm run test:scripts
// Applies the unchanged frontend logic (lib/trace.ts, lib/case.ts, lib/restore-evidence.ts) to the case file
// the service returns when the primary holds another operation's item after the import.
// Expected on unfixed code: FAIL if the service publishes a `return` (confirmed route). The in-memory fake
// already answers IMPORT_MISMATCH for an item without an import reference, so this scenario may already pass
// here; the AWS-reader path is covered by aws-adapters reader.test.ts. See the task notes for counterexamples.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CaseService } from '../apps/api/dist/case-service.js';
import { InMemoryCaseStores } from '../apps/api/dist/case-stores.js';
import { InMemoryRestoreJournal } from '../apps/api/dist/restore-journal.js';
import { traceResult, replayConfirmedReturn } from '../../lib/trace.ts';
import { isCaseFile, outcome, evidence } from '../../lib/case.ts';
import { compareRestoreReads } from '../../lib/restore-evidence.ts';

function clock() {
  let t = 0;
  return () => new Date(Date.UTC(2026, 9, 31, 12, 0, t++));
}

async function run(service, id, commandId, command) {
  const revision = (await service.get(id)).revision;
  const r = await service.apply(id, commandId, revision, command);
  assert.equal(r.kind, 'ok');
  return r.file;
}

test('foreign primary item after the import gives no confirmed route in the frontend trace', async () => {
  const mem = new InMemoryCaseStores();
  const writer = {
    ...mem.writer,
    importBackupToPrimary: async (caseId) => {
      mem.putOutOfBand(caseId, 'primary');
      return true;
    },
  };
  const service = new CaseService({ reader: mem.reader, writer }, { now: clock() });
  const id = (await service.create()).id;
  await run(service, id, 'erase', { type: 'erase-primary' });
  const before = await run(service, id, 'scan', { type: 'scan' });
  const after = await run(service, id, 'restore-1', { type: 'restore' });

  assert.ok(isCaseFile(after));
  const trace = traceResult(before, after, { type: 'restore' });
  assert.equal(trace.confirmedReturn, false);
  assert.equal(trace.title, 'Restore received');
  assert.equal(replayConfirmedReturn(after, 0), null);
  const cmp = compareRestoreReads(after);
  assert.ok(cmp);
  assert.equal(cmp.imported.kind, 'restore');
  assert.ok(cmp.after);
  assert.ok(cmp.after.seq > cmp.imported.seq);
  assert.equal(outcome(evidence(after, 'primary')), 'unverified');
});

// Task 3 (D4), frontend trace level. BUG CONDITION EXPLORATION: ConfirmingRead, importRecorded = true, item = NONE.
// Expected on unfixed code: FAIL. Counterexample: the service records primary `clear` with a checkedAt, so
// the unchanged frontend logic reports outcome `clear` instead of `unverified`.
test('empty confirming read after a successful import is unverified in the frontend trace (D4)', async () => {
  const mem = new InMemoryCaseStores();
  const writer = { ...mem.writer, importBackupToPrimary: async () => true };
  const service = new CaseService({ reader: mem.reader, writer }, { now: clock() });
  const id = (await service.create()).id;
  await run(service, id, 'erase', { type: 'erase-primary' });
  const before = await run(service, id, 'scan', { type: 'scan' });
  const after = await run(service, id, 'restore-1', { type: 'restore' });

  assert.ok(isCaseFile(after));
  const trace = traceResult(before, after, { type: 'restore' });
  assert.equal(trace.confirmedReturn, false);
  assert.equal(trace.title, 'Restore received');
  assert.equal(replayConfirmedReturn(after, 0), null);
  assert.equal(outcome(evidence(after, 'primary')), 'unverified');
});

// Task 5 (#36), frontend trace level, failed-read control (2.14). BUG CONDITION EXPLORATION.
// Expected on unfixed code: FAIL. Counterexample: analytics keeps pendingCheck false after the recorded import
// whose confirming read failed, so its outcome is not `unverified` in the unchanged frontend logic.
test('failed confirming read: no confirmed route and analytics unverified (#36)', async () => {
  const mem = new InMemoryCaseStores();
  const service = new CaseService(mem, { now: clock() });
  const id = (await service.create()).id;
  await run(service, id, 'erase', { type: 'erase-primary' });
  const before = await run(service, id, 'scan', { type: 'scan' });
  mem.failReadsAfterNextImport();
  const after = await run(service, id, 'restore-1', { type: 'restore' });

  assert.ok(isCaseFile(after));
  const trace = traceResult(before, after, { type: 'restore' });
  assert.equal(trace.confirmedReturn, false);
  assert.equal(replayConfirmedReturn(after, 0), null);
  const analytics = after.stores.find((s) => s.id === 'analytics');
  assert.equal(analytics.pendingCheck, true);
  assert.equal(outcome(evidence(after, 'analytics')), 'unverified');
});

// Task 6 PRESERVATION (3.1, 3.4): must pass on unfixed and fixed code.
test('matched restore gives a confirmed route and a replayable confirmed return', async () => {
  const mem = new InMemoryCaseStores();
  const service = new CaseService(mem, { now: clock() });
  const id = (await service.create()).id;
  await run(service, id, 'erase', { type: 'erase-primary' });
  const before = await run(service, id, 'scan', { type: 'scan' });
  const after = await run(service, id, 'restore-1', { type: 'restore' });

  assert.ok(isCaseFile(after));
  const trace = traceResult(before, after, { type: 'restore' });
  assert.equal(trace.confirmedReturn, true);
  assert.notEqual(replayConfirmedReturn(after, 0), null);
  assert.equal(after.events.filter((e) => e.kind === 'return').length, 1);
});

test('failed confirming read gives no confirmed route', async () => {
  const mem = new InMemoryCaseStores();
  const service = new CaseService(mem, { now: clock() });
  const id = (await service.create()).id;
  await run(service, id, 'erase', { type: 'erase-primary' });
  const before = await run(service, id, 'scan', { type: 'scan' });
  mem.failReadsAfterNextImport();
  const after = await run(service, id, 'restore-1', { type: 'restore' });

  assert.ok(isCaseFile(after));
  assert.equal(traceResult(before, after, { type: 'restore' }).confirmedReturn, false);
  assert.equal(replayConfirmedReturn(after, 0), null);
});
// Task 9.7 (#32, 2.1 to 2.3): the primary holds an item that names another snapshot version or another
// command after the import (`putOutOfBand(id, 'primary', ref)`). The unchanged frontend logic must show
// no confirmed route, primary unverified, and the case file must not carry the other reference.
for (const [name, ref] of [
  ['other version', { commandId: 'restore-1', versionId: 'v-other' }],
  ['other command', { commandId: 'restore-other', versionId: 'in-memory-snapshot' }],
]) {
  test(`primary item naming the ${name} after the import gives no confirmed route in the frontend trace`, async () => {
    const mem = new InMemoryCaseStores();
    const writer = {
      ...mem.writer,
      importBackupToPrimary: async (caseId) => {
        mem.putOutOfBand(caseId, 'primary', ref);
        return true;
      },
    };
    const service = new CaseService({ reader: mem.reader, writer }, { now: clock() });
    const id = (await service.create()).id;
    await run(service, id, 'erase', { type: 'erase-primary' });
    const before = await run(service, id, 'scan', { type: 'scan' });
    const after = await run(service, id, 'restore-1', { type: 'restore' });
    assert.ok(isCaseFile(after));
    const trace = traceResult(before, after, { type: 'restore' });
    assert.equal(trace.confirmedReturn, false);
    assert.equal(trace.title, 'Restore received');
    assert.equal(replayConfirmedReturn(after, 0), null);
    assert.equal(after.events.some((e) => e.kind === 'return'), false);
    assert.equal(outcome(evidence(after, 'primary')), 'unverified');
    const json = JSON.stringify(after);
    assert.equal(json.includes('v-other'), false);
    assert.equal(json.includes('restore-other'), false);
    assert.equal(json.includes('in-memory-snapshot'), false);
  });
}

// Task 10.2 (#35): the first delivery imported and died before the `written` checkpoint; the retry reads
// the primary first and decides from that read.
class CrashBeforeWritten extends InMemoryRestoreJournal {
  crashed = false;
  async put(entry) {
    if (!this.crashed && entry.phase === 'written') {
      this.crashed = true;
      throw new Error('SIMULATED_CRASH');
    }
    return super.put(entry);
  }
}
async function crashedRetry(failVerifyingRead) {
  const mem = new InMemoryCaseStores();
  let reads = 0;
  const reader = {
    ...mem.reader,
    readImport: async (c, seed, cmd) => (failVerifyingRead && ++reads === 2 ? { state: 'UNKNOWN', errorCode: 'AccessDenied' } : mem.reader.readImport(c, seed, cmd)),
  };
  const service = new CaseService({ reader, writer: mem.writer }, { now: clock(), journal: new CrashBeforeWritten() });
  const id = (await service.create()).id;
  await run(service, id, 'erase', { type: 'erase-primary' });
  const before = await run(service, id, 'scan', { type: 'scan' });
  await assert.rejects(service.apply(id, 'restore-1', before.revision, { type: 'restore' }), /SIMULATED_CRASH/);
  const retry = await service.apply(id, 'restore-1', before.revision, { type: 'restore' });
  assert.equal(retry.kind, 'ok');
  return { before, after: retry.file };
}
test('retry at phase read with a matched read gives a confirmed route (#35)', async () => {
  const { before, after } = await crashedRetry(false);
  assert.ok(isCaseFile(after));
  assert.equal(traceResult(before, after, { type: 'restore' }).confirmedReturn, true);
  assert.notEqual(replayConfirmedReturn(after, 0), null);
});
test('retry at phase read with a failed verifying read gives no confirmed route (#35)', async () => {
  const { before, after } = await crashedRetry(true);
  assert.ok(isCaseFile(after));
  const trace = traceResult(before, after, { type: 'restore' });
  assert.equal(trace.confirmedReturn, false);
  assert.equal(trace.title, 'Restore received');
  assert.equal(replayConfirmedReturn(after, 0), null);
});