// ElevenLabs narration and effects for the demo video (spec 10, task 8).
// Local video tool only. Never imported by the app. No dependencies beyond node and ffmpeg.
// The API key comes from ELEVENLABS_API_KEY (environment or the root .env) and is never printed.
//
// Usage (run from the repository root):
//   node video/scripts/elevenlabs.mjs plan
//   node video/scripts/elevenlabs.mjs voices [--search=text]
//   node video/scripts/elevenlabs.mjs candidates --voices=ID1,ID2,ID3      (hook line, 3 voices)
//   node video/scripts/elevenlabs.mjs narration --voice=ID [--beats=hook,scan] [--respell=Kiro,DynamoDB]
//   node video/scripts/elevenlabs.mjs sfx [--only=whoosh-a,low-bell]
//   node video/scripts/elevenlabs.mjs manifest
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'https://api.elevenlabs.io';
const video = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(video, '..');
const dirs = {
  voice: join(video, 'assets', 'voice'),
  candidates: join(video, 'assets', 'voice-candidates'),
  sfx: join(video, 'assets', 'sfx'),
};
const manifestPath = join(video, 'assets', 'audio-manifest.json');

export const TTS_MODEL = 'eleven_multilingual_v2';
export const SFX_MODEL = 'eleven_text_to_sound_v3';
export const SEED = 7013;
const VOICE_SETTINGS = { stability: 0.6, similarity_boost: 0.8, style: 0, use_speaker_boost: true };

// At most 6 effects (design.md "Sound"). Parchment is left out until a shot needs it.
export const EFFECTS = [
  { id: 'whoosh-a', seconds: 1.2, prompt: 'Short soft airy whoosh, dry, low-mid, quick fade, no music, no voice' },
  { id: 'whoosh-b', seconds: 1.2, prompt: 'Short low swish of a camera move, dry, restrained, quick fade, no music, no voice' },
  { id: 'key-ticks', seconds: 2, prompt: 'Five soft laptop key ticks, evenly spaced, quiet, dry room, no music, no voice' },
  { id: 'low-bell', seconds: 4, prompt: 'One single low church bell strike with a long soft decay, dark, no music, no voice' },
];

export function loadKey() {
  if (!process.env.ELEVENLABS_API_KEY) {
    const envFile = join(root, '.env');
    if (existsSync(envFile)) process.loadEnvFile(envFile);
  }
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error('ELEVENLABS_API_KEY is not set (environment or root .env)');
  return key;
}

async function call(path, { method = 'GET', body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'xi-api-key': loadKey(), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300);
    throw new Error(`ElevenLabs ${method} ${path.split('?')[0]} failed: HTTP ${res.status} ${text}`);
  }
  return res;
}

export function wordTimings(alignment) {
  const chars = alignment.characters;
  const starts = alignment.character_start_times_seconds;
  const ends = alignment.character_end_times_seconds;
  const words = [];
  let cur = null;
  chars.forEach((ch, i) => {
    if (/\s/.test(ch)) {
      if (cur) words.push(cur);
      cur = null;
      return;
    }
    if (!cur) cur = { word: '', start: starts[i], end: ends[i] };
    cur.word += ch;
    cur.end = ends[i];
  });
  if (cur) words.push(cur);
  // Round to ms and force strictly increasing starts.
  let prev = -1;
  return words.map((w) => {
    let start = Math.round(w.start * 1000) / 1000;
    if (start <= prev) start = Math.round((prev + 0.001) * 1000) / 1000;
    prev = start;
    return { word: w.word, start, end: Math.max(start, Math.round(w.end * 1000) / 1000) };
  });
}

export function respell(text, pronunciation, only) {
  let out = text;
  for (const p of pronunciation ?? []) {
    if (only && !only.includes(p.word)) continue;
    out = out.split(p.word).join(p.say);
  }
  return out;
}

