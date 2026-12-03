/**
 * TEST DOUBLE ONLY. An in-process stand-in for the AWS endpoints that the three route Lambdas and the
 * stream replica call: DynamoDB (the Customers, CustomerAnalytics and Cases tables), S3 (the one versioned
 * bucket) and STS (`AssumeRole`). It plugs into the real AWS SDK v3 clients through their `requestHandler`
 * option, so the SDK builds, signs and parses every call as it would on AWS, but no request leaves the
 * process and no credential chain is used. It is not evidence about AWS.
 *
 * Roles: each Lambda signs with its own static fake key, and the verifier's session key exists only as
 * the answer of the fake `AssumeRole`, so every request is attributed to one role. Each request is checked
 * against `POLICY`, a hand copy of the role table in `infra/README.md` (which
 * `infra/test/afterimage-stack.test.ts` pins against the template). A request outside it gets the access
 * denied error that service would send, and is recorded in `denied`. Two things are assumptions, to be
 * checked on a sandbox (spec 06 task 9): S3 answers 404, not 403, for a missing key or version (the
 * verifier has `s3:ListBucket` under `cases/*`), and `dynamodb:LeadingKeys` matches the key's `pk`.
 *
 * DynamoDB: items are kept in AttributeValue form. Only the condition expressions the adapters send are
 * evaluated; any other expression, operation or request shape is recorded in `problems`, so a test that
 * checks `problems` cannot pass because the fake ignored something. TTL deletion is not modelled (the
 * adapters treat an item past `expiresAt` as absent). Writes to Customers are recorded as stream records
 * (`takeStream`) in the DynamoDB Streams event format, for the replica Lambda.
 *
 * S3: versions per key, newest last. PUT adds a version, DELETE with `versionId` removes that version,
 * GET reads the newest version or the named one.
 */
import { Readable } from 'node:stream';

export const REGION = 'ap-southeast-1';
export const ORIGIN = 'https://afterimage-kiroween.vercel.app';
export const NAMES = Object.freeze({
  customers: 'AfterimageDev-Customers1A2B3C4D-XYZ',
  analytics: 'AfterimageDev-CustomerAnalytics5E6F-XYZ',
  cases: 'AfterimageDev-Cases9A8B7C6D-XYZ',
  bucket: 'afterimagedev-caseobjects1a2b3c4d-xyz',
  verifierRoleArn: 'arn:aws:iam::123456789012:role/AfterimageDev-VerifierRole1A2B-XYZ',
});

/** The environment the stack gives each function (`infra/lib/afterimage-stack.ts`). */
export const ENV = Object.freeze({
  create: Object.freeze({
    FRONTEND_ORIGIN: ORIGIN,
    CASES_TABLE: NAMES.cases,
    CUSTOMERS_TABLE: NAMES.customers,
    BUCKET_NAME: NAMES.bucket,
    MAX_ACTIVE_CASES: '100',
  }),
  get: Object.freeze({ FRONTEND_ORIGIN: ORIGIN, CASES_TABLE: NAMES.cases }),
  commands: Object.freeze({
    FRONTEND_ORIGIN: ORIGIN,
    CASES_TABLE: NAMES.cases,
    CUSTOMERS_TABLE: NAMES.customers,
    ANALYTICS_TABLE: NAMES.analytics,
    BUCKET_NAME: NAMES.bucket,
    VERIFIER_ROLE_ARN: NAMES.verifierRoleArn,
  }),
  replica: Object.freeze({ ANALYTICS_TABLE: NAMES.analytics }),
});

export type LambdaRole = 'CreateCaseRole' | 'GetCaseRole' | 'CommandsRole' | 'ReplicaRole';
export type Role = LambdaRole | 'VerifierRole';

