import test from 'node:test';
import assert from 'node:assert/strict';
import { startDemo } from '../lib/case.ts';
test('case ID stays in memory only: no storage access, 404 shows expiry', async () => {
  const previousFetch = globalThis.fetch;
  const previousOrigin = process.env.NEXT_PUBLIC_AFTERIMAGE_API_BASE;
  const file = startDemo('mem-case', '2026-11-25T00:00:00Z').file;
  const next = structuredClone(file);
  next.revision = 1;
  const calls = [];
  const responses = [Response.json(file), Response.json(next), Response.json(next), new Response(null, { status: 404 })];
  const trap = { get() { throw new Error('storage touched'); } };
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw new Error('storage touched'); } });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('storage touched'); } });
  process.env.NEXT_PUBLIC_AFTERIMAGE_API_BASE = 'https://example.test/v1';
  globalThis.fetch = async (url, options) => { calls.push({ url, method: options.method }); return responses.shift(); };
  try {
    const { openCase, commandCase } = await import('../lib/gateway.ts');
    const opened = await openCase();
    const updated = await commandCase(opened, { type: 'scan' });
    assert.equal(updated.revision, 1);
    await openCase();
    assert.deepEqual(calls.map(c => c.method + ' ' + c.url), [
      'POST https://example.test/v1/cases',
      'POST https://example.test/v1/cases/mem-case/commands',
      'GET https://example.test/v1/cases/mem-case'
    ]);
    await assert.rejects(openCase(), /expired/);
  } finally {
    globalThis.fetch = previousFetch;
    delete globalThis.sessionStorage; delete globalThis.localStorage;
    if (previousOrigin === undefined) delete process.env.NEXT_PUBLIC_AFTERIMAGE_API_BASE;
    else process.env.NEXT_PUBLIC_AFTERIMAGE_API_BASE = previousOrigin;
  }
});
