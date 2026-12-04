// Turn the raw logger output (window.__afterimageLog, from capture-logger.js) into
// video/capture/<take>.json, with times in milliseconds from the start of the recording.
// Usage: node video/scripts/build-click-log.mjs <raw.json> <take> <videoStartEpochMs> [uncertaintyMs]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SCHEMA, validateClickLog } from './capture-log.mjs';

const [rawPath, take, startArg, uncArg = '0'] = process.argv.slice(2);
if (!rawPath || !take || !startArg) {
  console.error('usage: build-click-log.mjs <raw.json> <take> <videoStartEpochMs> [uncertaintyMs]');
  process.exit(2);
}
let raw = JSON.parse(readFileSync(rawPath, 'utf8').replace(/^\uFEFF/, ''));
if (typeof raw === 'string') raw = JSON.parse(raw);

const videoStart = Number(startArg);
const shift = raw.timeOrigin - videoStart; // page time 0 sits `shift` ms after the video start
const r = (n) => Math.round(n * 10) / 10;

const log = {
  schema: SCHEMA,
  take,
  viewport: { width: 1920, height: 1080 },
  timeOriginEpochMs: Math.round(raw.timeOrigin),
  videoStartEpochMs: videoStart,
  videoStartUncertaintyMs: Number(uncArg),
  note: 'Times are milliseconds from the start of the recording.',
  clicks: raw.clicks.map((c) => ({ ...c, t: r(c.t + shift) })),
  commands: raw.commands.map((c) => ({ ...c, t: r(c.t + shift), responseEnd: r(c.responseEnd + shift) }))
    .sort((a, b) => a.t - b.t),
};

const errors = validateClickLog(log);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
const dir = fileURLToPath(new URL('../capture/', import.meta.url));
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}${take}.json`, JSON.stringify(log, null, 2) + '\n');
console.log(`${take}: ${log.clicks.length} clicks, ${log.commands.length} commands`);