const LAMBDA_KEYS: Readonly<Record<LambdaRole, string>> = {
  CreateCaseRole: 'AKIACREATECASEFAKE01',
  GetCaseRole: 'AKIAGETCASEFAKE00001',
  CommandsRole: 'AKIACOMMANDSFAKE0001',
  ReplicaRole: 'AKIAREPLICAFAKE00001',
};
const VERIFIER_KEY = 'ASIAVERIFIERFAKE0001';
const VERIFIER_TOKEN = 'verifier-session-token-0001';

/** What one request asked for, as IAM would see it. */
export interface Attempt {
  role: Role | 'unknown';
  /** IAM action, such as `dynamodb:GetItem`, `s3:GetObjectVersion` or `sts:AssumeRole`. */
  action: string;
  /** DynamoDB: the table name. */
  table?: string;
  /** DynamoDB: `pk` and `sk` of the key or item. */
  pk?: string;
  sk?: string;
  /** DynamoDB GetItem: whether `ConsistentRead` was true. */
  consistentRead?: boolean;
  /** S3: bucket and object key. */
  bucket?: string;
  key?: string;
  versionId?: string;
  /** STS: the role asked for. */
  roleArn?: string;
}
export interface SeenRequest extends Attempt {
  status: number;
}

/** A test can deny or fail matching requests: `deny` answers access denied, `fail` a non-retryable error. */
export type Fault = (attempt: Attempt) => 'deny' | 'fail' | undefined;

