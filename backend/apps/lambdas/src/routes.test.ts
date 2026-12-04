/**
 * The three route Lambdas wired to the AWS adapters (spec 06 task 8.2; AWS-1, AWS-2, AWS-3, AWS-4, AWS-6,
 * AWS-7, AWS-8). Each entry point runs with the real AWS SDK v3 clients of `packages/aws-adapters` against
 * the in-process fake in `testing/fake-aws.ts`, which signs every request to one role and refuses what
 * that role's IAM table does not allow. Events use API Gateway payload format 2.0. No request leaves the
 * process. This is not evidence about Lambda, API Gateway, DynamoDB or S3 on AWS.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MAX_REQUEST_BODY_BYTES, parseCaseFile, type CaseFile } from '@afterimage/contracts';
import { createCreateCaseHandler, handler as createCaseDefault } from './create-case.js';
import { createGetCaseHandler, handler as getCaseDefault } from './get-case.js';
import { createPostCommandHandler, handler as postCommandDefault } from './post-command.js';
import { createReplicaHandler } from './replica.js';
import { ENV, FakeAwsHttp, NAMES, ORIGIN, REGION, type Fault, type LambdaRole, type Role, type SeenRequest } from './testing/fake-aws.js';

type Result = { statusCode: number; headers: Record<string, string>; body: string };
type Lambda = (event: unknown) => Promise<Result>;
type RouteKey = 'POST /cases' | 'GET /cases/{id}' | 'POST /cases/{id}/commands';
type Command = { type: 'erase-primary' | 'scan' | 'restore' } | { type: 'erase-copy' | 'inspect'; store: 'primary' | 'analytics' | 'export' | 'backup' };

const START = new Date(Date.UTC(2026, 9, 31, 12));
/** Visitor details API Gateway puts in every event. None of them may reach a log, a store or a response. */
const VISITOR = { ip: '203.0.113.77', agent: 'Mozilla/5.0 (FakeVisitorAgent 77)', cookie: 'visitor=v-0077' };
const LOG_FIELDS = ['method', 'route', 'status', 'code', 'command', 'case'];

function event(routeKey: RouteKey, opts: { id?: string; body?: string; origin?: string | null; base64?: boolean } = {}) {
  const [method, template] = routeKey.split(' ') as [string, string];
  const rawPath = template.replace('{id}', opts.id ?? '');
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    host: 'abc123def4.execute-api.ap-southeast-1.amazonaws.com',
    'user-agent': VISITOR.agent,
    'x-forwarded-for': VISITOR.ip,
    ...(opts.origin === null ? {} : { origin: opts.origin ?? ORIGIN }),
  };
  return {
    version: '2.0',
    routeKey,
    rawPath,
    rawQueryString: '',
    cookies: [VISITOR.cookie],
    headers,
    requestContext: {
      accountId: '123456789012',
      apiId: 'abc123def4',
      domainName: 'abc123def4.execute-api.ap-southeast-1.amazonaws.com',
      http: { method, path: rawPath, protocol: 'HTTP/1.1', sourceIp: VISITOR.ip, userAgent: VISITOR.agent },
      requestId: 'fake-request-1',
      routeKey,
      stage: '$default',
      time: '31/Oct/2026:12:00:00 +0000',
      timeEpoch: START.getTime(),
    },
    ...(opts.id === undefined ? {} : { pathParameters: { id: opts.id } }),
    ...(opts.body === undefined
      ? { isBase64Encoded: false }
      : { body: opts.base64 ? Buffer.from(opts.body, 'utf8').toString('base64') : opts.body, isBase64Encoded: opts.base64 === true }),
  };
}

function setup(opts: { env?: Partial<Record<'create' | 'get' | 'commands', Record<string, string | undefined>>> } = {}) {
  const aws = new FakeAwsHttp();
  let clock = START;
  const now = () => clock;
  const logs: Record<string, unknown>[] = [];
  const options = (role: LambdaRole) => ({
    region: REGION,
    requestHandler: aws.requestHandler,
    credentials: aws.credentials(role),
    now,
    log: (line: object) => logs.push({ ...line }),
  });
  const create = createCreateCaseHandler({ ...ENV.create, ...opts.env?.create }, options('CreateCaseRole')) as Lambda;
  const get = createGetCaseHandler({ ...ENV.get, ...opts.env?.get }, options('GetCaseRole')) as Lambda;
  const commands = createPostCommandHandler({ ...ENV.commands, ...opts.env?.commands }, options('CommandsRole')) as Lambda;
  const replicaLogs: Record<string, unknown>[] = [];
  const replica = createReplicaHandler(ENV.replica, { ...options('ReplicaRole'), log: (line) => replicaLogs.push({ ...line }) });
  return {
    aws,
    logs,
    replicaLogs,
    create,
    get,
    commands,
    advance(seconds: number) {
      clock = new Date(clock.getTime() + seconds * 1000);
    },
    /** Delivers the Customers stream records written so far to the replica Lambda, as Lambda would. */
    async deliverStream() {
      const result = await replica({ Records: aws.takeStream() });
      expect(result).toEqual({ batchItemFailures: [] });
    },
  };
}
type Setup = ReturnType<typeof setup>;

