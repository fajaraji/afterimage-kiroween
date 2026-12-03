// HTTP-level check of the local API using the frontend's own validator (lib/case.ts).
// Usage (from backend/): node --experimental-strip-types scripts/local-frontend-check.mjs
// Env: API_BASE (default http://127.0.0.1:8787), WEB_ORIGIN (default http://localhost:3000). Fictional data only.
import { isCaseFile } from '../../lib/case.ts';
import { randomUUID } from 'node:crypto';

const base = (process.env.API_BASE ?? 'http://127.0.0.1:8787').replace(/\/+$/, '');
const origin = process.env.WEB_ORIGIN ?? 'http://localhost:3000';
let failed = 0;
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' ' + detail : '')); if (!ok) failed++; };

async function call(path, method, body, headers = {}) {
  const res = await fetch(base + path, {
    method, headers: { Origin: origin, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = undefined; }
  return { res, json };
}
const cors = ({ res }, label) => {
  check(label + ' exact origin', res.headers.get('access-control-allow-origin') === origin);
  check(label + ' allow-credentials true', res.headers.get('access-control-allow-credentials') === 'true');
  check(label + ' no set-cookie', !res.headers.has('set-cookie'));
};
const find = (file, id) => file.stores.find(s => s.id === id)?.finding;

const pre = await fetch(base + '/cases', { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
check('preflight 204', pre.status === 204, String(pre.status));
check('preflight exact origin', pre.headers.get('access-control-allow-origin') === origin);
const bad = await fetch(base + '/cases', { method: 'POST', headers: { Origin: 'http://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
check('other origin not echoed', bad.headers.get('access-control-allow-origin') !== 'http://evil.example');

const created = await call('/cases', 'POST', {});
cors(created, 'create');
check('create 201 and isCaseFile', created.res.status === 201 && isCaseFile(created.json));
let file = created.json;

async function cmd(command) {
  const r = await call('/cases/' + encodeURIComponent(file.id) + '/commands', 'POST', { commandId: randomUUID(), expectedRevision: file.revision, command });
  cors(r, command.type);
  check(command.type + ' 200 and isCaseFile', r.res.status === 200 && isCaseFile(r.json), String(r.res.status));
  const prev = file; file = r.json;
  check(command.type + ' revision advanced', file.revision > prev.revision);
  return prev;
}
await cmd({ type: 'erase-primary' });
// Contract: erase sets pendingCheck; primary stays unverified until a read.
check('primary pending, not clear, after erase', file.stores.find(s => s.id === 'primary')?.pendingCheck === true && find(file, 'primary') !== 'clear', find(file, 'primary'));
await cmd({ type: 'scan' });
check('primary clear after scan', find(file, 'primary') === 'clear', find(file, 'primary'));
check('backup found after scan', find(file, 'backup') === 'found', find(file, 'backup'));
const stale = file;
await cmd({ type: 'restore' });
check('primary returned after restore', find(file, 'primary') === 'returned', find(file, 'primary'));
console.log('findings', JSON.stringify(Object.fromEntries(file.stores.map(s => [s.id, s.finding]))));

const staleRes = await call('/cases/' + encodeURIComponent(file.id) + '/commands', 'POST', { commandId: randomUUID(), expectedRevision: stale.revision, command: { type: 'scan' } });
check('stale expectedRevision 409', staleRes.res.status === 409, String(staleRes.res.status));
const get = await call('/cases/' + encodeURIComponent(file.id), 'GET');
cors(get, 'get');
check('GET returns same revision', isCaseFile(get.json) && get.json.revision === file.revision);
const missing = await call('/cases/doesnotexist', 'GET');
check('unknown id 404', missing.res.status === 404, String(missing.res.status));

console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
process.exitCode = failed ? 1 : 0;
