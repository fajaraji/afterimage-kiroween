// Tests for scripts/export-evidence.mjs (spec 05 task 3; REPORT-2, REPORT-3, REPORT-4).
// Run from backend/: node --test scripts/
// The end-to-end cases run the real shared handler of @afterimage/api (its local in-memory stores) behind a
// node:http server on 127.0.0.1. Fictional data only; no request leaves the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createHandler } from '@afterimage/api/handler';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_DIR,
  assertCaseId,
  buildEvidence,
  caseHash,
  exportEvidence,
  findLeaks,
  parseApiBase,
} from './export-evidence.mjs';

const ORIGIN = 'http://localhost:3000';
const COMMIT = { sha: 'a'.repeat(40), dirty: false };
const EXPORTED_AT = '2026-10-31T00:10:00.000Z';
const fixture = async (name) => JSON.parse(await readFile(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'));
const codeOf = async (promiseOrFn) => {
  try {
    await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn);
  } catch (error) {
    return error.code;
  }
  return 'NO_ERROR';
};

/** The local API shell's handler on an ephemeral loopback port. */
async function startApi() {
  const handle = createHandler({ allowedOrigin: ORIGIN });
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined;
    const r = await handle({ method: req.method ?? 'GET', path: req.url ?? '/', headers: req.headers, ...(body === undefined ? {} : { body }) });
    res.writeHead(r.status, r.headers).end(r.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { Origin: ORIGIN, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return res.json();
  };
  const send = (file, command) => call('POST', `/cases/${file.id}/commands`, { commandId: randomUUID(), expectedRevision: file.revision, command });
  return { base, call, send, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('refuses a case ID that is not in the API format, before any request', async () => {
  for (const bad of ['', '../etc/passwd', 'A'.repeat(21), 'A'.repeat(23), 'cases/AAAAAAAAAAAAAAAAAAAA', 'arn:aws:s3:::bucket', 'AAAAAAAAAAAAAAAAAAAAA.', 42, undefined]) {
    assert.equal(await codeOf(() => assertCaseId(bad)), 'INVALID_CASE_ID', String(bad));
  }
  assert.doesNotThrow(() => assertCaseId('AbCdEfGhIjKlMnOpQr_-12'));
  // exportEvidence checks the ID before it touches the network: this base would refuse any connection.
  const out = await mkdtemp(join(tmpdir(), 'evidence-'));
  try {
    assert.equal(await codeOf(exportEvidence({ caseId: '../../x', apiBase: 'http://127.0.0.1:1', origin: ORIGIN, outDir: out, commit: COMMIT })), 'INVALID_CASE_ID');
    assert.deepEqual(await readdir(out), []);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('the CLI writes only to backend/docs/evidence, the directory the submission audit reads', () => {
  assert.equal(EVIDENCE_DIR, fileURLToPath(new URL('../docs/evidence/', import.meta.url)));
});

test('accepts only a loopback http base or an https base without credentials, query or fragment', async () => {
  for (const ok of ['http://127.0.0.1:8787', 'http://localhost:8787/', 'http://[::1]:8787', 'https://d111111abcdef8.cloudfront.net']) {
    assert.doesNotThrow(() => parseApiBase(ok), ok);
  }
  for (const bad of ['http://evil.example', 'file:///etc/passwd', 'ftp://127.0.0.1', 'https://user:pw@example.com', 'https://example.com/?x=1', 'https://example.com/#a', 'not a url', '']) {
    assert.equal(await codeOf(() => parseApiBase(bad)), 'INVALID_API_BASE', bad);
  }
});

test('exports the demo run read through GET /cases/{id}: three verified facts, store reads, snapshot reference, commit', async () => {
  const api = await startApi();
  const out = await mkdtemp(join(tmpdir(), 'evidence-'));
  try {
    let file = await api.call('POST', '/cases', {});
    for (const command of [{ type: 'erase-primary' }, { type: 'scan' }, { type: 'restore' }]) file = await api.send(file, command);
    const { path, evidence } = await exportEvidence({ caseId: file.id, apiBase: api.base, origin: ORIGIN, outDir: out, commit: COMMIT, now: () => new Date(EXPORTED_AT) });

    assert.equal(path, join(out, `case-${caseHash(file.id)}.json`));
    const text = await readFile(path, 'utf8');
    assert.deepEqual(JSON.parse(text), evidence);
    // The case ID is the access credential (ADR-0008); only its truncated hash is kept.
    assert.equal(text.includes(file.id), false);
    assert.match(evidence.case.idHash, /^[0-9a-f]{12}$/);
    assert.deepEqual(findLeaks(text.replaceAll(COMMIT.sha, 'SHA').replaceAll(evidence.case.idHash, 'HASH')), []);

    assert.deepEqual(evidence.commit, COMMIT);
    assert.equal(evidence.exportedAt, EXPORTED_AT);
    assert.equal(evidence.source, 'local-shell');
    assert.equal(evidence.case.revision, file.revision);
    assert.equal(evidence.events.length, file.events.length);
    for (const [i, e] of evidence.events.entries()) {
      assert.equal(e.seq, file.events[i].seq);
      assert.equal(e.at, file.events[i].at);
      assert.equal(e.store, file.events[i].store);
    }
    assert.deepEqual(evidence.events.filter((e) => e.read).map((e) => [e.store, e.result]), [
      ['primary', 'clear'], ['analytics', 'found'], ['export', 'found'], ['backup', 'found'], ['primary', 'returned'],
    ]);
    assert.deepEqual(evidence.reads.map((r) => [r.store, r.finding, r.status]), [
      ['primary', 'returned', 'verified'], ['analytics', 'found', 'unverified'], ['export', 'found', 'verified'], ['backup', 'found', 'verified'],
    ]);
    assert.deepEqual(evidence.snapshot, { id: 'SNP-0042', resource: 'snapshots/SNP-0042', restoredFrom: 'SNP-0042', versionId: null });

    const { primaryClearBeforeRestore: before, backupHeldRecord: backup, primaryReturnedAfterRestore: after } = evidence.facts;
    assert.equal(before.status, 'verified');
    assert.equal(backup.status, 'verified');
    assert.equal(after.status, 'verified');
    assert.ok(before.seq < evidence.facts.restore.seq && evidence.facts.restore.seq < after.seq);
    for (const fact of [before, backup, after]) assert.match(fact.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  } finally {
    await api.close();
    await rm(out, { recursive: true, force: true });
  }
});

test('an unknown case ID in the right format gives CASE_NOT_FOUND and writes nothing', async () => {
  const api = await startApi();
  const out = await mkdtemp(join(tmpdir(), 'evidence-'));
  try {
    assert.equal(await codeOf(exportEvidence({ caseId: 'A'.repeat(22), apiBase: api.base, origin: ORIGIN, outDir: out, commit: COMMIT })), 'CASE_NOT_FOUND');
    assert.deepEqual(await readdir(out), []);
  } finally {
    await api.close();
    await rm(out, { recursive: true, force: true });
  }
});

test('missing evidence stays unverified: an unrestored case has no verified fact', async () => {
  const opened = await fixture('case-start');
  const e = buildEvidence(opened, { commit: COMMIT, exportedAt: EXPORTED_AT, source: 'local-shell' });
  assert.equal(e.facts.restore.status, 'not-recorded');
  for (const name of ['primaryClearBeforeRestore', 'backupHeldRecord', 'primaryReturnedAfterRestore']) assert.equal(e.facts[name].status, 'unverified', name);
  assert.ok(e.reads.every((r) => r.status === 'unverified'));

  const erased = buildEvidence(await fixture('case-erased'), { commit: COMMIT, exportedAt: EXPORTED_AT, source: 'local-shell' });
  assert.ok(erased.reads.every((r) => r.status === 'unverified'), 'pending primary check and unchecked stores');
});

test('a failed read, a pending check or an unknown label is unverified, never a pass', async () => {
  const restored = await fixture('case-restored');
  // The read after the import failed: the service records it as an Unverified inspection, not a return.
  const failed = structuredClone(restored);
  failed.events[7] = { ...failed.events[7], kind: 'inspection', title: 'Primary database · Unverified', detail: 'Primary database read at 2026-10-31T00:00:03.000Z failed after the import of snapshot SNP-0042. This location is unverified.' };
  failed.stores[0] = { ...failed.stores[0], finding: 'unreachable', checkedAt: null };
  const f = buildEvidence(failed, { commit: COMMIT, exportedAt: EXPORTED_AT, source: 'local-shell' });
  assert.equal(f.facts.primaryReturnedAfterRestore.status, 'unverified');
  assert.equal(f.events[7].result, 'unverified');
  assert.deepEqual([f.reads[0].finding, f.reads[0].status], ['unreachable', 'unverified']);

  const pending = structuredClone(restored);
  pending.stores[3] = { ...pending.stores[3], pendingCheck: true };
  assert.equal(buildEvidence(pending, { commit: COMMIT, exportedAt: EXPORTED_AT, source: 'local-shell' }).reads[3].status, 'unverified');

  const odd = structuredClone(restored);
  odd.events[7] = { ...odd.events[7], title: 'Primary database · Looks fine' };
  const o = buildEvidence(odd, { commit: COMMIT, exportedAt: EXPORTED_AT, source: 'local-shell' });
  assert.equal(o.events[7].result, 'unverified');
  assert.equal(o.facts.primaryReturnedAfterRestore.status, 'unverified');

  // The backup read came after the restore, or never: it does not prove the snapshot held the record.
  const noBackupRead = structuredClone(restored);
  noBackupRead.events.splice(5, 1);
  assert.equal(buildEvidence(noBackupRead, { commit: COMMIT, exportedAt: EXPORTED_AT, source: 'local-shell' }).facts.backupHeldRecord.status, 'unverified');
});

test('an ARN, account ID, access key or secret in the case file stops the export and is not echoed', async () => {
  const restored = await fixture('case-restored');
  const samples = [
    'Read by arn:aws:iam::123456789012:role/Verifier',
    'Owner account 210987654321',
    'Key AKIAABCDEFGHIJKLMNOP used',
    'secretAccessKey=abc',
    'AccessDeniedException: denied',
  ];
  for (const bad of samples) {
    const tampered = structuredClone(restored);
    tampered.events[6] = { ...tampered.events[6], detail: bad };
    let caught;
    try {
      buildEvidence(tampered, { commit: COMMIT, exportedAt: EXPORTED_AT, source: 'local-shell' });
    } catch (error) {
      caught = error;
    }
    assert.equal(caught?.code, 'EVIDENCE_LEAK', bad);
    assert.equal(String(caught.message).includes(bad), false, 'the leaked value is not repeated');
  }
  const resource = structuredClone(restored);
  resource.stores[3] = { ...resource.stores[3], resource: 'arn:aws:s3:::afterimage-dev-bucket/cases/x' };
  assert.equal(await codeOf(() => buildEvidence(resource, { commit: COMMIT, exportedAt: EXPORTED_AT, source: 'local-shell' })), 'EVIDENCE_LEAK');
});

test('a body that is not exactly a CaseFile is refused, and a bad commit is refused', async () => {
  const restored = await fixture('case-restored');
  assert.equal(await codeOf(() => buildEvidence({ ...restored, bucketArn: 'x' }, { commit: COMMIT, exportedAt: EXPORTED_AT, source: 'local-shell' })), 'INVALID_CASE_FILE');
  assert.equal(await codeOf(() => buildEvidence({ code: 'INTERNAL_ERROR' }, { commit: COMMIT, exportedAt: EXPORTED_AT, source: 'local-shell' })), 'INVALID_CASE_FILE');
  assert.equal(await codeOf(() => buildEvidence(restored, { commit: { sha: 'HEAD', dirty: false }, exportedAt: EXPORTED_AT, source: 'local-shell' })), 'INVALID_COMMIT');
});
