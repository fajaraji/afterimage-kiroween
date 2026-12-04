/**
 * Spec 05 task 2 (REPORT-3): no response and no case event carries an ARN, an AWS account ID, an access
 * key, a secret, a stack trace, a raw AWS error message or a configured resource name.
 *
 * The three route Lambdas run with the real AWS SDK v3 clients against the in-process fake in
 * `testing/fake-aws.ts`. That fake is seeded with recognizable values: table and bucket names
 * (`NAMES`), a verifier role ARN with account `123456789012`, static access keys, secret keys and a
 * session token, and AWS error messages that name an assumed-role ARN. Every response (status, headers
 * and body) of the demo path, the failure paths and the error answers is checked against both generic
 * patterns and those planted values. The local shell handler (in-memory stores) gets the same check.
 * No request leaves the process. This is not evidence about AWS.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createHandler } from '@afterimage/api/handler';
import { MAX_REQUEST_BODY_BYTES, parseCaseFile, type CaseFile } from '@afterimage/contracts';
import { createCreateCaseHandler } from './create-case.js';
import { createGetCaseHandler } from './get-case.js';
import { createPostCommandHandler } from './post-command.js';
import { ENV, FakeAwsHttp, NAMES, ORIGIN, REGION, type Fault, type LambdaRole } from './testing/fake-aws.js';

type Result = { statusCode: number; headers: Record<string, string>; body: string };
type Lambda = (event: unknown) => Promise<Result>;
type RouteKey = 'POST /cases' | 'GET /cases/{id}' | 'POST /cases/{id}/commands';

const ROLES: readonly LambdaRole[] = ['CreateCaseRole', 'GetCaseRole', 'CommandsRole', 'ReplicaRole'];
/** Values planted in the fake's config and answers. None may appear in a response. */
function plantedValues(aws: FakeAwsHttp): string[] {
  const creds = ROLES.flatMap((r) => Object.values(aws.credentials(r)));
  return [
    ...Object.values(NAMES),
    ...creds,
    'ASIAVERIFIERFAKE0001',
    'verifier-fake-secret',
    'verifier-session-token',
    'AfterimageDev',
    'afterimagedev',
    'assumed-role',
    REGION,
    'amazonaws.com',
  ];
}

