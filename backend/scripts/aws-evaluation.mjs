// HTTP part of the evaluation of a deployed case API (spec 06 task 9). Direct store reads are separate
// AWS CLI commands; this script sends only HTTP requests to the API and reads no store.
// Usage (from backend/): node --experimental-strip-types scripts/aws-evaluation.mjs <step> [args]
// Env (all required except EVAL_STATE): API_BASE (base URL of the API), WEB_ORIGIN (the one allowed
// frontend origin), EVAL_STATE (state file; default afterimage-aws-evaluation.json in the OS temp folder).
//
// The state file holds full case IDs, which are the access credential (ADR-0008), so it must be outside
// the repository; `forget` deletes it. Output names a case only by the first 6 characters of its ID and
// by the 12-hex SHA-256 prefix the Lambda logs use. Every case response is checked with the frontend's
// own validator (`isCaseFile` in lib/case.ts), and every response for the exact origin, credentials
// header and the absence of Set-Cookie. Fictional data only.
//
// Steps:
//   create <label>                     POST /cases
//   get <label>                        GET /cases/{id}
//   cmd <label> <type> [store]         POST a new command at the case's current revision
//   replay <label> [index]             resend a sent envelope unchanged (default: the last one)
//   stale <label> <type> [store]       new commandId with expectedRevision one below the current one
//   reuse <label> <type> [store]       the last commandId with a different command
//   isolation <labelA> <labelB>        GET both; send A's first envelope to B's URL
//   unknown                            random and malformed IDs on GET and commands
//   cors                               preflights and a foreign origin
//   oversize                           bodies over 16 KiB
//   throttle <n>                       n (at most 60) GETs of random unknown IDs sent at once
//   forget                             delete the state file
import { isCaseFile, STORE_IDS } from '../../lib/case.ts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BODY = 16 * 1024;
const TYPES = ['erase-primary', 'scan', 'restore', 'erase-copy', 'inspect'];

const fail = (msg) => { console.error('ERROR ' + msg); process.exit(2); };
const base = (process.env.API_BASE ?? '').replace(/\/+$/, '');
const origin = process.env.WEB_ORIGIN ?? '';
if (!/^https?:\/\/[^/]+$/.test(base)) fail('API_BASE must be set to the API base URL (scheme and host)');
if (!/^https?:\/\/[^/]+$/.test(origin)) fail('WEB_ORIGIN must be set to one exact origin');

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const statePath = resolve(process.env.EVAL_STATE ?? join(tmpdir(), 'afterimage-aws-evaluation.json'));
const inside = relative(repo, statePath);
if (!inside.startsWith('..') && !isAbsolute(inside)) fail('EVAL_STATE must be outside the repository (it holds case IDs)');

const load = () => (existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { cases: {} });
const store = (state) => { writeFileSync(statePath + '.tmp', JSON.stringify(state)); renameSync(statePath + '.tmp', statePath); };

let failed = 0;
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' ' + detail : '')); if (!ok) failed++; };
const short = (id) => id.slice(0, 6);
const hash12 = (id) => createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 12);
const tag = (id) => `case=${short(id)}… hash=${hash12(id)}`;
/** A random ID of the shape the API generates (22 base64url characters), unknown to the server. */
const randomId = () => randomBytes(16).toString('base64url');

