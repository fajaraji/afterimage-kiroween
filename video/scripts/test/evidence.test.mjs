// Evidence checks for the main run, case A (spec 10 task 5; VIDEO-2, VIDEO-4, VIDEO-5, VIDEO-7).
// Case A is the case named by CASE_A_HASH (12 hex characters), or else the only exported case whose
// three facts are all verified. The test reads only committed, masked files and never needs a case ID.
//
// Shape of backend/docs/evidence/case-<hash>-aws-reads.json (masked, logical names only):
// { schema: 'afterimage-aws-reads/1', caseHash, exportedAt,
//   primaryBefore: { at, command, consistentRead, ok, item: null | {...} },
//   snapshotVersion: { at, versionIdPrefix (8), body: { subjectId, tag, ... } },
//   primaryAfter: { at, ok, item: { subjectId, tag, restoredFrom: { snapshotId, versionIdPrefix, commandIdPrefix } } } }
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..', '..');
const dir = resolve(root, 'backend', 'docs', 'evidence');
const { findLeaks } = await import(pathToFileURL(resolve(root, 'backend', 'scripts', 'export-evidence.mjs')).href);

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const ID_SHAPED = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])/;

function findCaseA() {
  if (!existsSync(dir)) return null;
  const hashes = readdirSync(dir).map((f) => /^case-([0-9a-f]{12})\.json$/.exec(f)?.[1]).filter(Boolean);
  const wanted = process.env.CASE_A_HASH;
  const pick = wanted
    ? hashes.filter((h) => h === wanted)
    : hashes.filter((h) => {
        const f = readJson(resolve(dir, `case-${h}.json`)).facts;
        return [f.primaryClearBeforeRestore, f.backupHeldRecord, f.primaryReturnedAfterRestore].every((x) => x.status === 'verified');
      });
  return pick.length === 1 ? pick[0] : null;
}

const hash = findCaseA();
const evPath = hash && resolve(dir, `case-${hash}.json`);
const awsPath = hash && resolve(dir, `case-${hash}-aws-reads.json`);

test('case A evidence and AWS reads files exist', () => {
  assert.ok(hash, 'exactly one exported case with three verified facts (or CASE_A_HASH) is required');
  assert.ok(existsSync(awsPath), 'aws-reads file is missing');
});

const ev = hash && existsSync(awsPath) ? readJson(evPath) : null;
const aws = ev ? readJson(awsPath) : null;
const need = (t) => (ev ? false : 'case A files missing');

test('the three facts are verified with UTC times', { skip: need() }, () => {
  for (const k of ['primaryClearBeforeRestore', 'backupHeldRecord', 'primaryReturnedAfterRestore']) {
    assert.equal(ev.facts[k].status, 'verified', k);
    assert.match(ev.facts[k].at, UTC, k);
  }
});

test('restore seq is lower than return seq', { skip: need() }, () => {
  assert.ok(ev.facts.restore.seq < ev.facts.primaryReturnedAfterRestore.seq);
  assert.ok(ev.events.some((e) => e.kind === 'return' && e.result === 'returned'));
});

test('read 1 succeeded and found no Item', { skip: need() }, () => {
  assert.equal(aws.primaryBefore.ok, true);
  assert.equal(aws.primaryBefore.consistentRead, true);
  assert.equal(aws.primaryBefore.item, null);
  assert.match(aws.primaryBefore.at, UTC);
});

test('snapshot version body holds CUS-0713', { skip: need() }, () => {
  assert.equal(aws.snapshotVersion.body.subjectId, 'CUS-0713');
  assert.match(aws.snapshotVersion.versionIdPrefix, /^.{8}$/);
});

test('snapshot tag equals the restored item tag', { skip: need() }, () => {
  assert.ok(aws.snapshotVersion.body.tag);
  assert.equal(aws.primaryAfter.item.tag, aws.snapshotVersion.body.tag);
});

test('restoredFrom is SNP-0042 with matching version prefix', { skip: need() }, () => {
  const r = aws.primaryAfter.item.restoredFrom;
  assert.equal(r.snapshotId, 'SNP-0042');
  assert.equal(r.versionIdPrefix, aws.snapshotVersion.versionIdPrefix);
  assert.match(r.commandIdPrefix, /^.{8}$/);
  assert.equal(ev.snapshot.restoredFrom, 'SNP-0042');
});

test('read order: read 1 before restore before read 2', { skip: need() }, () => {
  assert.ok(Date.parse(aws.primaryBefore.at) <= Date.parse(ev.facts.restore.at));
  assert.ok(Date.parse(aws.primaryAfter.at) >= Date.parse(ev.facts.restore.at));
});

test('both files pass findLeaks and hold no 22-character ID-shaped string', { skip: need() }, () => {
  for (const p of [evPath, awsPath]) {
    // Mask the validated commit SHA and case hash exactly as the exporter does.
    let text = readFileSync(p, 'utf8');
    if (ev.commit?.sha) text = text.replaceAll(ev.commit.sha, '<sha>');
    text = text.replaceAll(hash, '<case>');
    assert.deepEqual(findLeaks(text), [], p);
    assert.equal(ID_SHAPED.test(text), false, `${p} has an ID-shaped string`);
  }
});

