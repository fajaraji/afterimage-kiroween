// Spec 10 task 12 (VIDEO-11, VIDEO-12): YOUTUBE.md has a short title, the required links and credits,
// valid chapters taken from script.json, and no banned terms.
// Run from the repository root: node --test "video/scripts/test/youtube.test.mjs"
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
const videoDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const text = readFileSync(join(videoDir, 'YOUTUBE.md'), 'utf8').replace(/\r\n/g, '\n');
const script = JSON.parse(readFileSync(join(videoDir, 'script.json'), 'utf8'));
const section = (name) => {
  const m = new RegExp(`^## ${name}\\n+\`\`\`\\n([\\s\\S]*?)\\n\`\`\``, 'm').exec(text);
  assert.ok(m, `YOUTUBE.md needs a "## ${name}" section with a fenced block`);
  return m[1];
};
const title = section('Title');
const description = section('Description');

test('title is at most 100 characters', () => {
  assert.ok(title.length > 0 && title.length <= 100 && !title.includes('\n'), `title length ${title.length}`);
});

test('description has the links, the fictional-data line and a Kiro summary', () => {
  assert.match(description, /https:\/\/d3gqz5mr2cdh01\.cloudfront\.net/);
  assert.match(description, /github\.com\/fajaraji\/afterimage-kiroween/);
  assert.match(description, /fictional data only/i);
  assert.match(description, /Kiro/);
});

test('credits name every required source and licence', () => {
  assert.match(description, /ElevenLabs/);
  assert.match(description, /Copyright © 2001-2024 Contributors to the Freedoom project/);
  assert.match(description, /BSD-3/);
  assert.match(description, /laleksic/);
  assert.match(description, /CC0/);
  assert.match(description, /DM Sans/);
  assert.match(description, /Germania One/);
  assert.match(description, /SIL OFL/);
  assert.match(description, /HyperFrames/);
});

test('chapters start at 0:00, there are at least 3, each lasts at least 10 s, and they match script.json', () => {
  const lines = description.split('\n').filter((l) => /^\d+:\d\d /.test(l));
  assert.ok(lines.length >= 3, 'at least 3 chapters');
  assert.ok(lines[0].startsWith('0:00 '), 'first chapter at 0:00');
  const starts = lines.map((l) => { const [m, s] = l.split(' ')[0].split(':').map(Number); return m * 60 + s; });
  const beatStarts = new Set(script.beats.map((b) => b.start));
  const end = Math.max(...script.beats.map((b) => b.end));
  starts.forEach((s, i) => {
    assert.ok(beatStarts.has(s), `chapter at ${s} s does not match a beat start`);
    const next = i + 1 < starts.length ? starts[i + 1] : end;
    assert.ok(next - s >= 10, `chapter at ${s} s is shorter than 10 s`);
    if (i) assert.ok(s > starts[i - 1], 'chapters in order');
  });
});

// The earlier frontend host is detected without writing its name here (memory afterimage-no-vercel-mentions).
const earlierHost = new RegExp(['ver', 'cel'].join(''), 'i');
test('banned terms are absent', () => {
  for (const [label, re] of [
    ['the earlier frontend host', earlierHost],
    ['GDPR', /gdpr/i],
    ['compliance', /complian(ce|t)/i],
    ['certification claim', /certif(ication|ied)\b/i],
    ['removed category plan', /franken/i],
    ['legal guarantee', /legally|guarantee[sd]? (erasure|deletion)/i],
  ]) assert.ok(!re.test(text), `YOUTUBE.md contains banned term: ${label}`);
});
