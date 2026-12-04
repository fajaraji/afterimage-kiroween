// Spec 10 task 7 (VIDEO-4, VIDEO-9): writes video/assets/run-data.js (`window.RUN = {...}`).
// Every value comes from a committed file: the evidence and AWS read files of both cases, the click logs,
// the Kiro files (steering, specs, hook, tests, build log), tasks.meta.json files and
// video/capture/backend-tests.txt. Nothing is typed in by hand except the rule that picks the source line.
// Run from the repository root: node video/scripts/build-run-data.mjs
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, '..', '..');

const readText = (rel) => readFileSync(join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');
const readJson = (rel) => JSON.parse(readText(rel));
const words = (s) => s.split(/\s+/).filter(Boolean);
const hms = (iso) => {
  const m = /T(\d\d:\d\d:\d\d)(?:\.\d+)?Z$/.exec(iso ?? '');
  return m ? m[1] : null;
};
const line = (text, re, what) => {
  const found = text.split('\n').find((l) => re.test(l));
  if (!found) throw new Error(`source line not found: ${what}`);
  return found;
};

// Case A is the case whose three facts are all verified. Case B is the control: the return stayed unverified.
function findCases() {
  const dir = 'backend/docs/evidence';
  const hashes = readdirSync(join(repoRoot, dir)).map((f) => /^case-([0-9a-f]{12})\.json$/.exec(f)?.[1]).filter(Boolean);
  let a = null;
  let b = null;
  for (const h of hashes) {
    const f = readJson(`${dir}/case-${h}.json`).facts;
    const allVerified = [f.primaryClearBeforeRestore, f.backupHeldRecord, f.primaryReturnedAfterRestore].every((x) => x.status === 'verified');
    const control = f.restore.status === 'recorded' && f.primaryReturnedAfterRestore.status !== 'verified';
    if (allVerified) { if (a) throw new Error('more than one main case'); a = h; }
    if (control) { if (b) throw new Error('more than one control case'); b = h; }
  }
  if (!a || !b) throw new Error('case A and case B evidence files are both required');
  return { a, b };
}

function caseBlock(hash) {
  const ev = readJson(`backend/docs/evidence/case-${hash}.json`);
  const aws = readJson(`backend/docs/evidence/case-${hash}-aws-reads.json`);
  const f = ev.facts;
  return {
    idHash: hash,
    reference: ev.case.reference,
    subject: ev.case.subject,
    startedAt: ev.case.startedAt,
    facts: {
      restore: { status: f.restore.status, at: f.restore.at, atUtc: hms(f.restore.at) },
      primaryClearBeforeRestore: { status: f.primaryClearBeforeRestore.status, at: f.primaryClearBeforeRestore.at, atUtc: hms(f.primaryClearBeforeRestore.at) },
      backupHeldRecord: { status: f.backupHeldRecord.status, at: f.backupHeldRecord.at, atUtc: hms(f.backupHeldRecord.at) },
      primaryReturnedAfterRestore: { status: f.primaryReturnedAfterRestore.status, at: f.primaryReturnedAfterRestore.at, atUtc: hms(f.primaryReturnedAfterRestore.at), reason: f.primaryReturnedAfterRestore.reason },
    },
    reads: ev.reads.map((r) => ({ store: r.store, finding: r.finding, status: r.status, checkedAt: r.checkedAt, checkedAtUtc: hms(r.checkedAt) })),
    events: ev.events.map((e) => ({ seq: e.seq, at: e.at, atUtc: hms(e.at), kind: e.kind, store: e.store, title: e.title, detail: e.detail })),
    snapshotId: ev.snapshot.id,
    aws: {
      primaryBefore: aws.primaryBefore
        ? { at: aws.primaryBefore.at, atUtc: hms(aws.primaryBefore.at), consistentRead: aws.primaryBefore.consistentRead, itemFound: aws.primaryBefore.item !== null }
        : null,
      snapshotVersion: aws.snapshotVersion
        ? { at: aws.snapshotVersion.at, atUtc: hms(aws.snapshotVersion.at), versionId8: aws.snapshotVersion.versionIdPrefix, subjectId: aws.snapshotVersion.body.subjectId, tag: aws.snapshotVersion.body.tag }
        : null,
      primaryAfter: {
        at: aws.primaryAfter.at,
        atUtc: hms(aws.primaryAfter.at),
        consistentRead: aws.primaryAfter.consistentRead,
        itemFound: aws.primaryAfter.item !== null,
        tag: aws.primaryAfter.item?.tag ?? null,
        restoredFrom: aws.primaryAfter.item?.restoredFrom ?? null,
      },
    },
  };
}

function clickBlock(take) {
  const log = readJson(`video/capture/${take}.json`);
  return {
    take: log.take,
    viewport: log.viewport,
    videoStartUncertaintyMs: log.videoStartUncertaintyMs,
    clicks: log.clicks.map((c) => ({ t: c.t, x: c.x, y: c.y, label: c.label })),
    commands: log.commands.map((c) => ({ t: c.t, responseEnd: c.responseEnd, status: c.status })),
  };
}

const anchor = (text, re) => {
  const m = re.exec(text);
  if (!m) throw new Error('excerpt anchor not found');
  return m[0];
};

function kiroBlock() {
  const guard = '.kiro/steering/01-guardrails.md';
  const guardText = readText(guard);
  const rule = (n) => line(guardText, new RegExp(`^${n}\\. `), `guardrails rule ${n}`);
  const verifyFile = '.kiro/specs/03-verification/requirements.md';
  const cmdFile = '.kiro/specs/02-deletion-replay/requirements.md';
  const strip = (l, id) => l.replace(new RegExp(`^\\*\\*${id}:\\*\\* `), '');
  const verify1 = strip(line(readText(verifyFile), /^\*\*VERIFY-1:\*\* /, 'VERIFY-1'), 'VERIFY-1');
  const cmd9 = strip(line(readText(cmdFile), /^\*\*CMD-9:\*\* /, 'CMD-9'), 'CMD-9');
  const testFile = 'backend/apps/api/src/handler.test.ts';
  const testLine = line(readText(testFile), /it\('does not report a return when the verifying primary read fails'/, 'handler test');
  const testName = /it\('([^']+)'/.exec(testLine)[1];
  const hookFile = '.kiro/hooks/workspace-check.json';
  const hook = readJson(hookFile).hooks[0];
  const logFile = 'backend/docs/BUILD_LOG.md';
  const approvalFull = line(readText(logFile), /^- Owner approval, for this step only: /, 'Owner approval line (AWS step)').slice(2);
  const approval = words(approvalFull).slice(0, 10).join(' ');
  return {
    guardrailsRule2: { file: '.kiro/steering/01-guardrails.md', text: rule(2) },
    guardrailsRule3: { file: '.kiro/steering/01-guardrails.md', text: rule(3) },
    verify1: { file: verifyFile, id: 'VERIFY-1', text: verify1, excerpt: anchor(verify1, /THE SYSTEM SHALL have just performed a direct read of that store\.?/) },
    cmd9: { file: cmdFile, id: 'CMD-9', text: cmd9, excerpt: anchor(cmd9, /THE SYSTEM SHALL keep the `restore` event, append no `return` event,/) },
    testName: { file: testFile, text: testName },
    hook: { file: hookFile, name: hook.name, trigger: hook.trigger, matcher: hook.matcher, command: hook.action.command },
    approval: { file: logFile, text: approval },
  };
}

// The spec being built here (10-demo-video) is left out: its own runs would change these numbers during the build.
function taskRunBlock() {
  const specsDir = join(repoRoot, '.kiro', 'specs');
  const specs = readdirSync(specsDir).filter((d) => d !== '10-demo-video').sort();
  const perSpec = [];
  let stamps = [];
  for (const spec of specs) {
    let meta;
    try { meta = readJson(`.kiro/specs/${spec}/tasks.meta.json`); } catch { continue; }
    const history = meta.executionHistory ?? {};
    const tasksRun = Object.values(history).filter((runs) => runs.length > 0).length;
    const runs = Object.values(history).reduce((n, r) => n + r.length, 0);
    for (const r of Object.values(history).flat()) stamps.push(r.timestamp);
    perSpec.push({ spec, tasksRun, runs });
  }
  stamps = stamps.filter(Number.isFinite).sort((x, y) => x - y);
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  return {
    excludedSpec: '10-demo-video',
    specs: perSpec,
    specsWithRuns: perSpec.length,
    tasksRun: perSpec.reduce((n, s) => n + s.tasksRun, 0),
    runs: perSpec.reduce((n, s) => n + s.runs, 0),
    firstDay: day(stamps[0]),
    lastDay: day(stamps[stamps.length - 1]),
  };
}

function backendTestsBlock() {
  const text = readText('video/capture/backend-tests.txt');
  const num = (label) => {
    const m = new RegExp(`^${label}:\\s*(\\d+)`, 'm').exec(text);
    if (!m) throw new Error(`backend-tests.txt lacks ${label}`);
    return Number(m[1]);
  };
  const date = /^date:\s*(\d{4}-\d\d-\d\d)/m.exec(text)?.[1];
  const exit = num('exit');
  const vitest = num('vitest tests');
  const nodeTests = num('node:test tests');
  const failed = num('failed');
  return { date, exit, vitestTests: vitest, nodeTests, failed, total: vitest + nodeTests, summary: `${vitest + nodeTests} backend tests passed · ${failed} failed · ${date}` };
}

export function buildRunData() {
  const { a, b } = findCases();
  const A = caseBlock(a);
  const B = caseBlock(b);
  const kiro = kiroBlock();
  const tests = backendTestsBlock();
  return {
    schema: 'afterimage.run-data/1',
    note: 'Generated by video/scripts/build-run-data.mjs from committed files. Do not edit by hand.',
    caseA: A,
    caseB: B,
    clicks: { caseA: clickBlock('caseA-main'), caseB: clickBlock('caseB-control') },
    kiro,
    taskRuns: taskRunBlock(),
    backendTests: tests,
    placeholders: {
      primaryClearAt: A.facts.primaryClearBeforeRestore.atUtc,
      backupFoundAt: A.facts.backupHeldRecord.atUtc,
      primaryReturnAt: A.facts.primaryReturnedAfterRestore.atUtc,
      snapshotVersion8: A.aws.snapshotVersion.versionId8,
      recordTag: A.aws.primaryAfter.tag,
      verify1Excerpt: kiro.verify1.excerpt,
      cmd9Excerpt: kiro.cmd9.excerpt,
      hookTrigger: `${kiro.hook.trigger} · ${kiro.hook.command}`,
      approvalLine: kiro.approval.text,
      backendTestSummary: tests.summary,
    },
  };
}

export const renderRunData = (data) => `window.RUN = ${JSON.stringify(data, null, 2)};\n`;

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const out = join(repoRoot, 'video', 'assets', 'run-data.js');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, renderRunData(buildRunData()), 'utf8');
  console.log('wrote video/assets/run-data.js');
}
