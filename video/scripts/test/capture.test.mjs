import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { validateClickLog, SCHEMA } from '../capture-log.mjs';

const captureDir = fileURLToPath(new URL('../../capture/', import.meta.url));

const good = () => ({
  schema: SCHEMA,
  take: 'unit',
  viewport: { width: 1920, height: 1080 },
  timeOriginEpochMs: 1796000000000,
  clicks: [
    { t: 1000, x: 960, y: 500, box: { x: 900, y: 480, width: 120, height: 40 }, label: 'Erase primary record' },
    { t: 4000, x: 100, y: 100, box: { x: 80, y: 90, width: 60, height: 30 }, label: 'Scan all locations' },
  ],
  commands: [
    { t: 1010, responseEnd: 1500, status: 200 },
    { t: 4010, responseEnd: 5100, status: 200 },
  ],
});

const withErr = (mutate, pattern) => {
  const log = good();
  mutate(log);
  const errors = validateClickLog(log);
  assert.ok(errors.some((e) => pattern.test(e)), `expected ${pattern}, got ${JSON.stringify(errors)}`);
};

test('a well-formed log passes', () => {
  assert.deepEqual(validateClickLog(good()), []);
});

test('schema is checked', () => {
  withErr((l) => { l.schema = 'x'; }, /schema/);
  withErr((l) => { delete l.clicks[0].label; }, /label/);
  withErr((l) => { l.viewport.width = 1280; }, /viewport/);
});

test('a 22-character ID-shaped string is rejected', () => {
  withErr((l) => { l.clicks[0].label = 'AbCdEfGhIjKlMnOpQrStUv'; }, /ID-shaped/);
  withErr((l) => { l.take = 'x-AbCdEfGhIjKlMnOpQrSt_'; l.take = 'AbCdEfGhIjKlMnOpQrSt_-'; }, /ID-shaped/);
});

test('times must increase', () => {
  withErr((l) => { l.clicks[1].t = 1000; }, /does not increase/);
  withErr((l) => { l.commands[1].t = 1000; }, /does not increase/);
});

test('every click box lies inside 1920x1080', () => {
  withErr((l) => { l.clicks[0].box.x = 1900; }, /outside/);
  withErr((l) => { l.clicks[0].box.y = -1; }, /outside/);
  withErr((l) => { l.clicks[1].box.height = 2000; }, /outside/);
});

test('every command has a response time', () => {
  withErr((l) => { delete l.commands[0].responseEnd; }, /response time/);
  withErr((l) => { l.commands[0].responseEnd = 5; }, /before t/);
});

test('committed click logs in video/capture pass', () => {
  if (!existsSync(captureDir)) return;
  for (const f of readdirSync(captureDir).filter((n) => n.endsWith('.json'))) {
    const log = JSON.parse(readFileSync(join(captureDir, f), 'utf8'));
    assert.deepEqual(validateClickLog(log), [], f);
  }
});