// ---------------------------------------------------------------------------------------------
// Case B, the control run (spec 10 task 6; VIDEO-6, VIDEO-7, VIDEO-8).
// Case B is the exported case whose restore is recorded but whose post-restore primary read is
// unverified (CASE_B_HASH overrides). The tests skip until case B has been exported.
// Post-check file (masked, written by the agent): backend/docs/evidence/case-<hash>-postcheck.json
// { schema: 'afterimage-postcheck/1', checkedAt, primaryState: 'Resurrected' }
// CAPTURE.md must hold lines "IAM Deny added (UTC): <time>" and "IAM Deny removed (UTC): <time>".
function findCaseB() {
  if (!existsSync(dir)) return null;
  const hashes = readdirSync(dir).map((f) => /^case-([0-9a-f]{12})\.json$/.exec(f)?.[1]).filter(Boolean);
  const wanted = process.env.CASE_B_HASH;
  const pick = wanted
    ? hashes.filter((h) => h === wanted)
    : hashes.filter((h) => {
        const f = readJson(resolve(dir, `case-${h}.json`)).facts;
        return f.restore?.status === 'recorded' && f.primaryReturnedAfterRestore?.status === 'unverified';
      });
  return pick.length === 1 ? pick[0] : null;
}

const hashB = findCaseB();
const evBPath = hashB && resolve(dir, `case-${hashB}.json`);
const awsBPath = hashB && resolve(dir, `case-${hashB}-aws-reads.json`);
const evB = hashB && existsSync(awsBPath) ? readJson(evBPath) : null;
const awsB = evB ? readJson(awsBPath) : null;
const needB = () => (evB ? false : 'case B not exported yet');

test('case B: restore is recorded and no return event exists', { skip: needB() }, () => {
  assert.ok(evB.events.some((e) => e.kind === 'restore'));
  assert.equal(evB.events.some((e) => e.kind === 'return'), false);
  assert.notEqual(evB.facts.restore.status, 'unverified');
});

test('case B: primaryReturnedAfterRestore is unverified', { skip: needB() }, () => {
  assert.equal(evB.facts.primaryReturnedAfterRestore.status, 'unverified');
  assert.notEqual(hashB, hash, 'case B must differ from case A');
});

test('case B: the owner-credential AWS read shows the item with restoredFrom SNP-0042', { skip: needB() }, () => {
  assert.equal(awsB.primaryAfter.ok, true);
  assert.equal(awsB.primaryAfter.consistentRead, true);
  assert.equal(awsB.primaryAfter.item.subjectId, 'CUS-0713');
  assert.equal(awsB.primaryAfter.item.restoredFrom.snapshotId, 'SNP-0042');
  assert.match(awsB.primaryAfter.item.restoredFrom.commandIdPrefix, /^.{8}$/);
  assert.match(awsB.primaryAfter.at, UTC);
});

test('case B: both files pass findLeaks and hold no ID-shaped string', { skip: needB() }, () => {
  for (const p of [evBPath, awsBPath]) {
    let text = readFileSync(p, 'utf8');
    if (evB.commit?.sha) text = text.replaceAll(evB.commit.sha, '<sha>');
    text = text.replaceAll(hashB, '<case>');
    assert.deepEqual(findLeaks(text), [], p);
    assert.equal(ID_SHAPED.test(text), false, `${p} has an ID-shaped string`);
  }
});

test('case B: post-check case shows Resurrected', { skip: needB() }, () => {
  const p = resolve(dir, `case-${hashB}-postcheck.json`);
  assert.ok(existsSync(p), `case-${hashB}-postcheck.json is missing`);
  const pc = readJson(p);
  assert.equal(pc.schema, 'afterimage-postcheck/1');
  assert.equal(pc.primaryState, 'Resurrected');
  assert.match(pc.checkedAt, UTC);
  assert.equal(ID_SHAPED.test(JSON.stringify(pc)), false);
});

test('case B: CAPTURE.md records the IAM Deny add and remove times', { skip: needB() }, () => {
  const t = readFileSync(resolve(root, 'video', 'CAPTURE.md'), 'utf8');
  const add = /IAM Deny added \(UTC\): (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)/.exec(t);
  const rem = /IAM Deny removed \(UTC\): (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)/.exec(t);
  assert.ok(add && rem, 'add and remove times missing');
  assert.ok(Date.parse(rem[1]) > Date.parse(add[1]));
  assert.ok(Date.parse(evB.facts.restore.at) - Date.parse(add[1]) >= 150000, 'restore must follow the Deny by 150 s or more');
  assert.ok(Date.parse(evB.facts.restore.at) < Date.parse(rem[1]));
});
