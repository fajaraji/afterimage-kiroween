// Sanitized evidence export for one case (spec 05 task 3; REPORT-2, REPORT-3, REPORT-4).
//
// Usage (from backend/): node scripts/export-evidence.mjs <caseId>
// Env: API_BASE (default http://127.0.0.1:8787), WEB_ORIGIN (default http://localhost:3000).
//
// The script takes a case ID and nothing else. It reads the case through the browser API
// (`GET /cases/{id}`, docs/backend-contract.md), the same path the frontend uses: on AWS that route reads
// the Cases table with ConsistentRead, and locally it reads the dev shell's in-memory state. It never
// names a table, bucket, key, ARN or file path from its input. The output always goes to
// `backend/docs/evidence/case-<hash>.json` (the directory `audit-submission.mjs` checks), where `<hash>` is the truncated SHA-256 of the case ID used in the
// logs (ADR-0008): the case ID is the access credential and is not written to the file.
//
// The file holds the recorded git commit, the UTC export time, every event (seq, UTC time, store, result),
// the store reads and the backup snapshot reference. Results come only from what the case file records;
// anything missing, failed, pending or not recognized is `unverified`, never a pass (REPORT-2). If the
// sanitized output still matches an ARN, account ID, access key, secret or raw error pattern, the export
// stops and writes nothing (REPORT-3). Fictional data only.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseCaseFile } from '@afterimage/contracts';

export const EVIDENCE_SCHEMA = 'afterimage-evidence/1';
/** The only directory the CLI writes to. */
export const EVIDENCE_DIR = fileURLToPath(new URL('../docs/evidence/', import.meta.url));
/** The API's case ID format (`packages/aws-adapters/src/keys.ts`, `CASE_ID_PATTERN`). */
const CASE_ID = /^[A-Za-z0-9_-]{22}$/;
const SHA = /^[0-9a-f]{40}$/;
const SNAPSHOT = /^SNP-\d{4}$/;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const FETCH_TIMEOUT_MS = 10_000;

export class ExportError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'ExportError';
    this.code = code;
  }
}

/**
 * Shapes of AWS identifiers, secrets and raw errors. Same patterns as the REPORT-3 response test
 * (`apps/lambdas/src/no-leak.test.ts`), so the file is held to the same rule as every response.
 */
export const LEAK_PATTERNS = [
  ['arn', /arn:aws[a-z-]*:/i],
  ['account id', /(?<!\d)\d{12}(?!\d)/],
  ['access key id', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['secret field', /secret_?access_?key|session_?token|x-amz-security-token|aws_secret/i],
  ['secret-looking value', /(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/],
  ['stack trace', /\n\s+at\s|\bat\s+\S+\s+\([^)]*:\d+:\d+\)|\.(?:ts|js|mjs):\d+/],
  ['raw error', /Exception|AccessDenied|not authorized|InternalError|NoSuchKey|NoSuchVersion|\bError:|RequestId/],
  ['aws endpoint', /amazonaws\.com/i],
];

/** Names of the leak patterns `text` matches. Never the matched text. */
export function findLeaks(text) {
  return LEAK_PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
}

/** First 12 hex characters of the SHA-256 of the case ID: the `caseLogId` rule of `apps/api/src/log.ts`. */
export function caseHash(caseId) {
  return createHash('sha256').update(caseId, 'utf8').digest('hex').slice(0, 12);
}

export function assertCaseId(value) {
  if (typeof value !== 'string' || !CASE_ID.test(value)) throw new ExportError('INVALID_CASE_ID');
  return value;
}

/** A loopback `http:` base (the local shell) or an `https:` base, with no credentials, query or fragment. */
export function parseApiBase(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ExportError('INVALID_API_BASE');
  }
  const local = url.protocol === 'http:' && LOOPBACK.has(url.hostname);
  if (!(local || url.protocol === 'https:') || url.username || url.password || url.search || url.hash) throw new ExportError('INVALID_API_BASE');
  return { url, source: local ? 'local-shell' : 'remote-api' };
}

const LABEL_RESULT = { 'Verified clear': 'clear', 'Copy found': 'found', Resurrected: 'returned' };

/**
 * The result of one event. Read events (`inspection`, `return`) take it from the label the case service
 * writes after ` · ` in the title; any other label, including `Unverified`, is `unverified`. A `return`
 * counts only with the `Resurrected` label. Other kinds are not reads and have no result.
 */