const glob = (pattern: string) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\/]/g, '\\$&')).join('.*')}$`);
const EXPORTS = glob('cases/*/exports/*');
const SNAPSHOTS = glob('cases/*/snapshots/*');
const CASE_OBJECTS = glob('cases/*');

interface Rule {
  actions: readonly string[];
  on: (a: Attempt) => boolean;
}
const onTable = (...tables: string[]) => (a: Attempt) => a.table !== undefined && tables.includes(a.table);
const onObjects = (...patterns: RegExp[]) => (a: Attempt) =>
  a.bucket === NAMES.bucket && a.key !== undefined && patterns.some((p) => p.test(a.key!));

/** Hand copy of the role table in `infra/README.md` ("IAM roles"). Log permissions are not modelled. */
export const POLICY: Readonly<Record<Role, readonly Rule[]>> = {
  CreateCaseRole: [
    { actions: ['dynamodb:PutItem'], on: onTable(NAMES.customers) },
    { actions: ['dynamodb:PutItem'], on: onTable(NAMES.cases) },
    { actions: ['dynamodb:GetItem'], on: (a) => a.table === NAMES.cases && a.pk === 'ACTIVE_CASES' },
    { actions: ['s3:PutObject'], on: onObjects(EXPORTS, SNAPSHOTS) },
  ],
  GetCaseRole: [{ actions: ['dynamodb:GetItem'], on: onTable(NAMES.cases) }],
  CommandsRole: [
    { actions: ['dynamodb:GetItem', 'dynamodb:PutItem'], on: onTable(NAMES.cases) },
    { actions: ['dynamodb:DeleteItem', 'dynamodb:PutItem'], on: onTable(NAMES.customers) },
    { actions: ['dynamodb:DeleteItem'], on: onTable(NAMES.analytics) },
    { actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'], on: onObjects(EXPORTS) },
    { actions: ['s3:GetObjectVersion', 's3:DeleteObjectVersion'], on: onObjects(SNAPSHOTS) },
    { actions: ['sts:AssumeRole'], on: (a) => a.roleArn === NAMES.verifierRoleArn },
  ],
  VerifierRole: [
    { actions: ['dynamodb:GetItem'], on: onTable(NAMES.customers, NAMES.analytics) },
    { actions: ['s3:GetObject', 's3:GetObjectVersion'], on: onObjects(CASE_OBJECTS) },
  ],
  ReplicaRole: [{ actions: ['dynamodb:PutItem'], on: onTable(NAMES.analytics) }],
};

export function allowed(attempt: Attempt): boolean {
  if (attempt.role === 'unknown') return false;
  return POLICY[attempt.role].some((rule) => rule.actions.includes(attempt.action) && rule.on(attempt));
}

type AV = Record<string, unknown>;
type Item = Record<string, AV>;

interface FakeResponse {
  statusCode: number;
  headers?: Record<string, string>;
  body?: string;
}

interface HttpRequestLike {
  method: string;
  hostname: string;
  path: string;
  query?: Record<string, unknown>;
  headers: Record<string, string>;
  body?: unknown;
}

async function text(body: unknown): Promise<string> {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return body;
  if (body instanceof Uint8Array) return Buffer.from(body).toString('utf8');
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Buffer | string>) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

/** Decodes an `aws-chunked` body (`<hex size>[;ext]\r\n<data>\r\n` ... `0\r\n<trailers>`). */
function unchunk(raw: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const eol = raw.indexOf('\r\n', at);
    if (eol < 0) return out;
    const size = Number.parseInt(raw.slice(at, eol).split(';')[0]!, 16);
    if (!Number.isFinite(size) || size === 0) return out;
    out += raw.slice(eol + 2, eol + 2 + size);
    at = eol + 2 + size + 2;
  }
}

const json = (statusCode: number, body: unknown): FakeResponse => ({
  statusCode,
  headers: { 'content-type': 'application/x-amz-json-1.0' },
  body: JSON.stringify(body),
});
const xml = (statusCode: number, body: string, headers: Record<string, string> = {}): FakeResponse => ({
  statusCode,
  headers: { 'content-type': 'application/xml', ...headers },
  body,
});
// AWS error text names ARNs and accounts. The Lambdas must never pass it on.
const DENIED_TEXT = 'User: arn:aws:sts::123456789012:assumed-role/AfterimageDev-Role/x is not authorized to perform this action';
const dynamoDenied = () => json(400, { __type: 'com.amazon.coral.service#AccessDeniedException', message: DENIED_TEXT });
const dynamoFailed = () => json(400, { __type: 'com.amazon.coral.validate#ValidationException', message: `${DENIED_TEXT} (failed)` });
const s3Error = (status: number, code: string) =>
  xml(status, `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${DENIED_TEXT}</Message><RequestId>r</RequestId></Error>`);
const stsDenied = () =>
  xml(403, `<ErrorResponse><Error><Type>Sender</Type><Code>AccessDenied</Code><Message>${DENIED_TEXT}</Message></Error><RequestId>r</RequestId></ErrorResponse>`);

const attr = (item: Item | undefined, name: string | undefined) => (item && name !== undefined ? item[name] : undefined);
const num = (v: AV | undefined) => (v && typeof v.N === 'string' ? Number(v.N) : undefined);

export class FakeAwsHttp {
  /** Every request in order, with the role that signed it and the status it got. */
  readonly requests: SeenRequest[] = [];
  /** Requests the policy refused. Empty after any run that stays within the roles. */
  readonly denied: Attempt[] = [];
  /** Requests the fake does not support. Must stay empty. */
  readonly problems: string[] = [];
  readonly faults: Fault[] = [];
  readonly tables = new Map<string, Map<string, Item>>();
  readonly objects = new Map<string, { versionId: string; body: string; contentType: string }[]>();
  private stream: unknown[] = [];
  private sequence = 0n;
  private nextVersion = 0;

  /** Static credentials of one Lambda's role. */
  credentials(role: LambdaRole) {
    return { accessKeyId: LAMBDA_KEYS[role], secretAccessKey: `${role}-fake-secret` };
  }

  /** The SDK `requestHandler` that answers every call in-process. */
  get requestHandler(): never {
    const handler = {
      handle: async (request: HttpRequestLike) => {
        const r = await this.answer(request);
        return {
          response: { statusCode: r.statusCode, headers: r.headers ?? {}, body: Readable.from([Buffer.from(r.body ?? '')]) },
        };
      },
      updateHttpClientConfig() {},
      httpHandlerConfigs() {
        return {};
      },
    };
    return handler as never;
  }

  table(name: string): Map<string, Item> {
    let t = this.tables.get(name);
    if (!t) this.tables.set(name, (t = new Map()));
    return t;
  }

  item(name: string, pk: string, sk: string): Item | undefined {
    return this.table(name).get(`${pk}|${sk}`);
  }

  versions(key: string) {
    return this.objects.get(key) ?? [];
  }

  /** Stream records of Customers writes since the last call, oldest first, in the DynamoDB Streams format. */
  takeStream(): unknown[] {
    const out = this.stream;
    this.stream = [];
    return out;
  }

  /** A copy of every stored item and object version, to compare before and after a read-only call. */
  snapshot(): string {
    const tables = [...this.tables].map(([name, items]) => [name, [...items].sort()]);
    return JSON.stringify({ tables, objects: [...this.objects].sort() });
  }

  private roleOf(headers: Record<string, string>): Role | 'unknown' {
    const key = /Credential=([A-Z0-9]+)\//.exec(headers.authorization ?? '')?.[1];
    if (key === VERIFIER_KEY) return headers['x-amz-security-token'] === VERIFIER_TOKEN ? 'VerifierRole' : 'unknown';
    const found = (Object.entries(LAMBDA_KEYS) as [LambdaRole, string][]).find(([, k]) => k === key);
    // A Lambda role key with a session token would mean temporary credentials were mixed up.
    return found && headers['x-amz-security-token'] === undefined ? found[0] : 'unknown';
  }

  private async answer(request: HttpRequestLike): Promise<FakeResponse> {
    const headers = Object.fromEntries(Object.entries(request.headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
    let body = await text(request.body);
    if ((headers['content-encoding'] ?? '').includes('aws-chunked')) body = unchunk(body);
    const role = this.roleOf(headers);
    const host = request.hostname;
    if (host.startsWith('dynamodb.')) return this.dynamo(role, headers, body);
    if (host.startsWith('sts.')) return this.sts(role, body);
    if (host.startsWith(`${NAMES.bucket}.s3.`)) return this.s3(role, request, headers, body);
    this.problems.push(`unknown host ${host}`);
    return { statusCode: 500 };
  }

  /** Records the attempt, applies faults and the policy. Returns the refusal, or undefined to go on. */
  private gate(attempt: Attempt, deny: () => FakeResponse, fail: () => FakeResponse): FakeResponse | undefined {
    const fault = this.faults.map((f) => f(attempt)).find((x) => x !== undefined);
    let refusal: FakeResponse | undefined;
    if (fault === 'deny' || !allowed(attempt)) {
      if (fault !== 'deny') this.denied.push(attempt);
      refusal = deny();
    } else if (fault === 'fail') {
      refusal = fail();
    }
    if (refusal) this.requests.push({ ...attempt, status: refusal.statusCode });
    return refusal;
  }

  private done(attempt: Attempt, r: FakeResponse): FakeResponse {
    this.requests.push({ ...attempt, status: r.statusCode });
    return r;
  }

  // ---- DynamoDB ----

  private dynamo(role: Role | 'unknown', headers: Record<string, string>, raw: string): FakeResponse {
    const op = /^DynamoDB_20120810\.(\w+)$/.exec(headers['x-amz-target'] ?? '')?.[1] ?? 'Unknown';
    let input: Record<string, any>;
    try {
      input = JSON.parse(raw) as Record<string, any>;
    } catch {
      this.problems.push('dynamodb body is not JSON');
      return json(400, { __type: 'SerializationException' });
    }
    const keySource: Item | undefined = op === 'PutItem' ? input.Item : input.Key;
    const attempt: Attempt = {
      role,
      action: `dynamodb:${op}`,
      table: input.TableName,
      pk: keySource?.pk?.S as string | undefined,
      sk: keySource?.sk?.S as string | undefined,
      ...(op === 'GetItem' ? { consistentRead: input.ConsistentRead === true } : {}),
    };
    const refused = this.gate(attempt, dynamoDenied, dynamoFailed);
    if (refused) return refused;
    if (typeof attempt.pk !== 'string' || typeof attempt.sk !== 'string') {
      this.problems.push(`${op} without a string pk and sk`);
      return this.done(attempt, json(400, { __type: 'com.amazon.coral.validate#ValidationException', message: 'key' }));
    }
    const rows = this.table(input.TableName);
    const id = `${attempt.pk}|${attempt.sk}`;
    const existing = rows.get(id);
    switch (op) {
      case 'GetItem':
        return this.done(attempt, json(200, existing ? { Item: existing } : {}));
      case 'PutItem': {
        if (!this.conditionHolds(input, existing)) {
          return this.done(attempt, json(400, {
            __type: 'com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException',
            message: 'The conditional request failed',
          }));
        }
        const next = structuredClone(input.Item) as Item;
        rows.set(id, next);
        if (input.TableName === NAMES.customers) this.record(existing ? 'MODIFY' : 'INSERT', next, existing);
        return this.done(attempt, json(200, {}));
      }
      case 'DeleteItem':
        if (input.ConditionExpression !== undefined) this.problems.push('conditional DeleteItem');
        rows.delete(id);
        if (existing && input.TableName === NAMES.customers) this.record('REMOVE', undefined, existing);
        return this.done(attempt, json(200, {}));
      default:
        this.problems.push(`unsupported DynamoDB operation ${op}`);
        return this.done(attempt, json(400, { __type: 'UnknownOperationException' }));
    }
  }

  private conditionHolds(input: Record<string, any>, existing: Item | undefined): boolean {
    const expr: unknown = input.ConditionExpression;
    const names: Record<string, string> = input.ExpressionAttributeNames ?? {};
    const values: Record<string, AV> = input.ExpressionAttributeValues ?? {};
    const exactly = (n: string[], v: string[]) => {
      const ok = Object.keys(names).sort().join() === [...n].sort().join() && Object.keys(values).sort().join() === [...v].sort().join();
      if (!ok) this.problems.push(`expression attributes do not match ${String(expr)}`);
    };
    switch (expr) {
      case undefined:
        exactly([], []);
        return true;
      case 'attribute_not_exists(#pk)':
        exactly(['#pk'], []);
        return existing === undefined;
      case '#version = :version':
        exactly(['#version'], [':version']);
        return existing !== undefined && num(attr(existing, names['#version'])) === num(values[':version']);
      case '#revision = :expected AND #expiresAt > :now': {
        exactly(['#revision', '#expiresAt'], [':expected', ':now']);
        const expiresAt = num(attr(existing, names['#expiresAt']));
        return (
          existing !== undefined &&
          num(attr(existing, names['#revision'])) === num(values[':expected']) &&
          expiresAt !== undefined &&
          expiresAt > num(values[':now'])!
        );
      }
      case 'attribute_not_exists(#seq) OR #seq < :seq': {
        exactly(['#seq'], [':seq']);
        const held = attr(existing, names['#seq']);
        return held === undefined || String(held.S) < String(values[':seq']?.S);
      }
      default:
        this.problems.push(`unsupported condition ${String(expr)}`);
        return false;
    }
  }

  private record(eventName: 'INSERT' | 'MODIFY' | 'REMOVE', next: Item | undefined, previous: Item | undefined): void {
    this.sequence += 1n;
    const keys = next ?? previous!;
    this.stream.push({
      eventID: `fake-${this.sequence}`,
      eventName,
      eventVersion: '1.1',
      eventSource: 'aws:dynamodb',
      awsRegion: REGION,
      dynamodb: {
        Keys: { pk: keys.pk, sk: keys.sk },
        ...(next ? { NewImage: structuredClone(next) } : {}),
        ...(previous ? { OldImage: structuredClone(previous) } : {}),
        SequenceNumber: String(10n ** 20n + this.sequence),
        StreamViewType: 'NEW_AND_OLD_IMAGES',
      },
    });
  }

  // ---- STS ----

  private sts(role: Role | 'unknown', raw: string): FakeResponse {
    const form = new URLSearchParams(raw);
    const attempt: Attempt = { role, action: `sts:${form.get('Action') ?? 'Unknown'}`, roleArn: form.get('RoleArn') ?? undefined };
    const refused = this.gate(attempt, stsDenied, stsDenied);
    if (refused) return refused;
    if (form.get('RoleSessionName') !== 'afterimage-verifier') this.problems.push('unexpected STS session name');
    return this.done(attempt, xml(200,
      '<AssumeRoleResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><AssumeRoleResult><Credentials>' +
        `<AccessKeyId>${VERIFIER_KEY}</AccessKeyId><SecretAccessKey>verifier-fake-secret</SecretAccessKey>` +
        `<SessionToken>${VERIFIER_TOKEN}</SessionToken><Expiration>2099-01-01T00:00:00Z</Expiration></Credentials>` +
        '<AssumedRoleUser><Arn>arn:aws:sts::123456789012:assumed-role/AfterimageDev-VerifierRole1A2B-XYZ/afterimage-verifier</Arn>' +
        '<AssumedRoleId>AROAFAKE:afterimage-verifier</AssumedRoleId></AssumedRoleUser></AssumeRoleResult>' +
        '<ResponseMetadata><RequestId>r</RequestId></ResponseMetadata></AssumeRoleResponse>',
    ));
  }

  // ---- S3 ----

  private s3(role: Role | 'unknown', request: HttpRequestLike, headers: Record<string, string>, body: string): FakeResponse {
    const key = request.path.replace(/^\//, '').split('/').map(decodeURIComponent).join('/');
    const rawVersion = request.query?.versionId;
    const versionId = typeof rawVersion === 'string' ? rawVersion : undefined;
    const action =
      request.method === 'PUT' ? 's3:PutObject'
        : request.method === 'GET' ? (versionId === undefined ? 's3:GetObject' : 's3:GetObjectVersion')
          : request.method === 'DELETE' ? (versionId === undefined ? 's3:DeleteObject' : 's3:DeleteObjectVersion')
            : `s3:${request.method}`;
    const attempt: Attempt = { role, action, bucket: NAMES.bucket, key, ...(versionId === undefined ? {} : { versionId }) };
    const refused = this.gate(attempt, () => s3Error(403, 'AccessDenied'), () => s3Error(500, 'InternalError'));
    if (refused) return refused;
    const all = this.versions(key);
    switch (action) {
      case 's3:PutObject': {
        const version = { versionId: `fake-version-${++this.nextVersion}`, body, contentType: headers['content-type'] ?? 'binary/octet-stream' };
        this.objects.set(key, [...all, version]);
        return this.done(attempt, { statusCode: 200, headers: { 'x-amz-version-id': version.versionId, etag: `"${this.nextVersion}"` } });
      }
      case 's3:GetObject':
      case 's3:GetObjectVersion': {
        const found = versionId === undefined ? all.at(-1) : all.find((v) => v.versionId === versionId);
        if (!found) return this.done(attempt, s3Error(404, versionId === undefined ? 'NoSuchKey' : 'NoSuchVersion'));
        return this.done(attempt, {
          statusCode: 200,
          headers: { 'content-type': found.contentType, 'x-amz-version-id': found.versionId, 'content-length': String(Buffer.byteLength(found.body)) },
          body: found.body,
        });
      }
      case 's3:DeleteObjectVersion':
        this.objects.set(key, all.filter((v) => v.versionId !== versionId));
        return this.done(attempt, { statusCode: 204, headers: { 'x-amz-version-id': versionId! } });
      default:
        this.problems.push(`unsupported S3 request ${request.method} ${action}`);
        return this.done(attempt, s3Error(501, 'NotImplemented'));
    }
  }
}
