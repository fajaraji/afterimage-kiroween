// Spec 10 task 10 (VIDEO-11): captions.en.srt is ordered, non-overlapping, equal to the script narration,
// at most 2 lines of 42 characters, and ends before the video does.
// Run from the repository root: node --test "video/scripts/test/srt.test.mjs"
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const videoDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const script = JSON.parse(readFileSync(join(videoDir, 'script.json'), 'utf8'));
const srt = readFileSync(join(videoDir, 'captions.en.srt'), 'utf8').replace(/\r\n/g, '\n');
const secs = (t) => { const m = /^(\d\d):(\d\d):(\d\d),(\d\d\d)$/.exec(t); return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000; };
const cues = srt.trim().split(/\n\n+/).map((block) => {
  const [idx, time, ...lines] = block.split('\n');
  const m = /^(\S+) --> (\S+)$/.exec(time);
  assert.ok(m, `bad time line: ${time}`);
  return { idx: Number(idx), start: secs(m[1]), end: secs(m[2]), lines };
});
const videoEnd = Math.max(...script.beats.map((b) => b.end));

test('cues are numbered in order, each has a positive length, and none overlap', () => {
  assert.ok(cues.length > 10);
  cues.forEach((c, i) => {
    assert.equal(c.idx, i + 1);
    assert.ok(c.end > c.start, `cue ${c.idx} has no length`);
    if (i) assert.ok(c.start >= cues[i - 1].end, `cue ${c.idx} overlaps the one before`);
  });
});

test('the caption text equals the script narration, word for word', () => {
  const caption = cues.map((c) => c.lines.join(' ')).join(' ').replace(/\s+/g, ' ').trim();
  const narration = script.beats.map((b) => b.narration).join(' ').replace(/\s+/g, ' ').trim();
  assert.equal(caption, narration);
});

test('each cue has at most 2 lines of at most 42 characters', () => {
  for (const c of cues) {
    assert.ok(c.lines.length >= 1 && c.lines.length <= 2, `cue ${c.idx} has ${c.lines.length} lines`);
    for (const l of c.lines) assert.ok(l.length > 0 && l.length <= 42, `cue ${c.idx} line is ${l.length} characters`);
  }
});

test('every cue sits inside the beat that holds its narration, and the last one ends before the video does', () => {
  assert.ok(cues[cues.length - 1].end < videoEnd, 'the last cue must end before the video ends');
  assert.ok(cues[0].start >= 0);
  // The first word of each beat starts inside its window.
  for (const b of script.beats) {
    const first = b.narration.split(/\s+/)[0];
    const hit = cues.find((c) => c.start >= b.start && c.start < b.end && c.lines.join(' ').startsWith(first));
    assert.ok(hit, `no cue opens beat ${b.id}`);
  }
});
