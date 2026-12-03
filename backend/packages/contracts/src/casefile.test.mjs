import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCaseFile, isCaseFile } from '../dist/index.js';

const load = (n) => JSON.parse(readFileSync(new URL(`../../../fixtures/${n}.json`, import.meta.url), 'utf8'));
const names = ['case-start', 'case-erased', 'case-scanned', 'case-restored'];
const clone = (v) => structuredClone(v);

test('fixtures captured from startDemo and runDemo validate', () => {
  for (const n of names) {
    const r = parseCaseFile(load(n));
    assert.equal(r.ok, true, `${n}: ${r.ok ? '' : r.errors.join('; ')}`);
  }
  assert.equal(load('case-restored').stores.find((s) => s.id === 'primary').finding, 'returned');
});

test('rejects wrong store IDs and wrong store count', () => {
  const f = load('case-scanned');
  const a = clone(f); a.stores[2].id = 'exports';
  assert.equal(parseCaseFile(a).ok, false);
  const b = clone(f); b.stores[1].id = 'primary';
  assert.equal(parseCaseFile(b).ok, false);
  const c = clone(f); c.stores.pop();
  assert.equal(parseCaseFile(c).ok, false);
  const d = clone(f); d.events[0].store = 'arn:aws:s3:::x';
  assert.equal(parseCaseFile(d).ok, false);
});

test('rejects missing fields and non-objects', () => {
  for (const k of ['version', 'id', 'revision', 'reference', 'subject', 'startedAt', 'erasureRequested', 'stores', 'events']) {
    const f = load('case-start'); delete f[k];
    assert.equal(parseCaseFile(f).ok, false, k);
  }
  const s = load('case-start'); delete s.stores[0].pendingCheck;
  assert.equal(parseCaseFile(s).ok, false);
  for (const bad of [null, [], 'x', 1]) assert.equal(isCaseFile(bad), false);
});

test('rejects bad finding states and null checkedAt on a read finding', () => {
  const a = load('case-scanned'); a.stores[0].finding = 'PASS';
  assert.equal(parseCaseFile(a).ok, false);
  const b = load('case-scanned'); b.stores[0].checkedAt = null;
  assert.equal(parseCaseFile(b).ok, false, 'clear/found requires checkedAt');
  const c = load('case-start'); c.stores[0].checkedAt = 'yesterday';
  assert.equal(parseCaseFile(c).ok, false);
});

test('rejects unsupported event kinds, empty events and unknown fields', () => {
  const a = load('case-start'); a.events[0].kind = 'delete-everything';
  assert.equal(parseCaseFile(a).ok, false);
  const b = load('case-start'); b.events = [];
  assert.equal(parseCaseFile(b).ok, false);
  const c = load('case-start'); c.tableArn = 'arn:aws:dynamodb:::table/x';
  assert.equal(parseCaseFile(c).ok, false);
  const d = load('case-start'); d.version = 2;
  assert.equal(parseCaseFile(d).ok, false);
});