const body = (r: Result) => JSON.parse(r.body) as Record<string, unknown>;
const asCase = (r: Result): CaseFile => {
  const parsed = parseCaseFile(JSON.parse(r.body));
  if (!parsed.ok) throw new Error(`not a CaseFile: ${r.body.slice(0, 200)}`);
  return parsed.value;
};
const finding = (file: CaseFile, id: string) => file.stores.find((s) => s.id === id)!;

/** Same checks on every response: JSON, no-store, no cookie, no CORS header of the Lambda's own (API Gateway adds them). */
function expectClean(r: Result): void {
  expect(Object.keys(r).sort()).toEqual(['body', 'headers', 'statusCode']);
  const names = Object.keys(r.headers).map((h) => h.toLowerCase());
  expect(names).not.toContain('set-cookie');
  expect(names.filter((h) => h.startsWith('access-control-'))).toEqual([]);
  expect(r.headers['content-type']).toMatch(/^application\/json/);
  expect(r.headers['cache-control']).toBe('no-store');
  expect(r.body).not.toMatch(/arn:aws|123456789012|AfterimageDev-|afterimagedev-|not authorized/);
}

async function open(s: Setup): Promise<CaseFile> {
  const r = await s.create(event('POST /cases', { body: '{}' }));
  expect(r.statusCode, r.body).toBe(201);
  expectClean(r);
  return asCase(r);
}
const send = (s: Setup, id: string, expectedRevision: number, command: Command, commandId: string = randomUUID()) =>
  s.commands(event('POST /cases/{id}/commands', { id, body: JSON.stringify({ commandId, expectedRevision, command }) }));
async function run(s: Setup, file: CaseFile, command: Command, commandId?: string): Promise<CaseFile> {
  const r = await send(s, file.id, file.revision, command, commandId);
  expect(r.statusCode, r.body).toBe(200);
  expectClean(r);
  const next = asCase(r);
  expect(next.revision).toBe(file.revision + 1);
  return next;
}
const byRole = (requests: SeenRequest[], role: Role) => requests.filter((q) => q.role === role);
const STORE_TABLES: readonly string[] = [NAMES.customers, NAMES.analytics];

/** The demo path through all three Lambdas, with the replica stream delivered where Lambda would deliver it. */
async function demo(s: Setup) {
  const opened = await open(s);
  await s.deliverStream(); // the seed INSERT reaches the analytics replica
  const fetched = await s.get(event('GET /cases/{id}', { id: opened.id }));
  const erased = await run(s, opened, { type: 'erase-primary' });
  const scanned = await run(s, erased, { type: 'scan' }); // the REMOVE has not reached the replica yet
  const restored = await run(s, scanned, { type: 'restore' });
  await s.deliverStream(); // REMOVE, then the restore INSERT
  const reloaded = await s.get(event('GET /cases/{id}', { id: opened.id }));
  return { opened, fetched, erased, scanned, restored, reloaded };
}

