// Spec 10 task 10 (VIDEO-11): writes video/captions.en.srt from script.json and the placed word timings.
// The caption text is the script narration, word for word. Run from the repository root: node video/scripts/make-srt.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { placeWords } from './placement.mjs';

const MAX_LINE = 42;
const videoDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Two lines of at most 42 characters, split where the longer line is shortest. Returns null if it cannot fit.
export function wrap(words) {
  const text = words.join(' ');
  if (text.length <= MAX_LINE) return [text];
  let best = null;
  for (let i = 1; i < words.length; i += 1) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    if (a.length > MAX_LINE || b.length > MAX_LINE) continue;
    const score = Math.max(a.length, b.length);
    if (!best || score < best.score) best = { score, lines: [a, b] };
  }
  return best ? best.lines : null;
}

export function buildCues(script, manifest) {
  const placed = placeWords(script, manifest);
  const cues = [];
  let cur = [];
  const flush = () => {
    if (!cur.length) return;
    cues.push({ words: cur.map((w) => w.text), start: cur[0].start, end: cur[cur.length - 1].end, beat: cur[0].beat });
    cur = [];
  };
  for (const w of placed) {
    if (cur.length && (cur[0].beat !== w.beat || !wrap([...cur.map((c) => c.text), w.text]))) flush();
    cur.push(w);
    const len = cur.map((c) => c.text).join(' ').length;
    if (/[.?!]$/.test(w.text) || (/,$/.test(w.text) && len >= 28)) flush();
  }
  flush();
  // Hold each cue 0.15 s past its last word, never into the next cue.
  return cues.map((c, i) => ({
    ...c,
    end: Math.round(Math.min(c.end + 0.15, cues[i + 1] ? cues[i + 1].start - 0.02 : Infinity) * 1000) / 1000,
    lines: wrap(c.words),
  }));
}

const ts = (s) => {
  const ms = Math.round(s * 1000);
  const p = (n, w) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000), 2)}:${p(Math.floor(ms / 60000) % 60, 2)}:${p(Math.floor(ms / 1000) % 60, 2)},${p(ms % 1000, 3)}`;
};

export function renderSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.lines.join('\n')}\n`).join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const script = JSON.parse(readFileSync(join(videoDir, 'script.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(join(videoDir, 'assets', 'audio-manifest.json'), 'utf8'));
  const cues = buildCues(script, manifest);
  writeFileSync(join(videoDir, 'captions.en.srt'), renderSrt(cues));
  console.log(`wrote ${cues.length} cues, last ends ${cues[cues.length - 1].end}s`);
}