const ff = (bin, args) => execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const duration = (file) =>
  Math.round(parseFloat(ff('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])) * 1000) / 1000;

function toWav(src, dest, { loudnorm = false } = {}) {
  const args = ['-y', '-v', 'error', '-i', src];
  if (loudnorm) args.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=7');
  args.push('-ar', '48000', '-ac', '1', dest);
  ff('ffmpeg', args);
}

function readManifest() {
  return existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { version: 1, clips: [] };
}
function upsert(entry) {
  const m = readManifest();
  m.clips = m.clips.filter((c) => c.file !== entry.file).concat(entry);
  m.clips.sort((a, b) => a.file.localeCompare(b.file));
  writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\n');
}

async function voiceName(voiceId) {
  const res = await call(`/v1/voices/${encodeURIComponent(voiceId)}`);
  return (await res.json()).name;
}

async function speak({ voiceId, text, previous, next, speed }) {
  const res = await call(`/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps?output_format=mp3_44100_128`, {
    method: 'POST',
    body: {
      text,
      model_id: TTS_MODEL,
      seed: SEED,
      voice_settings: speed ? { ...VOICE_SETTINGS, speed } : VOICE_SETTINGS,
      ...(previous ? { previous_text: previous } : {}),
      ...(next ? { next_text: next } : {}),
    },
  });
  const j = await res.json();
  return { mp3: Buffer.from(j.audio_base64, 'base64'), words: wordTimings(j.alignment ?? j.normalized_alignment) };
}

const args = Object.fromEntries(
  process.argv.slice(3).map((a) => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k, v.join('=') || true];
  }),
);
const list = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
const script = () => JSON.parse(readFileSync(join(video, 'script.json'), 'utf8'));

const commands = {
  async plan() {
    const s = await (await call('/v1/user/subscription')).json();
    const left = s.character_limit - s.character_count;
    const words = script().beats.reduce((n, b) => n + b.narration.split(/\s+/).length, 0);
    console.log(JSON.stringify({ tier: s.tier, charactersUsed: s.character_count, characterLimit: s.character_limit, charactersLeft: left, narrationWords: words }, null, 2));
  },

  async voices() {
    const q = typeof args.search === 'string' ? `&search=${encodeURIComponent(args.search)}` : '';
    const j = await (await call(`/v2/voices?page_size=50${q}`)).json();
    for (const v of j.voices) {
      const l = v.labels ?? {};
      console.log([v.voice_id, v.name, v.category, l.gender, l.age, l.accent, l.descriptive ?? l.description, l.use_case].filter(Boolean).join(' | '));
    }
  },

  async candidates() {
    const ids = list(args.voices);
    if (!ids?.length) throw new Error('pass --voices=ID1,ID2,ID3');
    const hook = script().beats[0];
    mkdirSync(dirs.candidates, { recursive: true });
    for (const id of ids) {
      const name = await voiceName(id);
      const { mp3 } = await speak({ voiceId: id, text: hook.narration });
      const file = join(dirs.candidates, `hook-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.mp3`);
      writeFileSync(file, mp3);
      console.log(`candidate ${name}: ${file}`);
    }
  },

  async narration() {
    const voiceId = args.voice;
    if (typeof voiceId !== 'string') throw new Error('pass --voice=ID');
    const only = list(args.beats);
    const respellOnly = list(args.respell);
    const name = await voiceName(voiceId);
    const beats = script().beats;
    mkdirSync(dirs.voice, { recursive: true });
    for (const [i, beat] of beats.entries()) {
      if (only && !only.includes(beat.id)) continue;
      const text = respell(beat.narration, beat.pronunciation, respellOnly);
      const previous = beats[i - 1]?.narration;
      const next = beats[i + 1]?.narration;
      const { mp3, words } = await speak({ voiceId, text, previous, next, speed: args.speed ? Number(args.speed) : undefined });
      const tmp = join(dirs.voice, `${beat.id}.raw.mp3`);
      const file = join(dirs.voice, `${beat.id}.wav`);
      writeFileSync(tmp, mp3);
      toWav(tmp, file, { loudnorm: true });
      rmSync(tmp);
      upsert({
        file: `assets/voice/${beat.id}.wav`,
        kind: 'narration',
        beat: beat.id,
        durationSec: duration(file),
        source: 'elevenlabs',
        model: TTS_MODEL,
        voice: name,
        seed: SEED,
        respelled: respellOnly ?? [],
        speed: args.speed ? Number(args.speed) : 1,
        words,
      });
      console.log(`${beat.id}: ${duration(file)}s of ${beat.end - beat.start}s window`);
    }
  },

  async sfx() {
    const only = list(args.only);
    mkdirSync(dirs.sfx, { recursive: true });
    for (const fx of EFFECTS) {
      if (only && !only.includes(fx.id)) continue;
      const res = await call('/v1/sound-generation?output_format=mp3_44100_128', {
        method: 'POST',
        body: { text: fx.prompt, model_id: SFX_MODEL, duration_seconds: fx.seconds },
      });
      const tmp = join(dirs.sfx, `${fx.id}.raw.mp3`);
      const file = join(dirs.sfx, `${fx.id}.wav`);
      writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
      toWav(tmp, file);
      rmSync(tmp);
      upsert({ file: `assets/sfx/${fx.id}.wav`, kind: 'sfx', durationSec: duration(file), source: 'elevenlabs', model: SFX_MODEL, prompt: fx.prompt });
      console.log(`${fx.id}: ${duration(file)}s`);
    }
  },

  manifest() {
    console.log(JSON.stringify(readManifest(), null, 2));
  },
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cmd = commands[process.argv[2]];
  if (!cmd) {
    console.error('commands: ' + Object.keys(commands).join(', '));
    process.exit(2);
  }
  Promise.resolve(cmd()).catch((e) => {
    console.error(String(e.message).replace(/sk_[0-9a-f]+/gi, '[redacted]'));
    process.exit(1);
  });
}