async function call(path, method, { body, raw, headers = {} } = {}) {
  const text = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  const started = performance.now();
  const res = await fetch(base + path, {
    method,
    headers: { ...(origin ? { Origin: origin } : {}), ...(text === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: text,
  });
  const out = await res.text();
  const ms = Math.round(performance.now() - started);
  let json; try { json = JSON.parse(out); } catch { json = undefined; }
  return { res, json, text: out, ms };
}

/** Checks every answer: exact origin, credentials, no cookie, no account or ARN text. */
function common(r, label, expectOrigin = origin) {
  const h = r.res.headers;
  if (expectOrigin) {
    check(`${label} allow-origin exact`, h.get('access-control-allow-origin') === expectOrigin, String(h.get('access-control-allow-origin')));
    check(`${label} allow-credentials true`, h.get('access-control-allow-credentials') === 'true');
  }
  check(`${label} no set-cookie`, !h.has('set-cookie'));
  check(`${label} no ARN or 12-digit number in body`, !/arn:aws|\d{12}/.test(r.text));
}

const findings = (file) =>
  file.stores.map((s) => `${s.id}=${s.finding}${s.pendingCheck ? '*pending' : ''}${s.checkedAt ? ' read ' + s.checkedAt : ''}${s.sourceId ? ' src=' + s.sourceId : ''}`).join(' | ');
const eventText = (e) => `${e.seq}:${e.kind}${e.store ? ':' + e.store : ''} at ${e.at}`;

function summary(file, previous) {
  const fresh = previous ? file.events.slice(previous.events.length) : file.events;
  console.log(`  ${tag(file.id)} rev=${file.revision} erasureRequested=${file.erasureRequested} events=${file.events.length}`);
  console.log(`  new events: ${fresh.map(eventText).join(', ') || '(none)'}`);
  console.log(`  findings: ${findings(file)}`);
}

/** Validates a case answer and the invariants the contract asks for. */
function validCase(r, label, expectedId) {
  check(`${label} isCaseFile`, isCaseFile(r.json));
  if (!isCaseFile(r.json)) return false;
  const file = r.json;
  if (expectedId) check(`${label} id matches the case`, file.id === expectedId);
  const seqs = file.events.map((e) => e.seq);
  check(`${label} event seq unique and increasing`, seqs.every((s, i) => i === 0 || s > seqs[i - 1]));
  check(`${label} timestamps ISO 8601 UTC`, file.events.every((e) => /Z$/.test(e.at)) && file.stores.every((s) => s.checkedAt === null || /Z$/.test(s.checkedAt)));
  check(`${label} stores in contract order`, file.stores.map((s) => s.id).join() === STORE_IDS.join());
  return true;
}

const status = (r) => `status=${r.res.status}${r.json && typeof r.json.code === 'string' ? ' code=' + r.json.code : ''} ms=${r.ms}`;

function parseCommand(args) {
  const [type, storeId] = args;
  if (!TYPES.includes(type)) fail('command type must be one of ' + TYPES.join(', '));
  if (type === 'erase-copy' || type === 'inspect') {
    if (!STORE_IDS.includes(storeId)) fail('store must be one of ' + STORE_IDS.join(', '));
    return { type, store: storeId };
  }
  return { type };
}

function caseOf(state, label) {
  const c = state.cases[label];
  if (!c) fail(`no case with label ${label} in the state file`);
  return c;
}

async function send(c, envelope, label) {
  const r = await call(`/cases/${encodeURIComponent(c.id)}/commands`, 'POST', { body: envelope });
  console.log(`${label}: ${status(r)} commandId=${envelope.commandId.slice(0, 8)}… expectedRevision=${envelope.expectedRevision} command=${JSON.stringify(envelope.command)}`);
  common(r, label);
  return r;
}

const [step, ...args] = process.argv.slice(2);
const state = load();

switch (step) {
  case 'create': {
    const [label] = args;
    if (!label) fail('create needs a label');
    if (state.cases[label]) fail(`label ${label} is already used`);
    const r = await call('/cases', 'POST', { body: {} });
    console.log(`create ${label}: ${status(r)} at=${new Date().toISOString()}`);
    common(r, 'create');
    check('create 201', r.res.status === 201);
    if (r.res.status === 201 && validCase(r, 'create')) {
      const file = r.json;
      check('create revision 0, all unchecked, one opened event', file.revision === 0 && file.stores.every((s) => s.finding === 'unchecked' && !s.pendingCheck && s.checkedAt === null) && file.events.length === 1 && file.events[0].kind === 'opened');
      summary(file);
      state.cases[label] = { id: file.id, file, sent: [] };
      store(state);
    }
    break;
  }
  case 'get': {
    const c = caseOf(state, args[0]);
    const r = await call(`/cases/${encodeURIComponent(c.id)}`, 'GET');
    console.log(`get ${args[0]}: ${status(r)}`);
    common(r, 'get');
    if (r.res.status === 200 && validCase(r, 'get', c.id)) {
      check('get revision equals the last saved answer', r.json.revision === c.file.revision, `server=${r.json.revision} local=${c.file.revision}`);
      check('get events equal the last saved answer', JSON.stringify(r.json.events) === JSON.stringify(c.file.events));
      summary(r.json, c.file);
      c.file = r.json;
      store(state);
    }
    break;
  }
  case 'cmd': {
    const [label, ...rest] = args;
    const c = caseOf(state, label);
    const envelope = { commandId: randomUUID(), expectedRevision: c.file.revision, command: parseCommand(rest) };
    const r = await send(c, envelope, `cmd ${label} ${envelope.command.type}${envelope.command.store ? ' ' + envelope.command.store : ''}`);
    c.sent.push(envelope);
    if (r.res.status === 200 && validCase(r, 'cmd', c.id)) {
      const prev = c.file;
      check('cmd revision +1', r.json.revision === prev.revision + 1, `${prev.revision} -> ${r.json.revision}`);
      check('cmd keeps earlier events', JSON.stringify(r.json.events.slice(0, prev.events.length)) === JSON.stringify(prev.events));
      summary(r.json, prev);
      c.file = r.json;
    }
    store(state);
    break;
  }
  case 'replay': {
    const [label, index] = args;
    const c = caseOf(state, label);
    const i = index === undefined ? c.sent.length - 1 : Number(index);
    const envelope = c.sent[i];
    if (!envelope) fail('no such sent envelope');
    const r = await send(c, envelope, `replay ${label} #${i}`);
    if (r.res.status === 200 && validCase(r, 'replay', c.id)) {
      check('replay revision not above the current one', r.json.revision <= c.file.revision, `answer=${r.json.revision} current=${c.file.revision}`);
      check('replay adds no event to the current case', r.json.events.length <= c.file.events.length);
      summary(r.json);
    }
    break;
  }
  case 'stale': {
    const [label, ...rest] = args;
    const c = caseOf(state, label);
    if (c.file.revision < 1) fail('stale needs a case at revision 1 or later');
    const envelope = { commandId: randomUUID(), expectedRevision: c.file.revision - 1, command: parseCommand(rest) };
    const r = await send(c, envelope, `stale ${label}`);
    check('stale answers 409 STALE_REVISION', r.res.status === 409 && r.json?.code === 'STALE_REVISION');
    break;
  }
  case 'reuse': {
    const [label, ...rest] = args;
    const c = caseOf(state, label);
    const last = c.sent.at(-1);
    if (!last) fail('reuse needs an earlier command');
    const envelope = { commandId: last.commandId, expectedRevision: c.file.revision, command: parseCommand(rest) };
    if (JSON.stringify([envelope.expectedRevision, envelope.command]) === JSON.stringify([last.expectedRevision, last.command])) fail('reuse needs a different command');
    const r = await send(c, envelope, `reuse ${label}`);
    check('reuse answers 409 COMMAND_ID_REUSED', r.res.status === 409 && r.json?.code === 'COMMAND_ID_REUSED');
    break;
  }
  case 'isolation': {
    const [la, lb] = args;
    const a = caseOf(state, la);
    const b = caseOf(state, lb);
    check('two cases have different IDs', a.id !== b.id);
    const ra = await call(`/cases/${encodeURIComponent(a.id)}`, 'GET');
    const rb = await call(`/cases/${encodeURIComponent(b.id)}`, 'GET');
    console.log(`get ${la}: ${status(ra)}; get ${lb}: ${status(rb)}`);
    common(ra, `get ${la}`);
    common(rb, `get ${lb}`);
    if (validCase(ra, `get ${la}`, a.id) && validCase(rb, `get ${lb}`, b.id)) {
      check(`${lb} answer never contains ${la}'s ID`, !rb.text.includes(a.id));
      check(`${la} answer never contains ${lb}'s ID`, !ra.text.includes(b.id));
      summary(ra.json);
      summary(rb.json);
      const first = a.sent[0];
      if (first && first.expectedRevision !== rb.json.revision) {
        const r = await send(b, first, `${la}'s first envelope sent to ${lb}`);
        check(`${la}'s envelope on ${lb} is not answered with ${la}'s data`, r.res.status !== 200 && !r.text.includes(a.id), status(r));
        const after = await call(`/cases/${encodeURIComponent(b.id)}`, 'GET');
        check(`${lb} unchanged afterwards`, isCaseFile(after.json) && after.json.revision === rb.json.revision && after.json.events.length === rb.json.events.length, `rev=${after.json?.revision}`);
      } else {
        console.log(`skip cross-envelope check: ${la} has no first envelope at a revision other than ${lb}'s`);
      }
    }
    break;
  }
  case 'unknown': {
    const id = randomId();
    const env = { commandId: randomUUID(), expectedRevision: 0, command: { type: 'scan' } };
    for (const [name, path] of [['random id', id], ['short id', 'abc'], ['long id', 'a'.repeat(70)], ['bad characters', encodeURIComponent('ab.cd*ef!gh(ij)kl~mn+op')]]) {
      const g = await call(`/cases/${path}`, 'GET');
      console.log(`GET ${name}: ${status(g)}`);
      common(g, `GET ${name}`);
      check(`GET ${name} 404 CASE_NOT_FOUND`, g.res.status === 404 && g.json?.code === 'CASE_NOT_FOUND');
      const p = await call(`/cases/${path}/commands`, 'POST', { body: env });
      console.log(`POST commands ${name}: ${status(p)}`);
      common(p, `POST commands ${name}`);
      check(`POST commands ${name} 404 CASE_NOT_FOUND`, p.res.status === 404 && p.json?.code === 'CASE_NOT_FOUND');
    }
    break;
  }
  case 'cors': {
    const id = randomId();
    for (const [path, method] of [['/cases', 'POST'], [`/cases/${id}`, 'GET'], [`/cases/${id}/commands`, 'POST']]) {
      const r = await call(path, 'OPTIONS', { headers: { 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': 'content-type' } });
      const h = r.res.headers;
      console.log(`preflight ${method} ${path.replace(id, '{random}')}: status=${r.res.status} allow-origin=${h.get('access-control-allow-origin')} allow-credentials=${h.get('access-control-allow-credentials')} allow-methods=${h.get('access-control-allow-methods')} allow-headers=${h.get('access-control-allow-headers')} max-age=${h.get('access-control-max-age')}`);
      common(r, `preflight ${method}`);
      check(`preflight ${method} 204`, r.res.status === 204);
      const methods = (h.get('access-control-allow-methods') ?? '').split(',').map((m) => m.trim().toUpperCase());
      check(`preflight ${method} allows GET, POST, OPTIONS`, ['GET', 'POST', 'OPTIONS'].every((m) => methods.includes(m)) || methods.includes(method));
      check(`preflight ${method} allows content-type`, (h.get('access-control-allow-headers') ?? '').toLowerCase().includes('content-type'));
    }
    const foreign = 'https://foreign.example';
    const fp = await call('/cases', 'OPTIONS', { headers: { Origin: foreign, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
    console.log(`preflight from foreign origin: status=${fp.res.status} allow-origin=${fp.res.headers.get('access-control-allow-origin')}`);
    check('foreign preflight not echoed', fp.res.headers.get('access-control-allow-origin') !== foreign && fp.res.headers.get('access-control-allow-origin') !== '*');
    common(fp, 'foreign preflight', '');
    const fc = await call('/cases', 'POST', { body: {}, headers: { Origin: foreign } });
    console.log(`POST /cases from foreign origin: ${status(fc)} allow-origin=${fc.res.headers.get('access-control-allow-origin')}`);
    check('foreign POST /cases refused, no case', fc.res.status === 403 && fc.json?.code === 'ORIGIN_NOT_ALLOWED');
    check('foreign POST /cases not echoed', fc.res.headers.get('access-control-allow-origin') !== foreign && fc.res.headers.get('access-control-allow-origin') !== '*');
    common(fc, 'foreign POST', '');
    const fg = await call(`/cases/${id}`, 'GET', { headers: { Origin: foreign } });
    console.log(`GET /cases/{random} from foreign origin: ${status(fg)} allow-origin=${fg.res.headers.get('access-control-allow-origin')}`);
    check('foreign GET not echoed', fg.res.headers.get('access-control-allow-origin') !== foreign && fg.res.headers.get('access-control-allow-origin') !== '*');
    common(fg, 'foreign GET', '');
    break;
  }
  case 'oversize': {
    const raw = JSON.stringify({ pad: 'x'.repeat(MAX_BODY + 64) });
    const c = await call('/cases', 'POST', { raw });
    console.log(`POST /cases with ${Buffer.byteLength(raw)} bytes: ${status(c)}`);
    common(c, 'oversize create');
    check('oversize create 413 BODY_TOO_LARGE', c.res.status === 413 && c.json?.code === 'BODY_TOO_LARGE');
    const p = await call(`/cases/${randomId()}/commands`, 'POST', { raw });
    console.log(`POST commands with ${Buffer.byteLength(raw)} bytes: ${status(p)}`);
    common(p, 'oversize command');
    check('oversize command 413 BODY_TOO_LARGE', p.res.status === 413 && p.json?.code === 'BODY_TOO_LARGE');
    break;
  }
  case 'throttle': {
    const n = Number(args[0]);
    if (!Number.isSafeInteger(n) || n < 1 || n > 60) fail('throttle needs a count from 1 to 60');
    const started = new Date().toISOString();
    const results = await Promise.all(Array.from({ length: n }, () => call(`/cases/${randomId()}`, 'GET').catch((e) => ({ error: e?.name ?? 'Error' }))));
    const tally = {};
    let cookies = 0;
    let cors429 = 0;
    for (const r of results) {
      const key = r.error ? `network:${r.error}` : `${r.res.status}${r.json?.code ? ':' + r.json.code : r.json?.message ? ':' + r.json.message : ''}`;
      tally[key] = (tally[key] ?? 0) + 1;
      if (!r.error && r.res.headers.has('set-cookie')) cookies++;
      if (!r.error && r.res.status === 429 && r.res.headers.get('access-control-allow-origin') === origin) cors429++;
    }
    const ms = results.filter((r) => !r.error).map((r) => r.ms).sort((x, y) => x - y);
    console.log(`throttle probe: ${n} GETs sent at once from ${started}; statuses ${JSON.stringify(tally)}; ms min=${ms[0]} median=${ms[Math.floor(ms.length / 2)]} max=${ms.at(-1)}; 429 with exact allow-origin=${cors429}`);
    check('throttle probe no set-cookie', cookies === 0);
    break;
  }
  case 'forget': {
    rmSync(statePath, { force: true });
    console.log('state file deleted');
    break;
  }
  default:
    fail('unknown step; see the header of this file');
}

console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exitCode = failed ? 1 : 0;