/** Generic shapes of AWS identifiers, secrets and raw errors. */
const PATTERNS: readonly [string, RegExp][] = [
  ['arn', /arn:aws[a-z-]*:/i],
  ['account id', /(?<!\d)\d{12}(?!\d)/],
  ['access key id', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['secret field', /secret_?access_?key|session_?token|x-amz-security-token|aws_secret/i],
  ['secret-looking value', /(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/],
  ['stack trace', /\n\s+at\s|\bat\s+\S+\s+\([^)]*:\d+:\d+\)|\.(?:ts|js|mjs):\d+/],
  ['raw error', /Exception|AccessDenied|not authorized|InternalError|NoSuchKey|NoSuchVersion|\bError:|RequestId/],
];

/** Every leak found in `text`: a pattern name or `planted:<value>`. */
function leaks(text: string, planted: readonly string[]): string[] {
  const hits = PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
  for (const value of planted) if (text.includes(value)) hits.push(`planted:${value}`);
  return hits;
}

/** The whole response as one text, headers included, plus every event of a CaseFile body. */
function expectNoLeak(r: Result, planted: readonly string[], label: string): CaseFile | undefined {
  const names = Object.keys(r.headers).map((h) => h.toLowerCase());
  expect(names, label).not.toContain('set-cookie');
  expect(Object.keys(r).sort(), label).toEqual(['body', 'headers', 'statusCode']);
  const headerText = Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`).join('\n');
  expect(leaks(headerText, planted), `${label} headers`).toEqual([]);
  expect(leaks(r.body, planted), `${label} body: ${r.body.slice(0, 300)}`).toEqual([]);
  const json = JSON.parse(r.body) as unknown;
  if (r.statusCode >= 400) {
    // Error answers are one short code and nothing else.
    expect(json, label).toEqual({ code: expect.stringMatching(/^[A-Z_]{3,40}$/) });
    return undefined;
  }
  const parsed = parseCaseFile(json);
  expect(parsed.ok, label).toBe(true);
  if (!parsed.ok) return undefined;
  for (const e of parsed.value.events) expect(leaks(JSON.stringify(e), planted), `${label} event ${e.seq}`).toEqual([]);
  return parsed.value;
}

function event(routeKey: RouteKey, opts: { id?: string; body?: string; origin?: string } = {}) {
  const rawPath = routeKey.split(' ')[1]!.replace('{id}', opts.id ?? '');
  return {
    version: '2.0',
    routeKey,
    rawPath,
    headers: { 'content-type': 'application/json', origin: opts.origin ?? ORIGIN },
    // API Gateway puts the account ID in every event. It must never reach a response.
    requestContext: { accountId: '123456789012', apiId: 'abc123def4', http: { method: routeKey.split(' ')[0], path: rawPath } },
    ...(opts.id === undefined ? {} : { pathParameters: { id: opts.id } }),
    ...(opts.body === undefined ? {} : { body: opts.body, isBase64Encoded: false }),
  };
}

const START = new Date(Date.UTC(2026, 9, 31, 12));

function setup(env: { create?: Record<string, string | undefined>; commands?: Record<string, string | undefined> } = {}) {
  const aws = new FakeAwsHttp();
  const options = (role: LambdaRole) => ({ region: REGION, requestHandler: aws.requestHandler, credentials: aws.credentials(role), now: () => START, log: () => {} });
  const create = createCreateCaseHandler({ ...ENV.create, ...env.create }, options('CreateCaseRole')) as Lambda;
  const get = createGetCaseHandler(ENV.get, options('GetCaseRole')) as Lambda;
  const commands = createPostCommandHandler({ ...ENV.commands, ...env.commands }, options('CommandsRole')) as Lambda;
  const planted = plantedValues(aws);
  const results: [string, Result][] = [];
  const call = async (label: string, lambda: Lambda, e: unknown) => {
    const r = await lambda(e);
    results.push([label, r]);
    return r;
  };
  const s = {
    aws,
    planted,
    results,
    create: () => call('POST /cases', create, event('POST /cases', { body: '{}' })),
    get: (id: string) => call('GET /cases/{id}', get, event('GET /cases/{id}', { id })),
    send: (id: string, expectedRevision: number, command: object, commandId: string = randomUUID()) =>
      call(`command ${JSON.stringify(command)}`, commands, event('POST /cases/{id}/commands', { id, body: JSON.stringify({ commandId, expectedRevision, command }) })),
    raw: (label: string, lambda: 'create' | 'get' | 'commands', e: unknown) => call(label, { create, get, commands }[lambda], e),
    /** Runs a command that must succeed and returns the new CaseFile. */
    async ok(file: CaseFile, command: object): Promise<CaseFile> {
      const r = await s.send(file.id, file.revision, command);
      expect(r.statusCode, r.body).toBe(200);
      return asCase(r);
    },
    /** Every response so far, checked. */
    checkAll() {
      expect(results.length).toBeGreaterThan(0);
      for (const [label, r] of results) expectNoLeak(r, planted, label);
    },
  };
  return s;
}
const asCase = (r: Result): CaseFile => {
  const parsed = parseCaseFile(JSON.parse(r.body));
  if (!parsed.ok) throw new Error(`not a CaseFile: ${r.body.slice(0, 200)}`);
  return parsed.value;
};
const codeOf = (r: Result) => (JSON.parse(r.body) as { code?: string }).code;

describe('the leak detector (REPORT-3, not vacuous)', () => {
  const planted = plantedValues(new FakeAwsHttp());

  it('catches every kind of leak this test guards against', () => {
    const samples: [string, string][] = [
      ['arn', 'restored by arn:aws:iam::999999999999:role/x'],
      ['arn', 'arn:aws-us-gov:s3:::bucket'],
      ['account id', 'account 210987654321 owns it'],
      ['access key id', 'key AKIAABCDEFGHIJKLMNOP'],
      ['secret field', '{"secretAccessKey":"x"}'],
      ['secret-looking value', 'key wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY end'],
      ['stack trace', 'Error\n    at read (/var/task/index.js:10:5)'],
      ['raw error', 'AccessDeniedException: denied'],
      [`planted:${NAMES.customers}`, `table ${NAMES.customers}`],
      [`planted:${NAMES.bucket}`, `s3://${NAMES.bucket}/cases/x`],
      [`planted:${NAMES.verifierRoleArn}`, NAMES.verifierRoleArn],
    ];
    for (const [kind, text] of samples) expect(leaks(text, planted), text).toContain(kind);
  });

  it('flags a CaseFile response with a planted ARN or account ID in an event detail, and a raw error body', async () => {
    const s = setup();
    {
      const r = await s.create();
      const file = asCase(r);
      expect(expectNoLeak(r, planted, 'clean')).toBeDefined();
      for (const bad of [`Read by ${NAMES.verifierRoleArn}`, 'Owner account 123456789012', `Table ${NAMES.analytics}`]) {
        const tampered = { ...file, events: [...file.events, { ...file.events[0]!, seq: 2, detail: bad }] };
        expect(leaks(JSON.stringify(tampered), planted).length, bad).toBeGreaterThan(0);
        expect(leaks(JSON.stringify(tampered.events.at(-1)), planted).length, bad).toBeGreaterThan(0);
      }
      const rawError = { statusCode: 500, headers: {}, body: JSON.stringify({ code: 'INTERNAL_ERROR', message: 'User: arn:aws:sts::123456789012:assumed-role/x is not authorized' }) };
      expect(leaks(rawError.body, planted)).toEqual(expect.arrayContaining(['arn', 'account id', 'raw error', 'planted:assumed-role']));
      expect(leaks('x-amz-security-token: abc', planted)).toContain('secret field');
    }
  });

  it('the fake really answers with the planted error text, so a pass-through would be caught', async () => {
    const s = setup();
    s.aws.faults.push(() => 'deny');
    const handler = s.aws.requestHandler as unknown as { handle: (req: object) => Promise<{ response: { statusCode: number; body: AsyncIterable<Buffer> } }> };
    const { response } = await handler.handle({
      method: 'POST',
      hostname: `dynamodb.${REGION}.amazonaws.com`,
      path: '/',
      headers: { authorization: `AWS4-HMAC-SHA256 Credential=${s.aws.credentials('GetCaseRole').accessKeyId}/x`, 'x-amz-target': 'DynamoDB_20120810.GetItem' },
      body: JSON.stringify({ TableName: NAMES.cases, Key: { pk: { S: 'CASE#x' }, sk: { S: 'STATE' } } }),
    });
    const chunks: Buffer[] = [];
    for await (const c of response.body) chunks.push(Buffer.from(c));
    expect(response.statusCode).toBe(400);
    expect(leaks(Buffer.concat(chunks).toString('utf8'), s.planted)).toEqual(expect.arrayContaining(['arn', 'account id', 'raw error', 'planted:assumed-role']));
  });
});

