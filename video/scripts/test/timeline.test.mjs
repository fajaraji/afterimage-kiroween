// Spec 10 task 9 (VIDEO-2, VIDEO-3): scene windows from `timeline --json` match script.json.
// Run from the repository root: node --test "video/scripts/test/timeline.test.mjs"
// Task 10 adds the total-length assertion for the full cut.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const videoDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const script = JSON.parse(readFileSync(join(videoDir, 'script.json'), 'utf8'));
const cli = join(homedir(), '.kiro', 'skills', 'hyperframes', 'scripts', 'plugin-cli.mjs');
const out = execFileSync(process.execPath, [cli, 'timeline', '--json'], { cwd: videoDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const timeline = JSON.parse(out.slice(out.indexOf('{'))).timeline;
const rows = timeline.tracks.flatMap((t) => t.rows);
const near = (a, b) => Math.abs(a - b) < 0.01;

const built = script.beats.map((b) => b.id); // task 10: the full cut, all nine beats

test('every beat is mounted as scene hosts whose start and duration equal script.json', () => {
  for (const id of built) {
    const beat = script.beats.find((b) => b.id === id);
    const host = rows.find((r) => r.id === id && !r.nested);
    assert.ok(host, `scene host ${id} is missing from the timeline`);
    assert.ok(near(host.absStart, beat.start), `${id} starts at ${host.absStart}, script says ${beat.start}`);
    assert.ok(near(host.duration, beat.end - beat.start), `${id} lasts ${host.duration}, script says ${beat.end - beat.start}`);
  }
});

test('every mounted scene host matches a script beat, and the cut ends with the last beat', () => {
  const hosts = rows.filter((r) => !r.nested && r.hostRow === undefined && script.beats.some((b) => b.id === r.id));
  for (const h of hosts) {
    const beat = script.beats.find((b) => b.id === h.id);
    assert.ok(near(h.absStart, beat.start) && near(h.duration, beat.end - beat.start), `${h.id} differs from script.json`);
  }
  const lastBuilt = script.beats.find((b) => b.id === built[built.length - 1]);
  assert.ok(timeline.duration >= lastBuilt.end - 0.01);
});

test('every voice clip starts inside its own beat and ends before the beat does', () => {
  for (const id of built) {
    const beat = script.beats.find((b) => b.id === id);
    const voice = rows.filter((r) => r.kind === 'audio' && typeof r.src === 'string' && r.src.includes(`assets/voice/${id}.wav`));
    assert.ok(voice.length >= 1, `no voice clip for ${id}`);
    for (const v of voice) {
      assert.ok(v.absStart >= beat.start - 0.01 && v.absEnd <= beat.end + 0.01, `${id} voice runs ${v.absStart}-${v.absEnd}, beat ${beat.start}-${beat.end}`);
    }
  }
});

test('the full cut is at most 172 s and ends where script.json says', () => {
  const end = Math.max(...script.beats.map((b) => b.end));
  assert.ok(timeline.duration <= 172, `total ${timeline.duration} s exceeds 172 s`);
  assert.ok(near(timeline.duration, end), `timeline ends at ${timeline.duration}, script at ${end}`);
});

