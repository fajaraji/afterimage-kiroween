// Spec 10 task 7 (VIDEO-4, VIDEO-9): claims checks.
// Run from the repository root: node --test "video/scripts/test/claims.test.mjs"
// (a) run-data.js can be rebuilt from its sources, (b) Kiro excerpts are substrings of their files,
// (c) every script placeholder resolves, (d) no banned term or leak pattern appears.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const videoDir = resolve(here, '..', '..');
const root = resolve(videoDir, '..');
const text = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const repoText = (rel) => text(join(root, rel));

const { buildRunData, renderRunData } = await import(pathToFileURL(join(videoDir, 'scripts', 'build-run-data.mjs')).href);
const { findLeaks } = await import(pathToFileURL(join(root, 'backend', 'scripts', 'export-evidence.mjs')).href);

const runPath = join(videoDir, 'assets', 'run-data.js');
const runSource = existsSync(runPath) ? text(runPath) : '';
const sandbox = { window: {} };
if (runSource) vm.runInNewContext(runSource, sandbox);
const RUN = sandbox.window.RUN && JSON.parse(JSON.stringify(sandbox.window.RUN));

const hms = (iso) => /T(\d\d:\d\d:\d\d)/.exec(iso)[1];
const evidenceDir = join(root, 'backend', 'docs', 'evidence');
const hashes = readdirSync(evidenceDir).map((f) => /^case-([0-9a-f]{12})\.json$/.exec(f)?.[1]).filter(Boolean);
const evidence = (h) => JSON.parse(text(join(evidenceDir, `case-${h}.json`)));
const awsReads = (h) => JSON.parse(text(join(evidenceDir, `case-${h}-aws-reads.json`)));
const caseA = hashes.find((h) => evidence(h).facts.primaryReturnedAfterRestore.status === 'verified');
const caseB = hashes.find((h) => evidence(h).facts.primaryReturnedAfterRestore.status !== 'verified' && evidence(h).facts.restore.status === 'recorded');

test('run-data.js exists and equals a fresh rebuild from its sources', () => {
  assert.ok(RUN, 'video/assets/run-data.js is missing: run node video/scripts/build-run-data.mjs');
  assert.equal(runSource, renderRunData(buildRunData()));
});

test('case values match the evidence and AWS read files, read independently of the build script', () => {
  assert.ok(caseA && caseB && caseA !== caseB, 'case A and case B evidence files are both required');
  const a = evidence(caseA);
  const aws = awsReads(caseA);
  assert.equal(RUN.caseA.idHash, caseA);
  assert.equal(RUN.caseB.idHash, caseB);
  assert.equal(RUN.placeholders.primaryClearAt, hms(a.facts.primaryClearBeforeRestore.at));
  assert.equal(RUN.placeholders.backupFoundAt, hms(a.facts.backupHeldRecord.at));
  const ret = a.events.find((e) => e.kind === 'return');
  assert.ok(ret, 'case A has a return event');
  assert.equal(RUN.placeholders.primaryReturnAt, hms(ret.at));
  assert.equal(RUN.placeholders.snapshotVersion8, aws.snapshotVersion.versionIdPrefix);
  assert.equal(aws.snapshotVersion.versionIdPrefix.length, 8);
  assert.equal(RUN.placeholders.recordTag, aws.primaryAfter.item.tag);
  assert.equal(aws.snapshotVersion.body.tag, aws.primaryAfter.item.tag, 'S3 snapshot tag equals the restored item tag');
  assert.equal(RUN.caseA.aws.primaryBefore.itemFound, false);
  const b = evidence(caseB);
  assert.equal(RUN.caseB.facts.primaryReturnedAfterRestore.status, b.facts.primaryReturnedAfterRestore.status);
  assert.equal(RUN.caseB.events.some((e) => e.kind === 'return'), false, 'case B has no return event');
  assert.equal(RUN.caseB.aws.primaryAfter.restoredFrom.snapshotId, awsReads(caseB).primaryAfter.item.restoredFrom.snapshotId);
});

test('click logs are carried over without change', () => {
  for (const [key, take] of [['caseA', 'caseA-main'], ['caseB', 'caseB-control']]) {
    const log = JSON.parse(text(join(videoDir, 'capture', `${take}.json`)));
    assert.deepEqual(RUN.clicks[key].clicks.map((c) => [c.t, c.label]), log.clicks.map((c) => [c.t, c.label]));
    assert.deepEqual(RUN.clicks[key].commands.map((c) => c.responseEnd), log.commands.map((c) => c.responseEnd));
  }
});