describe('route Lambdas over the AWS adapters (spec 06 task 8.2)', () => {
  it('create, get, erase-primary, scan and restore run end to end through the three entry points', async () => {
    const s = setup();
    const { opened, fetched, erased, scanned, restored, reloaded } = await demo(s);

    expect(opened).toMatchObject({ revision: 0, erasureRequested: false, subject: { id: 'CUS-0713' } });
    expect(opened.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(opened.stores.map((x) => [x.id, x.finding])).toEqual([['primary', 'unchecked'], ['analytics', 'unchecked'], ['export', 'unchecked'], ['backup', 'unchecked']]);
    // The seed reached the real stores: primary item, export CSV and snapshot, each S3 object with a version.
    expect(s.aws.item(NAMES.customers, `CASE#${opened.id}`, 'SUBJECT#CUS-0713')).toBeDefined();
    expect(s.aws.item(NAMES.cases, `CASE#${opened.id}`, 'STATE')).toBeDefined();
    expect(s.aws.versions(`cases/${opened.id}/exports/customers.csv`)).toHaveLength(1);
    expect(s.aws.versions(`cases/${opened.id}/snapshots/SNP-0042.json`)).toHaveLength(1);

    expect(fetched.statusCode).toBe(200);
    expect(asCase(fetched)).toEqual(opened);

    expect(erased.erasureRequested).toBe(true);
    expect(finding(erased, 'primary')).toMatchObject({ finding: 'unchecked', pendingCheck: true });
    expect(s.aws.requests.filter((q) => q.action === 'dynamodb:DeleteItem')).toEqual([
      expect.objectContaining({ role: 'CommandsRole', table: NAMES.customers, pk: `CASE#${opened.id}`, status: 200 }),
    ]);

    expect(scanned.stores.map((x) => [x.id, x.finding])).toEqual([['primary', 'clear'], ['analytics', 'found'], ['export', 'found'], ['backup', 'found']]);
    for (const store of scanned.stores) expect(store.checkedAt).toMatch(/^2026-10-31T12:00:00\.000Z$/);

    expect(finding(restored, 'primary')).toMatchObject({ finding: 'returned', sourceId: 'backup' });
    expect(finding(restored, 'analytics').pendingCheck).toBe(true);
    expect(restored.events.slice(-2).map((e) => e.kind)).toEqual(['restore', 'return']);
    expect(s.aws.item(NAMES.customers, `CASE#${opened.id}`, 'SUBJECT#CUS-0713')?.restoredFrom).toBeDefined();

    expect(reloaded.statusCode).toBe(200);
    expect(asCase(reloaded)).toEqual(restored);
    // The replica applied the REMOVE and then the newer restore INSERT, so analytics holds the record again.
    expect(s.aws.item(NAMES.analytics, `CASE#${opened.id}`, 'SUBJECT#CUS-0713')?.recordTag).toBeDefined();
    const inspected = await run(s, restored, { type: 'inspect', store: 'analytics' });
    expect(finding(inspected, 'analytics')).toMatchObject({ finding: 'found', pendingCheck: false });

    for (const r of [fetched, reloaded]) expectClean(r);
    expect(s.aws.denied).toEqual([]);
    expect(s.aws.problems).toEqual([]);
    // Every DynamoDB read that proves state is strongly consistent.
    const reads = s.aws.requests.filter((q) => q.action === 'dynamodb:GetItem');
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((q) => q.consistentRead === true)).toBe(true);
  });

  it('each Lambda acts only through its own role: GET reads case state, the verifier makes every evidence read (AWS-6)', async () => {
    const s = setup();
    await demo(s);
    const { requests } = s.aws;
    expect(requests.some((q) => q.role === 'unknown')).toBe(false);

    const getRole = byRole(requests, 'GetCaseRole');
    expect(getRole.length).toBe(2);
    for (const q of getRole) expect(q).toMatchObject({ action: 'dynamodb:GetItem', table: NAMES.cases, sk: 'STATE' });

    const createRole = byRole(requests, 'CreateCaseRole');
    expect(new Set(createRole.map((q) => q.action))).toEqual(new Set(['dynamodb:GetItem', 'dynamodb:PutItem', 's3:PutObject']));
    for (const q of createRole.filter((x) => x.action === 'dynamodb:GetItem')) expect(q).toMatchObject({ table: NAMES.cases, pk: 'ACTIVE_CASES' });

    // The writer never reads a customer store with its own role: only the snapshot version for the import.
    const commandsRole = byRole(requests, 'CommandsRole');
    expect(commandsRole.filter((q) => q.action === 'dynamodb:GetItem' && STORE_TABLES.includes(q.table!))).toEqual([]);
    expect(commandsRole.filter((q) => q.action === 's3:GetObject')).toEqual([]);
    expect(commandsRole.filter((q) => q.action === 's3:GetObjectVersion').map((q) => q.key)).toEqual([expect.stringMatching(/\/snapshots\/SNP-0042\.json$/)]);
    expect(commandsRole.filter((q) => q.action === 'sts:AssumeRole')).toHaveLength(1);

    // Every read of the four customer stores is signed by the assumed verifier role, which only reads. The
    // one exception is the writer's read of the named snapshot version for the restore import.
    const storeReads = requests.filter((q) => (q.action === 'dynamodb:GetItem' && STORE_TABLES.includes(q.table!)) || q.action.startsWith('s3:Get'));
    expect(storeReads.filter((q) => q.role !== 'VerifierRole')).toEqual([expect.objectContaining({ role: 'CommandsRole', action: 's3:GetObjectVersion' })]);
    // scan (4), the restore's precondition re-reads of primary and backup (2, CMD-6) and its verifying read of primary (1)
    expect(storeReads.filter((q) => q.role === 'VerifierRole')).toHaveLength(7);
    expect(new Set(byRole(requests, 'VerifierRole').map((q) => q.action))).toEqual(new Set(['dynamodb:GetItem', 's3:GetObject', 's3:GetObjectVersion']));
    expect(new Set(byRole(requests, 'ReplicaRole').map((q) => q.action))).toEqual(new Set(['dynamodb:PutItem']));
    expect(s.aws.denied).toEqual([]);
  });

  it('GET never writes: known, unknown and expired IDs leave every store unchanged (AWS-3, AWS-6)', async () => {
    const s = setup();
    const file = await open(s);
    const before = s.aws.snapshot();
    const seen = s.aws.requests.length;
    expect((await s.get(event('GET /cases/{id}', { id: file.id }))).statusCode).toBe(200);
    expect((await s.get(event('GET /cases/{id}', { id: 'A'.repeat(22) }))).statusCode).toBe(404);
    s.advance(3601);
    expect((await s.get(event('GET /cases/{id}', { id: file.id }))).statusCode).toBe(404);
    expect(s.aws.snapshot()).toBe(before);
    const mine = s.aws.requests.slice(seen);
    expect(mine).toHaveLength(3);
    for (const q of mine) expect(q).toMatchObject({ role: 'GetCaseRole', action: 'dynamodb:GetItem', table: NAMES.cases, consistentRead: true });
  });

  it('an unknown or malformed ID gets 404 CASE_NOT_FOUND on GET and on commands; malformed IDs reach no store', async () => {
    const s = setup();
    const unknown = 'B'.repeat(22);
    for (const r of [await s.get(event('GET /cases/{id}', { id: unknown })), await send(s, unknown, 0, { type: 'scan' })]) {
      expect(r.statusCode).toBe(404);
      expect(body(r)).toEqual({ code: 'CASE_NOT_FOUND' });
      expectClean(r);
    }
    const seen = s.aws.requests.length;
    for (const id of ['doesnotexist', '../../etc/passwd', 'a/b', '%2F', 'A'.repeat(30), ' ', 'CASE#x', '']) {
      expect((await s.get(event('GET /cases/{id}', { id }))).statusCode, id).toBe(404);
      expect((await send(s, id, 0, { type: 'scan' })).statusCode, id).toBe(404);
    }
    expect(s.aws.requests.length).toBe(seen);
  });

  it('an expired case gets 404 on GET and on commands one hour after its last write, not before (AWS-7)', async () => {
    const s = setup();
    const file = await open(s);
    s.advance(3599);
    expect((await s.get(event('GET /cases/{id}', { id: file.id }))).statusCode).toBe(200);
    s.advance(1);
    const got = await s.get(event('GET /cases/{id}', { id: file.id }));
    const cmd = await send(s, file.id, 0, { type: 'erase-primary' });
    for (const r of [got, cmd]) {
      expect(r.statusCode).toBe(404);
      expect(body(r)).toEqual({ code: 'CASE_NOT_FOUND' });
    }
    // No erasure was attempted on the expired case.
    expect(s.aws.requests.filter((q) => q.action === 'dynamodb:DeleteItem')).toEqual([]);
  });

  it('a stale expectedRevision gets 409 STALE_REVISION and changes nothing', async () => {
    const s = setup();
    const opened = await open(s);
    const erased = await run(s, opened, { type: 'erase-primary' });
    const writes = s.aws.requests.filter((q) => q.action !== 'dynamodb:GetItem').length;
    const r = await send(s, opened.id, 0, { type: 'scan' });
    expect(r.statusCode).toBe(409);
    expect(body(r)).toEqual({ code: 'STALE_REVISION' });
    expectClean(r);
    expect(s.aws.requests.filter((q) => q.action !== 'dynamodb:GetItem').length).toBe(writes);
    expect(asCase(await s.get(event('GET /cases/{id}', { id: opened.id })))).toEqual(erased);
  });

  it('a replayed commandId returns its saved result without a second store write, also after a later command', async () => {
    const s = setup();
    const opened = await open(s);
    const erase = randomUUID();
    const first = await send(s, opened.id, 0, { type: 'erase-primary' }, erase);
    const again = await send(s, opened.id, 0, { type: 'erase-primary' }, erase);
    expect(first.statusCode).toBe(200);
    expect(again.statusCode).toBe(200);
    expect(asCase(again)).toEqual(asCase(first));
    await run(s, asCase(first), { type: 'scan' });
    // The erase is now in the command log (COMMAND# item), not the case's last command.
    const later = await send(s, opened.id, 0, { type: 'erase-primary' }, erase);
    expect(later.statusCode).toBe(200);
    expect(asCase(later)).toEqual(asCase(first));
    expect(s.aws.item(NAMES.cases, `CASE#${opened.id}`, `COMMAND#${erase}`)).toBeDefined();
    const primaryDeletes = s.aws.requests.filter((q) => q.action === 'dynamodb:DeleteItem' && q.table === NAMES.customers);
    expect(primaryDeletes).toHaveLength(1);

    const reused = await send(s, opened.id, 1, { type: 'scan' }, erase);
    expect(reused.statusCode).toBe(409);
    expect(body(reused)).toEqual({ code: 'COMMAND_ID_REUSED' });
  });

  it('POST /cases gets 429 CASE_LIMIT_REACHED at MAX_ACTIVE_CASES before any store write, and 201 once leases end (AWS-7)', async () => {
    const s = setup({ env: { create: { MAX_ACTIVE_CASES: '1' } } });
    await open(s);
    const writes = () => s.aws.requests.filter((q) => q.action === 's3:PutObject' || (q.action === 'dynamodb:PutItem' && q.pk !== 'ACTIVE_CASES')).length;
    const before = writes();
    const refused = await s.create(event('POST /cases', { body: '{}' }));
    expect(refused.statusCode).toBe(429);
    expect(body(refused)).toEqual({ code: 'CASE_LIMIT_REACHED' });
    expectClean(refused);
    expect(writes()).toBe(before);
    s.advance(3600 + 60);
    expect((await s.create(event('POST /cases', { body: '{}' }))).statusCode).toBe(201);
  });

  it('two cases are isolated by ID: a command on one touches only its own keys and leaves the other unchanged', async () => {
    const s = setup();
    const a = await open(s);
    const b = await open(s);
    expect(a.id).not.toBe(b.id);
    const seen = s.aws.requests.length;
    await run(s, a, { type: 'erase-primary' });
    for (const q of s.aws.requests.slice(seen)) {
      const where = q.pk ?? q.key ?? '';
      expect(where.includes(b.id), JSON.stringify(q)).toBe(false);
    }
    expect(asCase(await s.get(event('GET /cases/{id}', { id: b.id })))).toEqual(b);
    expect(s.aws.item(NAMES.customers, `CASE#${b.id}`, 'SUBJECT#CUS-0713')).toBeDefined();
  });

  it('a denied evidence read is unreachable, never clear, and its error text stays out of the case', async () => {
    const s = setup();
    const denyExport: Fault = (q) => (q.role === 'VerifierRole' && q.action === 's3:GetObject' && q.key?.endsWith('/exports/customers.csv') ? 'deny' : undefined);
    s.aws.faults.push(denyExport);
    const erased = await run(s, await open(s), { type: 'erase-primary' });
    const r = await send(s, erased.id, erased.revision, { type: 'scan' });
    expect(r.statusCode).toBe(200);
    expectClean(r);
    const scanned = asCase(r);
    expect(finding(scanned, 'export')).toMatchObject({ finding: 'unreachable', checkedAt: null });
    expect(finding(scanned, 'primary').finding).toBe('clear');
    expect(finding(scanned, 'backup').finding).toBe('found');
  });

  it('a failed store write answers 500 INTERNAL_ERROR with no error text and leaves a valid earlier revision (AWS-8)', async () => {
    const s = setup();
    const opened = await open(s);
    const failSave: Fault = (q) => (q.role === 'CommandsRole' && q.action === 'dynamodb:PutItem' && q.sk === 'STATE' ? 'fail' : undefined);
    s.aws.faults.push(failSave);
    const commandId = randomUUID();
    const failed = await send(s, opened.id, 0, { type: 'erase-primary' }, commandId);
    expect(failed.statusCode).toBe(500);
    expect(body(failed)).toEqual({ code: 'INTERNAL_ERROR' });
    expectClean(failed);
    const after = await s.get(event('GET /cases/{id}', { id: opened.id }));
    expect(after.statusCode).toBe(200);
    expect(asCase(after)).toEqual(opened);
    // The handler logged the short code of the failure, not its message.
    expect(s.logs.at(-2)).toEqual({ method: 'POST', route: '/cases/{id}/commands', status: 500, code: 'ValidationException', command: 'erase-primary', case: expect.stringMatching(/^[0-9a-f]{12}$/) });

    s.aws.faults.length = 0;
    const retried = await send(s, opened.id, 0, { type: 'erase-primary' }, commandId);
    expect(retried.statusCode).toBe(200);
    expect(asCase(retried).revision).toBe(1);
  });

  it('sets no cookie and no CORS header; a foreign Origin gets 403 before any store call; no Origin is served (AWS-3, AWS-4)', async () => {
    const s = setup();
    const created = await s.create(event('POST /cases', { body: '{}' }));
    expect(created.statusCode).toBe(201);
    expectClean(created);
    const id = asCase(created).id;
    const seen = s.aws.requests.length;
    const envelope = JSON.stringify({ commandId: randomUUID(), expectedRevision: 0, command: { type: 'erase-primary' } });
    for (const origin of ['https://evil.example', 'null', `${ORIGIN}.evil.example`, 'http://site.afterimage.example']) {
      for (const r of [
        await s.create(event('POST /cases', { body: '{}', origin })),
        await s.get(event('GET /cases/{id}', { id, origin })),
        await s.commands(event('POST /cases/{id}/commands', { id, origin, body: envelope })),
      ]) {
        expect(r.statusCode, origin).toBe(403);
        expect(body(r)).toEqual({ code: 'ORIGIN_NOT_ALLOWED' });
        expectClean(r);
      }
    }
    expect(s.aws.requests.slice(seen)).toEqual([]);
    const noOrigin = await s.get(event('GET /cases/{id}', { id, origin: null }));
    expect(noOrigin.statusCode).toBe(200);
    expectClean(noOrigin);
  });

  it('serves only its own route: another routeKey gets 404 NOT_FOUND with no store call', async () => {
    const s = setup();
    const id = 'C'.repeat(22);
    const wrong: [Lambda, RouteKey][] = [
      [s.get, 'POST /cases/{id}/commands'],
      [s.get, 'POST /cases'],
      [s.create, 'GET /cases/{id}'],
      [s.commands, 'GET /cases/{id}'],
      [s.commands, 'POST /cases'],
    ];
    for (const [lambda, routeKey] of wrong) {
      const r = await lambda(event(routeKey, { id, body: '{}' }));
      expect(r.statusCode, routeKey).toBe(404);
      expect(body(r)).toEqual({ code: 'NOT_FOUND' });
      expectClean(r);
    }
    expect(await s.get({ ...event('GET /cases/{id}', { id }), routeKey: '$default' })).toMatchObject({ statusCode: 404 });
    expect(s.aws.requests).toEqual([]);
  });

  it('log lines hold only allowlisted fields: no case ID, IP address, user agent, cookie, subject or AWS detail (AWS-3, AWS-7)', async () => {
    const s = setup();
    const { opened } = await demo(s);
    await s.get(event('GET /cases/{id}', { id: 'D'.repeat(22) }));
    await s.create(event('POST /cases', { body: 'x'.repeat(MAX_REQUEST_BODY_BYTES + 1) }));
    expect(s.logs.length).toBeGreaterThanOrEqual(8);
    for (const line of s.logs) {
      for (const k of Object.keys(line)) expect(LOG_FIELDS).toContain(k);
      if (line.case !== undefined) expect(line.case).toMatch(/^[0-9a-f]{12}$/);
    }
    expect(s.logs.filter((l) => l.status === 201 || l.status === 200).every((l) => typeof l.case === 'string')).toBe(true);
    const text = JSON.stringify([s.logs, s.replicaLogs]);
    for (const secret of [opened.id, VISITOR.ip, VISITOR.agent, VISITOR.cookie, 'CUS-0713', 'Evelyn', 'arn:', '123456789012', NAMES.cases, NAMES.bucket, ORIGIN]) {
      expect(text.includes(secret), secret).toBe(false);
    }
  });
});