function eventResult(e) {
  if (e.kind !== 'inspection' && e.kind !== 'return') return { read: false, result: null };
  if (e.store === null) return { read: true, result: 'unverified' };
  const label = e.title.split(' · ').at(-1);
  const result = LABEL_RESULT[label] ?? 'unverified';
  if (e.kind === 'return' && result !== 'returned') return { read: true, result: 'unverified' };
  if (e.kind === 'inspection' && result === 'returned') return { read: true, result: 'unverified' };
  return { read: true, result };
}

/** A store read counts as verified only with a time, no pending recheck, and a definite finding. */
function readStatus(s) {
  const definite = s.finding === 'clear' || s.finding === 'found' || s.finding === 'returned';
  return definite && !s.pendingCheck && s.checkedAt !== null ? 'verified' : 'unverified';
}

const unverified = (reason) => ({ status: 'unverified', seq: null, at: null, reason });
const verified = (e) => ({ status: 'verified', seq: e.seq, at: e.at, reason: null });

/**
 * The three facts of the demo video, each from one read event of the case:
 * the last primary read before the last restore found no record, the last backup read before it found
 * the record, and the first primary read after it confirmed the return. Anything else is unverified.
 */
function deriveFacts(events) {
  const restore = events.findLast((e) => e.kind === 'restore');
  const before = restore ? events.filter((e) => e.seq < restore.seq) : events;
  const lastRead = (list, store) => list.findLast((e) => e.read && e.store === store);
  const primaryBefore = lastRead(before, 'primary');
  const backupBefore = lastRead(before, 'backup');
  const primaryAfter = restore ? events.find((e) => e.seq > restore.seq && e.read && e.store === 'primary') : undefined;
  return {
    restore: restore ? { status: 'recorded', seq: restore.seq, at: restore.at } : { status: 'not-recorded', seq: null, at: null },
    primaryClearBeforeRestore: primaryBefore?.result === 'clear' ? verified(primaryBefore) : unverified(primaryBefore ? 'last primary read was not clear' : 'no primary read'),
    backupHeldRecord: backupBefore?.result === 'found' ? verified(backupBefore) : unverified(backupBefore ? 'last backup read did not find the record' : 'no backup read'),
    primaryReturnedAfterRestore: !restore
      ? unverified('no restore recorded')
      : primaryAfter?.kind === 'return' && primaryAfter.result === 'returned'
        ? verified(primaryAfter)
        : unverified(primaryAfter ? 'primary read after restore did not confirm a return' : 'no primary read after restore'),
  };
}

/**
 * Builds the sanitized evidence object from an untrusted case file body. Only allowlisted fields are
 * copied; the case ID is replaced by its hash. Throws `INVALID_CASE_FILE`, `INVALID_COMMIT` or
 * `EVIDENCE_LEAK` (with pattern names only).
 */
export function buildEvidence(body, { commit, exportedAt, source }) {
  const parsed = parseCaseFile(body);
  if (!parsed.ok) throw new ExportError('INVALID_CASE_FILE');
  const file = parsed.value;
  if (!commit || typeof commit.sha !== 'string' || !SHA.test(commit.sha) || typeof commit.dirty !== 'boolean') throw new ExportError('INVALID_COMMIT');
  if (typeof exportedAt !== 'string' || Number.isNaN(Date.parse(exportedAt))) throw new ExportError('INVALID_TIME');

  const events = [...file.events]
    .sort((a, b) => a.seq - b.seq)
    .map((e) => ({ seq: e.seq, at: e.at, kind: e.kind, store: e.store, ...eventResult(e), title: e.title, detail: e.detail }));
  const reads = file.stores.map((s) => ({
    store: s.id,
    resource: s.resource ?? null,
    finding: s.finding,
    status: readStatus(s),
    checkedAt: s.checkedAt,
    pendingCheck: s.pendingCheck,
    sourceId: s.sourceId,
  }));
  const backup = file.stores.find((s) => s.id === 'backup');
  const snapshotId = /^snapshots\/(SNP-\d{4})$/.exec(backup?.resource ?? '')?.[1] ?? null;
  const restoredFrom = /^Snapshot (SNP-\d{4}) was imported/.exec(file.events.findLast((e) => e.kind === 'restore')?.detail ?? '')?.[1] ?? null;
  const idHash = caseHash(file.id);

  const evidence = {
    schema: EVIDENCE_SCHEMA,
    exportedAt: new Date(exportedAt).toISOString(),
    commit: { sha: commit.sha, dirty: commit.dirty },
    source,
    case: {
      idHash,
      revision: file.revision,
      reference: file.reference,
      subject: { name: file.subject.name, id: file.subject.id },
      startedAt: file.startedAt,
      erasureRequested: file.erasureRequested,
    },
    facts: deriveFacts(events),
    reads,
    snapshot: {
      id: snapshotId !== null && SNAPSHOT.test(snapshotId) ? snapshotId : null,
      resource: backup?.resource ?? null,
      restoredFrom,
      // The S3 VersionId is server-held case state and never part of the CaseFile, so it is not exported.
      versionId: null,
    },
    events,
    limitations: [
      'Fictional data only. Every result is copied from the case file the API returned; the export makes no store read of its own.',
      'A missing, failed, pending or unrecognized read is unverified. Unverified is never a pass.',
      'The S3 VersionId of the snapshot is held by the server and is not in this file.',
      source === 'local-shell'
        ? 'Read from the local development shell, which uses in-memory test fakes. This is not evidence about AWS.'
        : 'Read through the deployed browser API.',
    ],
  };

  // The commit SHA and the case hash are validated hex values; mask them so the generic patterns
  // (40-character secret, 12-digit account ID) do not mistake them for leaks.
  const text = JSON.stringify(evidence).replaceAll(commit.sha, '<sha>').replaceAll(idHash, '<case>');
  const hits = findLeaks(text);
  if (text.includes(file.id) && file.id.length >= 8) hits.push('case id');
  if (hits.length) throw new ExportError('EVIDENCE_LEAK', `EVIDENCE_LEAK: ${[...new Set(hits)].join(', ')}`);
  return evidence;
}

