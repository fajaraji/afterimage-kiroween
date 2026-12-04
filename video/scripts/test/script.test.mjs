// Spec 10, task 3: checks video/script.json and the written documents.
// Run from the repository root: node --test "video/scripts/test/script.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const videoDir = resolve(here, '..', '..');
const repoRoot = resolve(videoDir, '..');
const read = (name) => readFileSync(join(videoDir, name), 'utf8');

const script = JSON.parse(read('script.json'));
const docs = { 'script.json': read('script.json'), 'SCRIPT.md': read('SCRIPT.md'), 'SPEC.md': read('SPEC.md'), 'STORYLINES.md': read('STORYLINES.md') };

const WORDS_PER_SECOND = 2.2;
const MAX_NARRATION_WORDS = 260;
const MAX_TOTAL_SECONDS = 172;

const words = (text) => text.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t));
const normalize = (text) => words(text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ')).join(' ');
const sentences = (text) => text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
const placeholderRe = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

test('script.json has beats, claims and a placeholder registry', () => {
  assert.ok(Array.isArray(script.beats) && script.beats.length >= 8);
  assert.ok(Array.isArray(script.claims) && script.claims.length > 0);
  assert.equal(typeof script.placeholders, 'object');
  for (const beat of script.beats) {
    for (const key of ['id', 'start', 'end', 'picture', 'onScreen', 'narration', 'pronunciation', 'sources', 'claims']) {
      assert.ok(key in beat, `beat ${beat.id} lacks ${key}`);
    }
    assert.ok(beat.picture.length > 10, `beat ${beat.id} picture`);
    assert.ok(Array.isArray(beat.sources) && beat.sources.length > 0, `beat ${beat.id} needs sources`);
    assert.ok(Array.isArray(beat.pronunciation));
  }
});

test('beats are contiguous from 0 and the total is at most 172 s', () => {
  let cursor = 0;
  for (const beat of script.beats) {
    assert.equal(beat.start, cursor, `beat ${beat.id} starts at ${beat.start}, expected ${cursor}`);
    assert.ok(beat.end > beat.start, `beat ${beat.id} has no duration`);
    cursor = beat.end;
  }
  assert.ok(cursor <= MAX_TOTAL_SECONDS, `total ${cursor} s`);
  assert.ok(cursor <= 175, 'must stay under the render limit');
});

test('narration totals at most 260 words', () => {
  const total = script.beats.reduce((sum, b) => sum + words(b.narration).length, 0);
  assert.ok(total <= MAX_NARRATION_WORDS, `${total} words`);
  assert.ok(total >= 150, `${total} words is too thin to carry the story`);
});

test('each beat narration fits its window at 2.2 words per second', () => {
  for (const beat of script.beats) {
    const count = words(beat.narration).length;
    const limit = Math.floor((beat.end - beat.start) * WORDS_PER_SECOND);
    assert.ok(count <= limit, `beat ${beat.id}: ${count} words, window allows ${limit}`);
  }
});

test('on-screen lines: at most 6 words, or a verbatim line of at most 12 words over at most 2 lines', () => {
  for (const beat of script.beats) {
    assert.ok(beat.onScreen.length > 0, `beat ${beat.id} has no on-screen text`);
    for (const line of beat.onScreen) {
      assert.equal(typeof line.text, 'string');
      const n = words(line.text).length;
      const lines = line.text.split('\n').length;
      assert.ok(lines <= 2, `${beat.id}: "${line.text}" uses ${lines} lines`);
      if (line.verbatim) {
        assert.ok(typeof line.source === 'string' && line.source.length > 0, `${beat.id}: verbatim line needs a source`);
        assert.ok(n <= 12, `${beat.id}: verbatim "${line.text}" has ${n} words`);
      } else {
        assert.ok(n <= 6, `${beat.id}: "${line.text}" has ${n} words`);
      }
    }
  }
});

test('no on-screen line repeats a narration sentence word for word', () => {
  const spoken = new Set();
  for (const beat of script.beats) for (const s of sentences(beat.narration)) spoken.add(normalize(s));
  for (const beat of script.beats) {
    for (const line of beat.onScreen) {
      const whole = normalize(line.text);
      assert.ok(!spoken.has(whole), `${beat.id}: on-screen "${line.text}" repeats narration`);
      for (const s of sentences(line.text.replace(/\n/g, ' '))) {
        const n = normalize(s);
        if (words(s).length >= 3) assert.ok(!spoken.has(n), `${beat.id}: on-screen sentence "${s}" repeats narration`);
      }
    }
  }
});

test('every claim has at least one source and every beat claim exists', () => {
  const ids = new Set();
  for (const claim of script.claims) {
    assert.ok(claim.id && !ids.has(claim.id), `duplicate or missing claim id ${claim.id}`);
    ids.add(claim.id);
    assert.ok(typeof claim.text === 'string' && claim.text.length > 5);
    assert.ok(Array.isArray(claim.sources) && claim.sources.length >= 1, `claim ${claim.id} has no source`);
    for (const s of claim.sources) assert.ok(typeof s === 'string' && s.trim().length > 0);
  }
  for (const beat of script.beats) {
    for (const id of beat.claims) assert.ok(ids.has(id), `beat ${beat.id} cites unknown claim ${id}`);
  }
});

test('sources marked repo: point to files that exist', () => {
  const all = [...script.claims.flatMap((c) => c.sources), ...script.beats.flatMap((b) => b.sources), ...script.beats.flatMap((b) => b.onScreen.map((l) => l.source).filter(Boolean))];
  let checked = 0;
  for (const s of all) {
    const m = /^repo:([^\s#]+)/.exec(s);
    if (!m) continue;
    checked += 1;
    assert.ok(existsSync(join(repoRoot, m[1])), `missing repo file ${m[1]}`);
  }
  assert.ok(checked > 0);
});

test('every placeholder has a known name', () => {
  const known = new Set(Object.keys(script.placeholders));
  assert.ok(known.size > 0);
  for (const [name, def] of Object.entries(script.placeholders)) {
    assert.ok(typeof def.source === 'string' && def.source.length > 0, `placeholder ${name} needs a source`);
  }
  for (const [file, text] of Object.entries(docs)) {
    for (const m of text.matchAll(placeholderRe)) assert.ok(known.has(m[1]), `${file}: unknown placeholder ${m[1]}`);
  }
  for (const beat of script.beats) {
    assert.ok(!/\{\{/.test(beat.narration), `${beat.id}: narration must not carry placeholders (it is voiced)`);
  }
});

// The earlier frontend host is detected without writing its name here (memory afterimage-no-vercel-mentions).
const earlierHost = new RegExp(['ver', 'cel'].join(''), 'i');
const bannedTerms = [
  ['the earlier frontend host', earlierHost],
  ['GDPR', /gdpr/i],
  ['compliance', /complian(ce|t)/i],
  ['certification claim', /certif(ication|ied)\b/i],
  ['removed category plan', /franken/i],
  ['legal guarantee', /legally|guarantee[sd]? (erasure|deletion)/i],
];
const leakPatterns = [
  ['ARN', /arn:aws[a-z-]*:/i],
  ['12-digit account ID', /\b\d{12}\b/],
  ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ['22-character case ID', /\b(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{22}\b/],
  ['12-hex case hash', /\bcase-[0-9a-f]{12}\b/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['API key shape', /\bsk[_-][A-Za-z0-9]{20,}/],
];

test('banned terms are absent from the script and its documents', () => {
  for (const [file, text] of Object.entries(docs)) {
    for (const [label, re] of bannedTerms) assert.ok(!re.test(text), `${file} contains banned term: ${label}`);
  }
});

test('no case ID, ARN, account ID, email or key appears', () => {
  for (const [file, text] of Object.entries(docs)) {
    for (const [label, re] of leakPatterns) assert.ok(!re.test(text), `${file} contains a ${label}`);
  }
});

test('SCRIPT.md has an Owner approval section and a status line', () => {
  const md = docs['SCRIPT.md'];
  assert.match(md, /^## Owner approval\s*$/m);
  assert.match(md, /^Status:\s*\S+/m);
});

test('SPEC.md has the HyperFrames sections', () => {
  for (const h of ['GOAL', 'OUTPUT', 'TIME', 'LOOK', 'OBJECTS', 'MOTION', 'SHOTS', 'BANNED', 'QA']) {
    assert.match(docs['SPEC.md'], new RegExp(`^## ${h}\\b`, 'm'), `SPEC.md lacks ${h}`);
  }
  for (const v of ['#120e15', '#f7a466', '#f1e6d4', '#160f19', '-14 LUFS', '1920']) assert.ok(docs['SPEC.md'].includes(v), `SPEC.md lacks ${v}`);
});

test('STORYLINES.md lists three storylines and marks Case ER-017 as the pick', () => {
  const md = docs['STORYLINES.md'];
  assert.equal((md.match(/^## Storyline \d/gm) || []).length, 3);
  assert.match(md, /^## Storyline \d: Case ER-017.*\(PICKED\)/m);
  assert.match(md, /reconstructed/i);
});