test('task-run counts and date range match the tasks.meta.json files', () => {
  const specsDir = join(root, '.kiro', 'specs');
  let tasks = 0;
  let runs = 0;
  const stamps = [];
  for (const d of readdirSync(specsDir)) {
    const p = join(specsDir, d, 'tasks.meta.json');
    if (d === '10-demo-video' || !existsSync(p)) continue;
    for (const list of Object.values(JSON.parse(text(p)).executionHistory)) {
      if (list.length) tasks += 1;
      runs += list.length;
      for (const r of list) stamps.push(r.timestamp);
    }
  }
  assert.ok(runs > 0);
  assert.equal(RUN.taskRuns.tasksRun, tasks);
  assert.equal(RUN.taskRuns.runs, runs);
  assert.equal(RUN.taskRuns.firstDay, new Date(Math.min(...stamps)).toISOString().slice(0, 10));
  assert.equal(RUN.taskRuns.lastDay, new Date(Math.max(...stamps)).toISOString().slice(0, 10));
});

test('the backend test summary comes from video/capture/backend-tests.txt and shows a passing run', () => {
  const t = text(join(videoDir, 'capture', 'backend-tests.txt'));
  const n = (label) => Number(new RegExp(`^${label}:\\s*(\\d+)`, 'm').exec(t)[1]);
  assert.equal(n('exit'), 0);
  assert.equal(n('failed'), 0);
  assert.equal(RUN.backendTests.total, n('vitest tests') + n('node:test tests'));
  assert.ok(RUN.placeholders.backendTestSummary.startsWith(`${RUN.backendTests.total} backend tests passed`));
});

test('every Kiro excerpt is a substring of its file', () => {
  const k = RUN.kiro;
  for (const key of ['guardrailsRule2', 'guardrailsRule3', 'verify1', 'cmd9', 'testName', 'approval']) {
    const file = repoText(k[key].file);
    assert.ok(file.includes(k[key].text), `${key} text is not in ${k[key].file}`);
    if (k[key].excerpt) assert.ok(k[key].text.includes(k[key].excerpt), `${key} excerpt is not in its text`);
  }
  assert.match(k.guardrailsRule2.text, /^2\. Never infer deletion/);
  assert.match(k.guardrailsRule3.text, /^3\. `UNKNOWN`/);
  assert.equal(k.testName.text, 'does not report a return when the verifying primary read fails');
  assert.ok(k.approval.text.startsWith('Owner approval, for this step only:'));
  assert.ok(k.approval.text.split(/\s+/).length <= 12);
  assert.ok(k.verify1.excerpt.split(/\s+/).length <= 12 && k.cmd9.excerpt.split(/\s+/).length <= 12);
  const hookRaw = repoText(k.hook.file);
  const hookJson = JSON.parse(hookRaw);
  assert.equal(k.hook.trigger, hookJson.hooks[0].trigger);
  assert.equal(k.hook.command, hookJson.hooks[0].action.command);
  assert.ok(hookRaw.includes(k.hook.trigger) && hookRaw.includes(k.hook.command));
});

test('every script placeholder resolves to a non-empty value', () => {
  const re = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
  const files = ['script.json', 'SCRIPT.md'];
  const used = new Set();
  for (const f of files) for (const m of text(join(videoDir, f)).matchAll(re)) used.add(m[1]);
  assert.ok(used.size > 0);
  for (const name of used) {
    const v = RUN.placeholders[name];
    assert.ok(typeof v === 'string' && v.length > 0, `placeholder ${name} does not resolve`);
  }
  const registry = Object.keys(JSON.parse(text(join(videoDir, 'script.json'))).placeholders);
  for (const name of registry) assert.ok(RUN.placeholders[name], `registry placeholder ${name} does not resolve`);
});