describe('no response or event carries an ARN, account ID or secret (spec 05 task 2, REPORT-3)', () => {
  it('the demo path: create, get, erase-primary, scan, inspect, erase-copy, restore and reload', async () => {
    const s = setup();
    const opened = asCase(await s.create());
    await s.get(opened.id);
    const erased = await s.ok(opened, { type: 'erase-primary' });
    const scanned = await s.ok(erased, { type: 'scan' });
    expect(scanned.stores.filter((x) => x.id !== 'analytics').map((x) => x.finding)).toEqual(['clear', 'found', 'found']);
    const exportErased = await s.ok(scanned, { type: 'erase-copy', store: 'export' });
    const rechecked = await s.ok(exportErased, { type: 'inspect', store: 'export' });
    const restored = await s.ok(rechecked, { type: 'restore' });
    expect(restored.events.map((e) => e.kind)).toContain('return');
    await s.get(opened.id);
    s.checkAll();
    expect(s.aws.problems).toEqual([]);
  });

  it('failure paths: denied and failed evidence reads, a denied AssumeRole, a failed import and a failed state write', async () => {
    const s = setup();
    const opened = asCase(await s.create());
    const erased = await s.ok(opened, { type: 'erase-primary' });

    // Every verifier read denied: the AWS error names an assumed-role ARN and the account.
    const denyVerifier: Fault = (q) => (q.role === 'VerifierRole' ? 'deny' : undefined);
    s.aws.faults.push(denyVerifier);
    const unreachable = await s.ok(erased, { type: 'scan' });
    expect(unreachable.stores.map((x) => x.finding)).toEqual(['unreachable', 'unreachable', 'unreachable', 'unreachable']);
    s.aws.faults.length = 0;

    // Every verifier read fails with a non-retryable service error.
    s.aws.faults.push((q) => (q.role === 'VerifierRole' ? 'fail' : undefined));
    const failed = await s.ok(unreachable, { type: 'scan' });
    expect(failed.stores.every((x) => x.finding === 'unreachable')).toBe(true);
    s.aws.faults.length = 0;

    // The writer cannot assume the verifier role.
    s.aws.faults.push((q) => (q.action === 'sts:AssumeRole' ? 'deny' : undefined));
    const noRole = await s.send(failed.id, failed.revision, { type: 'scan' });
    expect([200, 500]).toContain(noRole.statusCode);
    s.aws.faults.length = 0;
    const current = asCase(await s.get(opened.id));

    const scanned = await s.ok(current, { type: 'scan' });
    expect(scanned.stores.find((x) => x.id === 'backup')?.finding).toBe('found');

    // The import of the snapshot version fails.
    s.aws.faults.push((q) => (q.role === 'CommandsRole' && q.action === 's3:GetObjectVersion' ? 'fail' : undefined));
    const importFailed = await s.send(scanned.id, scanned.revision, { type: 'restore' });
    expect(importFailed.statusCode).toBeGreaterThanOrEqual(400);
    s.aws.faults.length = 0;
    const beforeRestore = asCase(await s.get(opened.id));

    // A denied precondition re-read (CMD-6) refuses the restore without importing.
    s.aws.faults.push((q) => (q.role === 'VerifierRole' && q.table === NAMES.customers ? 'deny' : undefined));
    const refused = await s.send(beforeRestore.id, beforeRestore.revision, { type: 'restore' });
    expect(refused.statusCode).toBe(422);
    expect(codeOf(refused)).toBe('RESTORE_NOT_ALLOWED');
    expect(asCase(await s.get(opened.id))).toEqual(beforeRestore);
    s.aws.faults.length = 0;
    // The verifying read of primary after the import is denied: unverified, never returned.
    let imported = false;
    s.aws.faults.push((q) => {
      if (q.role === 'CommandsRole' && q.action === 'dynamodb:PutItem' && q.table === NAMES.customers) imported = true;
      return imported && q.role === 'VerifierRole' && q.table === NAMES.customers ? 'deny' : undefined;
    });
    const restored = await s.ok(beforeRestore, { type: 'restore' });
    expect(restored.stores.find((x) => x.id === 'primary')?.finding).toBe('unreachable');
    s.aws.faults.length = 0;

    // The case state write fails.
    s.aws.faults.push((q) => (q.role === 'CommandsRole' && q.action === 'dynamodb:PutItem' && q.sk === 'STATE' ? 'fail' : undefined));
    const stateFailed = await s.send(restored.id, restored.revision, { type: 'inspect', store: 'primary' });
    expect(stateFailed.statusCode).toBe(500);
    expect(codeOf(stateFailed)).toBe('INTERNAL_ERROR');
    s.aws.faults.length = 0;

    // The case state read is denied on GET.
    s.aws.faults.push((q) => (q.role === 'GetCaseRole' ? 'deny' : undefined));
    const getDenied = await s.get(opened.id);
    expect(getDenied.statusCode).toBe(500);
    s.aws.faults.length = 0;

    s.checkAll();
  });

  it('error answers: 400, 403, 404, 409, 413, 422, 429 and 500 CONFIG_INVALID', async () => {
    const s = setup({ create: { MAX_ACTIVE_CASES: '1' } });
    const opened = asCase(await s.create());
    const id = opened.id;
    const cmd = (body: string, origin?: string) => event('POST /cases/{id}/commands', { id, body, ...(origin ? { origin } : {}) });

    expect((await s.create()).statusCode).toBe(429);
    expect((await s.get('A'.repeat(22))).statusCode).toBe(404);
    expect((await s.get('../../etc/passwd')).statusCode).toBe(404);
    expect((await s.send('B'.repeat(22), 0, { type: 'scan' })).statusCode).toBe(404);
    expect(codeOf(await s.raw('invalid json', 'commands', cmd('{not json')))).toBe('INVALID_JSON');
    expect(codeOf(await s.raw('invalid envelope', 'commands', cmd(JSON.stringify({ commandId: 'x', expectedRevision: 0, command: { type: 'drop', table: NAMES.customers } }))))).toBe('INVALID_REQUEST');
    expect(codeOf(await s.raw('client-picked store', 'commands', cmd(JSON.stringify({ commandId: 'x', expectedRevision: 0, command: { type: 'inspect', store: NAMES.verifierRoleArn } }))))).toBe('INVALID_REQUEST');
    expect((await s.raw('foreign origin', 'commands', cmd('{}', 'https://evil.example'))).statusCode).toBe(403);
    expect((await s.raw('too large', 'commands', cmd('x'.repeat(MAX_REQUEST_BODY_BYTES + 1)))).statusCode).toBe(413);
    expect((await s.raw('route mismatch', 'get', event('POST /cases'))).statusCode).toBe(404);
    expect(codeOf(await s.send(id, 0, { type: 'scan' }))).toBe('ERASE_PRIMARY_FIRST');
    const commandId = randomUUID();
    expect((await s.send(id, 0, { type: 'erase-primary' }, commandId)).statusCode).toBe(200);
    expect(codeOf(await s.send(id, 0, { type: 'scan' }))).toBe('STALE_REVISION');
    expect(codeOf(await s.send(id, 1, { type: 'scan' }, commandId))).toBe('COMMAND_ID_REUSED');
    s.checkAll();

    // A missing variable is named in the log only; the answer is one code.
    const broken = setup({ commands: { VERIFIER_ROLE_ARN: undefined } });
    const r = await broken.send(id, 0, { type: 'scan' });
    expect(r.statusCode).toBe(500);
    expect(codeOf(r)).toBe('CONFIG_INVALID');
    broken.checkAll();
  });

  it('the local shell handler answers the same way, CORS headers included', async () => {
    const planted = plantedValues(new FakeAwsHttp());
    const handle = createHandler({ allowedOrigin: ORIGIN, now: () => START });
    const results: Result[] = [];
    const call = async (method: string, path: string, body?: string) => {
      const r = await handle({ method, path, headers: { origin: ORIGIN }, ...(body === undefined ? {} : { body }) });
      const out = { statusCode: r.status, headers: r.headers, body: r.body };
      results.push(out);
      return out;
    };
    const opened = asCase(await call('POST', '/cases', '{}'));
    let file = opened;
    for (const command of [{ type: 'erase-primary' }, { type: 'scan' }, { type: 'restore' }]) {
      file = asCase(await call('POST', `/cases/${file.id}/commands`, JSON.stringify({ commandId: randomUUID(), expectedRevision: file.revision, command })));
    }
    await call('GET', `/cases/${file.id}`);
    await call('GET', '/cases/unknown');
    await call('POST', `/cases/${file.id}/commands`, '{bad');
    await call('POST', `/cases/${file.id}/commands`, JSON.stringify({ commandId: 'x', expectedRevision: 0, command: { type: 'scan' } }));
    await call('DELETE', `/cases/${file.id}`);
    expect(results.filter((r) => r.statusCode === 200 || r.statusCode === 201)).toHaveLength(5);
    expect(results.at(-1)?.statusCode).toBe(405);
    for (const [i, r] of results.entries()) expectNoLeak(r, planted, `local ${i}`);
  });
});