/**
 * Bug condition exploration (restore-verification-integrity-fix task 1, #33, requirements 2.5 to 2.7).
 * EXPECTED TO FAIL ON UNFIXED CODE: the real reader returns ABSENT for these bodies, so the scan sets backup
 * `clear` with a `checkedAt` instead of `unreachable` with `checkedAt: null`.
 */
describe('a snapshot with an unreadable or ambiguous row is unreachable, never clear (#33)', () => {
  const rows = (tag: string): [string, unknown[]][] => [
    ['another subject with this name', [{ subjectId: 'CUS-0999', name: 'Evelyn Marlow', recordTag: 'zzzzzzzz' }]],
    ['another subject with this name, spacing and case changed', [{ subjectId: 'CUS-0999', name: ' evelyn  MARLOW ', recordTag: 'zzzzzzzz' }]],
    ['another subject with this record tag', [{ subjectId: 'CUS-0999', name: 'Other Person', recordTag: tag }]],
    ['a row without subjectId', [{ name: 'Evelyn Marlow', recordTag: tag }]],
    ['a non-object row', [42]],
  ];

  it.each([0, 1, 2, 3, 4])('row set %i: scan gives backup unreachable and restore answers 422 with the case unchanged', async (n) => {
    const s = setup();
    const opened = await open(s);
    const tag = String(s.aws.item(NAMES.customers, `CASE#${opened.id}`, 'SUBJECT#CUS-0713')?.recordTag);
    const erased = await run(s, opened, { type: 'erase-primary' });
    const key = `cases/${opened.id}/snapshots/SNP-0042.json`;
    const [, records] = rows(tag)[n]!;
    const body = JSON.stringify({ snapshotId: 'SNP-0042', caseId: opened.id, synthetic: true, records });
    s.aws.objects.set(key, s.aws.versions(key).map((v) => ({ ...v, body })));

    const scanned = await run(s, erased, { type: 'scan' });
    expect(finding(scanned, 'backup')).toMatchObject({ finding: 'unreachable', checkedAt: null });

    const r = await send(s, opened.id, scanned.revision, { type: 'restore' });
    expect(r.statusCode).toBe(422);
    expect(asCase(await s.get(event('GET /cases/{id}', { id: opened.id })))).toEqual(scanned);
  });
});