/** Reads one case through `GET /cases/{id}`. Unknown or expired IDs give `CASE_NOT_FOUND`. */
export async function fetchCase(baseUrl, caseId, origin) {
  const url = new URL(`cases/${encodeURIComponent(caseId)}`, baseUrl.href.endsWith('/') ? baseUrl : new URL(`${baseUrl.href}/`));
  let res;
  try {
    res = await fetch(url, { headers: { Origin: origin, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    throw new ExportError('API_UNREACHABLE');
  }
  if (res.status === 404) throw new ExportError('CASE_NOT_FOUND');
  if (res.status !== 200) throw new ExportError('API_ERROR', `API_ERROR: ${res.status}`);
  let body;
  try {
    body = await res.json();
  } catch {
    throw new ExportError('INVALID_CASE_FILE');
  }
  if (!body || body.id !== caseId) throw new ExportError('INVALID_CASE_FILE');
  return body;
}

/** The checked-out commit and whether the working tree has uncommitted changes. */
export function gitCommit(cwd = fileURLToPath(new URL('..', import.meta.url))) {
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const status = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (!SHA.test(sha)) throw new Error('bad sha');
    return { sha, dirty: status.trim().length > 0 };
  } catch {
    throw new ExportError('GIT_COMMIT_UNKNOWN');
  }
}

/**
 * Validates the input, reads the case, builds the evidence and writes `case-<hash>.json` in `outDir`.
 * `outDir` and `commit` are set by the CLI (fixed directory, git) and by tests; never from user input.
 */
export async function exportEvidence({ caseId, apiBase, origin, outDir = EVIDENCE_DIR, commit, now = () => new Date() }) {
  assertCaseId(caseId);
  const { url, source } = parseApiBase(apiBase);
  const body = await fetchCase(url, caseId, origin);
  const evidence = buildEvidence(body, { commit: commit ?? gitCommit(), exportedAt: now().toISOString(), source });
  await mkdir(outDir, { recursive: true });
  const path = join(outDir, `case-${evidence.case.idHash}.json`);
  await writeFile(path, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  return { path, evidence };
}

async function main(argv) {
  if (argv.length !== 1) throw new ExportError('USAGE', 'USAGE: node scripts/export-evidence.mjs <caseId>');
  const { evidence } = await exportEvidence({
    caseId: argv[0],
    apiBase: process.env.API_BASE ?? 'http://127.0.0.1:8787',
    origin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
  });
  const f = evidence.facts;
  process.stdout.write(`${JSON.stringify({
    code: 'EXPORTED',
    file: `docs/evidence/case-${evidence.case.idHash}.json`,
    commit: evidence.commit.sha.slice(0, 12),
    dirty: evidence.commit.dirty,
    facts: { primaryClearBeforeRestore: f.primaryClearBeforeRestore.status, backupHeldRecord: f.backupHeldRecord.status, primaryReturnedAfterRestore: f.primaryReturnedAfterRestore.status },
  })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    // Short codes only: never a stack trace, a response body or the case ID.
    process.stderr.write(`${JSON.stringify({ code: error instanceof ExportError ? error.message : 'EXPORT_FAILED' })}\n`);
    process.exitCode = 1;
  });
}
