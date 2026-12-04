// Count total and distinct (non-duplicate) frames in a window of a recording.
// Usage: node video/scripts/measure-frames.mjs <video> <startSec> <endSec>
// Distinct frames are those that survive ffmpeg's mpdecimate filter.
import { spawnSync } from 'node:child_process';

const [file, a, b] = process.argv.slice(2);
if (!file || a === undefined || b === undefined) {
  console.error('usage: measure-frames.mjs <video> <startSec> <endSec>');
  process.exit(2);
}
const dur = Number(b) - Number(a);

function frames(vf) {
  const args = ['-hide_banner', '-nostats', '-ss', String(a), '-t', String(dur), '-i', file,
    '-vf', vf, '-fps_mode', 'passthrough', '-f', 'null', '-'];
  const r = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  const m = [...(r.stderr || '').matchAll(/frame=\s*(\d+)/g)].pop();
  return m ? Number(m[1]) : NaN;
}

// Frames whose pixels differ at all from the previous frame (exact, from framemd5).
function changedFrames() {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-v', 'error', '-ss', String(a), '-t', String(dur),
    '-i', file, '-f', 'framemd5', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const hashes = (r.stdout || '').split('\n').filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split(',')[5]?.trim());
  let changed = 0;
  hashes.forEach((h, i) => { if (i > 0 && h !== hashes[i - 1]) changed += 1; });
  return changed;
}

const total = frames('null');
const distinct = frames('mpdecimate');
const changed = changedFrames();
const round1 = (n) => Math.round(n * 10) / 10;
console.log(JSON.stringify({
  file: file.split(/[\\/]/).pop(),
  windowSec: [Number(a), Number(b)],
  totalFrames: total,
  mpdecimateFrames: distinct,
  mpdecimateFps: round1(distinct / dur),
  changedFrames: changed,
  changedFps: round1(changed / dur),
}));