/**
 * Restore verification read over the AWS adapters (restore-verification-integrity-fix task 9.7, #32;
 * requirements 2.1 to 2.3, 3.15). Between the import's PutItem and the confirming GetItem, the primary
 * item is overwritten by something other than this import. The confirming read must not report a return,
 * and the response must not carry a version ID, the other command ID or an ARN.
 */
describe('a primary item overwritten after the import never confirms a return (#32)', () => {
  const overwrites: Array<[string, (from: Record<string, any>) => Record<string, any> | undefined]> = [
    ['without restoredFrom', () => undefined],
    ['with restoredFrom naming command restore-other', (from) => ({ M: { ...from.M, commandId: { S: 'restore-other' } } })],
  ];
  it.each(overwrites)('overwritten %s: restore kept, no return, primary unreachable', async (_name, change) => {
    const s = setup();
    const opened = await open(s);
    const erased = await run(s, opened, { type: 'erase-primary' });
    const scanned = await run(s, erased, { type: 'scan' });
    const pk = `CASE#${opened.id}`;
    let imported = false;
    let overwritten = false;
    s.aws.faults.push((q) => {
      if (q.role === 'CommandsRole' && q.action === 'dynamodb:PutItem' && q.table === NAMES.customers) imported = true;
      else if (imported && !overwritten && q.role === 'VerifierRole' && q.action === 'dynamodb:GetItem' && q.table === NAMES.customers) {
        const item = s.aws.item(NAMES.customers, pk, 'SUBJECT#CUS-0713')!;
        const { restoredFrom, ...rest } = item as Record<string, any>;
        const next = change(restoredFrom);
        s.aws.table(NAMES.customers).set(`${pk}|SUBJECT#CUS-0713`, next ? { ...rest, restoredFrom: next } : rest);
        overwritten = true;
      }
      return undefined;
    });
    const restored = await run(s, scanned, { type: 'restore' });
    expect(imported && overwritten).toBe(true);
    expect(restored.events.some((e) => e.kind === 'restore')).toBe(true);
    expect(restored.events.some((e) => e.kind === 'return')).toBe(false);
    expect(finding(restored, 'primary')).toMatchObject({ finding: 'unreachable', checkedAt: null });
    expect(restored.events.at(-1)).toMatchObject({ kind: 'inspection', store: 'primary' });
    // No-leak: no S3 version ID, no other command ID and no ARN in the response or the reloaded case.
    const versionIds = [
      ...s.aws.versions(`cases/${opened.id}/snapshots/SNP-0042.json`),
      ...s.aws.versions(`cases/${opened.id}/exports/customers.csv`),
    ].map((v) => v.versionId);
    expect(versionIds.length).toBeGreaterThan(0);
    const reloaded = await s.get(event('GET /cases/{id}', { id: opened.id }));
    expectClean(reloaded);
    for (const text of [JSON.stringify(restored), reloaded.body]) {
      for (const v of versionIds) expect(text).not.toContain(v);
      expect(text).not.toContain('restore-other');
      expect(text).not.toMatch(/arn:aws|123456789012/);
    }
    expect(s.aws.denied).toEqual([]);
    expect(s.aws.problems).toEqual([]);
  });
});
describe('configuration fails closed (spec 06 task 8.2)', () => {
  const REQUIRED = {
    create: ['FRONTEND_ORIGIN', 'CASES_TABLE', 'CUSTOMERS_TABLE', 'BUCKET_NAME'],
    get: ['FRONTEND_ORIGIN', 'CASES_TABLE'],
    commands: ['FRONTEND_ORIGIN', 'CASES_TABLE', 'CUSTOMERS_TABLE', 'ANALYTICS_TABLE', 'BUCKET_NAME', 'VERIFIER_ROLE_ARN'],
  } as const;
  const ROUTE: Record<keyof typeof REQUIRED, [RouteKey, string]> = {
    create: ['POST /cases', '/cases'],
    get: ['GET /cases/{id}', '/cases/{id}'],
    commands: ['POST /cases/{id}/commands', '/cases/{id}/commands'],
  };

  it.each((Object.keys(REQUIRED) as (keyof typeof REQUIRED)[]).flatMap((lambda) => REQUIRED[lambda].map((name) => [lambda, name] as const)))(
    '%s without %s answers 500 CONFIG_INVALID before any AWS call and logs the variable name only',
    async (lambda, name) => {
      const s = setup({ env: { [lambda]: { [name]: undefined } } });
      const [routeKey, template] = ROUTE[lambda];
      const r = await s[lambda](event(routeKey, { id: 'E'.repeat(22), body: '{}' }));
      expect(r.statusCode).toBe(500);
      expect(body(r)).toEqual({ code: 'CONFIG_INVALID' });
      expectClean(r);
      expect(s.aws.requests).toEqual([]);
      expect(s.logs).toEqual([{ method: routeKey.split(' ')[0], route: template, status: 500, code: `INVALID_${name}` }]);
    },
  );

  it.each(['*', `${ORIGIN}/`, 'http://site.afterimage.example', 'site.afterimage.example', `${ORIGIN},https://evil.example`])(
    'refuses FRONTEND_ORIGIN %j',
    async (origin) => {
      const s = setup({ env: { get: { FRONTEND_ORIGIN: origin } } });
      const r = await s.get(event('GET /cases/{id}', { id: 'E'.repeat(22), origin }));
      expect(r.statusCode).toBe(500);
      expect(body(r)).toEqual({ code: 'CONFIG_INVALID' });
      expect(s.logs.at(-1)?.code).toBe('INVALID_FRONTEND_ORIGIN');
      expect(JSON.stringify(s.logs)).not.toContain('afterimage-kiroween');
    },
  );

  it('refuses an invalid MAX_ACTIVE_CASES on the create-case Lambda', async () => {
    for (const MAX_ACTIVE_CASES of ['0', '2001', 'ten', '-1']) {
      const s = setup({ env: { create: { MAX_ACTIVE_CASES } } });
      const r = await s.create(event('POST /cases', { body: '{}' }));
      expect(r.statusCode).toBe(500);
      expect(s.logs.at(-1)?.code).toBe('INVALID_MAX_ACTIVE_CASES');
      expect(s.aws.requests).toEqual([]);
    }
  });

  it('the exported handlers, built from this process environment without the stack variables, fail closed', async () => {
    for (const name of ['FRONTEND_ORIGIN', 'CASES_TABLE', 'CUSTOMERS_TABLE', 'ANALYTICS_TABLE', 'BUCKET_NAME', 'VERIFIER_ROLE_ARN']) {
      expect(process.env[name]).toBeUndefined();
    }
    const cases: [Lambda, RouteKey][] = [[createCaseDefault, 'POST /cases'], [getCaseDefault, 'GET /cases/{id}'], [postCommandDefault, 'POST /cases/{id}/commands']];
    for (const [lambda, routeKey] of cases) {
      const r = await lambda(event(routeKey, { id: 'E'.repeat(22), body: '{}' }));
      expect(r.statusCode).toBe(500);
      expect(body(r)).toEqual({ code: 'CONFIG_INVALID' });
    }
  });
});