// The earlier frontend host is detected without writing its name here (memory afterimage-no-vercel-mentions).
const earlierHost = new RegExp(['ver', 'cel'].join(''), 'i');
const bannedTerms = [
  ['the earlier frontend host', earlierHost],
  ['GDPR', /gdpr/i],
  ['compliance', /complian(ce|t)/i],
  ['certification claim', /certif(ication|ied)\b/i],
  ['removed category plan', /franken/i],
];
const leakPatterns = [
  ['ARN', /arn:aws[a-z-]*:/i],
  ['12-digit account ID', /\b\d{12}\b/],
  ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ['22-character case ID', /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['API key shape', /\bsk[_-][A-Za-z0-9]{20,}/],
];
// Evidence file names carry the 12-hex case hash on purpose (ADR-0008), so this pattern guards generated data only.
const hashedFileName = /\bcase-[0-9a-f]{12}\b/;

test('no banned term or leak pattern appears in run-data.js, the script or the captured logs', () => {
  const files = [runPath, join(videoDir, 'script.json'), join(videoDir, 'SCRIPT.md'), join(videoDir, 'capture', 'backend-tests.txt')];
  for (const f of files) {
    const t = text(f);
    for (const [label, re] of bannedTerms) assert.ok(!re.test(t), `${f} contains banned term: ${label}`);
    for (const [label, re] of leakPatterns) assert.ok(!re.test(t), `${f} matches leak pattern: ${label}`);
    assert.ok(!hashedFileName.test(t), `${f} names a case file by hash`);
    assert.deepEqual(findLeaks(t), [], `${f} matches a findLeaks pattern`);
  }
});

test('the audit files exist and contain no leak pattern', () => {
  const dir = join(videoDir, 'audits');
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')) : [];
  assert.ok(files.some((f) => /demo-reviewer/.test(f)), 'demo-reviewer audit is missing');
  assert.ok(files.some((f) => /privacy-reviewer/.test(f)), 'privacy-reviewer audit is missing');
  for (const f of files) {
    const t = text(join(dir, f));
    assert.ok(t.length > 200, `${f} is empty`);
    for (const [label, re] of leakPatterns) assert.ok(!re.test(t), `${f} matches leak pattern: ${label}`);
    // Audit text cites "file.ts:370" style references, which the exporter's stack-trace pattern also matches.
    assert.deepEqual(findLeaks(t).filter((n) => n !== 'stack trace'), [], `${f} matches a findLeaks pattern`);
  }
});

// ---- Task 9: scan the compositions. Every time, ID, version, tag and count string on screen must exist in run-data.js. ----
const compDir = join(videoDir, 'compositions');
const sceneFiles = existsSync(compDir) ? readdirSync(compDir).filter((f) => f.endsWith('.html') && f !== 'rehearsal.html') : [];
// Visible text only: drop styles, scripts and tags. Attribute values are not on screen.
const visibleText = (html) => html
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&middot;/g, '·')
  .replace(/\s+/g, ' ');
const firstScanReads = () => {
  const firstByStore = new Map();
  for (const e of RUN.caseA.events) if (e.kind === 'inspection' && !firstByStore.has(e.store)) firstByStore.set(e.store, e);
  return [...firstByStore.values()];
};

test('beats 1 to 5 have a composition each', () => {
  for (const id of ['hook', 'erase', 'scan', 'aws-reads', 'restore']) {
    assert.ok(sceneFiles.includes(`${id}.html`), `compositions/${id}.html is missing: run node video/scripts/build-scenes.mjs`);
  }
});

test('every time, ID, version, tag and count shown in a composition exists in run-data.js', () => {
  assert.ok(sceneFiles.length >= 5);
  const scan = firstScanReads();
  const found = scan.filter((e) => /Copy found/.test(e.title)).length;
  const clear = scan.filter((e) => /Verified clear/.test(e.title)).length;
  const allowedCounts = { found, clear, stores: scan.length, reads: scan.length };
  for (const f of sceneFiles) {
    const shown = visibleText(text(join(compDir, f)));
    for (const m of shown.matchAll(/\b\d\d:\d\d:\d\d\b/g)) assert.ok(runSource.includes(`"${m[0]}"`), `${f}: time ${m[0]} is not in run-data.js`);
    for (const m of shown.matchAll(/\b(?:CUS|SNP|ER)-\d{2,4}\b/g)) assert.ok(runSource.includes(m[0]), `${f}: ID ${m[0]} is not in run-data.js`);
    for (const m of shown.matchAll(/Snapshot version ([A-Za-z0-9_-]+)/g)) {
      assert.equal(m[1].length, 8, `${f}: version ID must be cut to 8 characters`);
      assert.ok(runSource.includes(`"${m[1]}"`), `${f}: version ${m[1]} is not in run-data.js`);
    }
    for (const m of shown.matchAll(/Record tag ([A-Za-z0-9_-]+)/g)) assert.ok(runSource.includes(`"${m[1]}"`), `${f}: tag ${m[1]} is not in run-data.js`);
    for (const m of shown.matchAll(/\b(\d+) (found|clear|stores|reads)\b/g)) {
      assert.equal(Number(m[1]), allowedCounts[m[2]], `${f}: "${m[0]}" does not match the scan reads (${JSON.stringify(allowedCounts)})`);
    }
    for (const [label, re] of leakPatterns) assert.ok(!re.test(shown), `${f}: shown text matches leak pattern ${label}`);
    for (const [label, re] of bannedTerms) assert.ok(!re.test(shown), `${f}: shown text contains banned term ${label}`);
    assert.deepEqual(findLeaks(shown), [], `${f} matches a findLeaks pattern`);
  }
});

test('the AWS panel shows the masked reads of case A and nothing longer than 8 characters for version or command IDs', () => {
  const html = visibleText(text(join(compDir, 'aws-reads.html')));
  const aws = RUN.caseA.aws;
  assert.ok(html.includes(aws.primaryBefore.atUtc) && html.includes(aws.snapshotVersion.atUtc));
  assert.ok(html.includes(aws.snapshotVersion.subjectId) && html.includes(aws.snapshotVersion.versionId8));
  assert.ok(html.includes('consistent-read'));
  assert.ok(!/restoredFrom|cf83c58f/.test(html), 'the restored item belongs to the later read, not beat 4');
});
