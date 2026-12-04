// Spec 10 task 12 (VIDEO-1, VIDEO-10): the rendered MP4 is under 175 s, 1920x1080, 30 fps, has audio,
// and its measured loudness is in range (about -14 LUFS, true peak at or below -1 dBTP).
// Needs video/renders/afterimage-demo.mp4 and video/renders/afterimage-demo.audio.json (hyperframes audio --json).
// Run from the repository root: node --test "video/scripts/test/render.test.mjs"
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
const videoDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const mp4 = join(videoDir, 'renders', 'afterimage-demo.mp4');
const measured = join(videoDir, 'renders', 'afterimage-demo.audio.json');

test('the render and its loudness measurement exist', () => {
  assert.ok(existsSync(mp4), 'render video/renders/afterimage-demo.mp4 first');
  assert.ok(existsSync(measured), 'save the audio --json output next to the render');
});

const probe = () => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', mp4], { encoding: 'utf8' }));

test('duration is under 175 s, size 1920x1080, 30 fps, with an audio stream', () => {
  const p = probe();
  const v = p.streams.find((s) => s.codec_type === 'video');
  const a = p.streams.find((s) => s.codec_type === 'audio');
  assert.ok(v && a, 'needs a video and an audio stream');
  assert.equal(v.width, 1920);
  assert.equal(v.height, 1080);
  const [n, d] = v.r_frame_rate.split('/').map(Number);
  assert.equal(n / d, 30);
  const dur = Number(p.format.duration);
  assert.ok(dur > 150 && dur < 175, `duration ${dur}`);
});

// Find numeric values by key name anywhere in the JSON, so a small change of the CLI layout does not break the test.
const collect = (node, re, out = []) => {
  if (Array.isArray(node)) node.forEach((x) => collect(x, re, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'number' && re.test(k)) out.push([k, v]);
      else collect(v, re, out);
    }
  }
  return out;
};

test('loudness is about -14 LUFS integrated and true peak is at or below -1 dBTP', () => {
  const json = JSON.parse(readFileSync(measured, 'utf8'));
  const lufs = collect(json, /integrated|lufs/i).filter(([, v]) => v < 0);
  const peak = collect(json, /true.?peak|truepeak|dbtp/i);
  assert.ok(lufs.length, 'no integrated loudness in the measurement');
  assert.ok(peak.length, 'no true peak in the measurement');
  const l = lufs[0][1];
  assert.ok(l >= -16 && l <= -12, `integrated loudness ${l} LUFS`);
  assert.ok(peak[0][1] <= -1, `true peak ${peak[0][1]} dBTP`);
});
