// Task 8 (VIDEO-8, VIDEO-10): narration and effects made with ElevenLabs.
// Audio files are gitignored; the manifest is committed. These tests fail until the
// owner-approved generation batches have run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const video = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const script = JSON.parse(readFileSync(join(video, 'script.json'), 'utf8'));
const manifestPath = join(video, 'assets', 'audio-manifest.json');
const MIN_SLACK_SECONDS = 0.5;
const MAX_EFFECTS = 6;

function loadManifest() {
  assert.ok(existsSync(manifestPath), 'video/assets/audio-manifest.json is missing; run the approved ElevenLabs batches');
  return JSON.parse(readFileSync(manifestPath, 'utf8'));
}

function listAudio(dir) {
  const root = join(video, 'assets', dir);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(wav|mp3)$/i.test(e.name))
    .map((e) => relative(video, join(root, e.name)).split('\\').join('/'));
}

const byFile = (m) => new Map(m.clips.map((c) => [c.file, c]));

test('every narration line has a file and a manifest entry', () => {
  const clips = byFile(loadManifest());
  for (const beat of script.beats) {
    const file = `assets/voice/${beat.id}.wav`;
    assert.ok(existsSync(join(video, file)), `${file} is missing`);
    const clip = clips.get(file);
    assert.ok(clip, `${file} has no manifest entry`);
    assert.equal(clip.kind, 'narration');
    assert.equal(clip.beat, beat.id);
  }
});

test('each narration clip is at least 0.5 s shorter than its beat', () => {
  const clips = byFile(loadManifest());
  for (const beat of script.beats) {
    const clip = clips.get(`assets/voice/${beat.id}.wav`);
    assert.ok(clip, `${beat.id} has no manifest entry`);
    const window = beat.end - beat.start;
    assert.ok(
      clip.durationSec <= window - MIN_SLACK_SECONDS,
      `${beat.id}: ${clip.durationSec}s does not fit ${window}s minus ${MIN_SLACK_SECONDS}s`,
    );
  }
});

test('word timings strictly increase and stay inside the clip', () => {
  const m = loadManifest();
  for (const clip of m.clips.filter((c) => c.kind === 'narration')) {
    assert.ok(clip.words?.length > 0, `${clip.file} has no word timings`);
    let prev = -Infinity;
    for (const w of clip.words) {
      assert.ok(w.end >= w.start, `${clip.file}: "${w.word}" ends before it starts`);
      assert.ok(w.start > prev, `${clip.file}: "${w.word}" start ${w.start} does not increase`);
      prev = w.start;
    }
    assert.ok(clip.words.at(-1).end <= clip.durationSec + 0.05, `${clip.file}: timings run past the clip`);
  }
});

test('every audio file on disk has a manifest entry with provenance', () => {
  const m = loadManifest();
  const clips = byFile(m);
  const files = [...listAudio('voice'), ...listAudio('sfx')];
  assert.ok(files.length > 0, 'no audio files found');
  for (const file of files) {
    const clip = clips.get(file);
    assert.ok(clip, `${file} has no manifest entry`);
    assert.equal(clip.source, 'elevenlabs');
    assert.ok(clip.model, `${file} has no model`);
    assert.ok(clip.durationSec > 0, `${file} has no duration`);
    if (clip.kind === 'narration') assert.ok(clip.voice, `${file} has no voice name`);
  }
  for (const clip of m.clips) assert.ok(existsSync(join(video, clip.file)), `${clip.file} is listed but missing`);
});

test('at most 6 effects, none of them narration', () => {
  const sfx = loadManifest().clips.filter((c) => c.kind === 'sfx');
  assert.ok(sfx.length <= MAX_EFFECTS, `${sfx.length} effects exceed ${MAX_EFFECTS}`);
  for (const clip of sfx) assert.match(clip.file, /^assets\/sfx\//);
});

test('the manifest never contains an API key', () => {
  const text = readFileSync(manifestPath, 'utf8');
  assert.doesNotMatch(text, /sk_[0-9a-f]{20,}/i);
  assert.doesNotMatch(text, /xi-api-key/i);
});
