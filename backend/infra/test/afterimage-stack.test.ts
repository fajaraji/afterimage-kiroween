/**
 * Template tests for the Afterimage dev stack (spec 06 tasks 3 to 8 and 10.1; AWS-1, AWS-3, AWS-4, AWS-6, AWS-7,
 * AWS-9, AWS-11). These inspect the synthesized CloudFormation only. They prove nothing about a deployed stack.
 */
import { App } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { defineAfterimageApp } from '../lib/app';
import { API_THROTTLE, AfterimageStack, LAMBDA_BUNDLING, MAX_ACTIVE_CASES, TTL_ATTRIBUTE } from '../lib/afterimage-stack';
import { BUDGET_EMAIL_CONTEXT, BUDGET_USD_CONTEXT, parseBudgetEmail, parseBudgetUsd } from '../lib/budget';
import { FRONTEND_ORIGIN_CONTEXT, parseFrontendOrigin } from '../lib/frontend-origin';
import { parseSiteDomain } from '../lib/site-domain';

const ORIGIN = 'https://site.afterimage.example';
/** Fictional address on a reserved example domain (RFC 2606). Never put a real address in tests or docs. */
const BUDGET_EMAIL = 'owner@example.com';
/** Differs from the cdk.json default (5) so the tests can tell the configured amount from the default. */
const BASE_PROPS = { frontendOrigin: ORIGIN, budgetUsd: 7, budgetEmail: BUDGET_EMAIL } as const;

type Json = Record<string, any>;

/** Skip esbuild bundling in tests; `npm run synth` bundles the entry points for real. */
const testApp = (context: Record<string, unknown> = {}) => new App({ context: { 'aws:cdk:bundling-stacks': [], ...context } });

function synth(frontendOrigin = ORIGIN): { stack: AfterimageStack; template: Template; json: Json } {
  const stack = new AfterimageStack(testApp(), 'TestStack', { ...BASE_PROPS, frontendOrigin });
  const template = Template.fromStack(stack);
  return { stack, template, json: template.toJSON() };
}

/** Strips the 8-character hash CDK appends to logical IDs, so `Customers1A2B3C4D` reads as `Customers`. */
const constructId = (logicalId: string) => logicalId.replace(/[0-9A-F]{8}$/, '');

/** Renders intrinsic functions to readable strings, e.g. `{Fn::GetAtt:[CasesX,Arn]}` -> `Cases.Arn`. */
function render(value: unknown): string {
  if (typeof value === 'string') return value;
  const v = value as Json;
  if (v['Fn::Join']) return (v['Fn::Join'][1] as unknown[]).map(render).join(v['Fn::Join'][0]);
  if (v['Fn::GetAtt']) return `${constructId(v['Fn::GetAtt'][0])}.${v['Fn::GetAtt'][1]}`;
  if (v.Ref) return `${constructId(v.Ref)}`;
  return JSON.stringify(value);
}

const list = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

function resourcesOf(json: Json, type: string): [string, Json][] {
  return Object.entries(json.Resources as Json).filter(([, r]) => r.Type === type) as [string, Json][];
}

/** The one resource of a type whose construct ID is `name`, as `[logicalId, resource]`. */
function resourceNamed(json: Json, type: string, name: string): [string, Json] {
  const found = resourcesOf(json, type).filter(([id]) => constructId(id) === name);
  expect(found, `${type} ${name}`).toHaveLength(1);
  return found[0]!;
}

/** Statements of the bucket policy attached to the bucket with this logical ID. */
function bucketPolicyStatements(json: Json, bucketId: string): Json[] {
  const policies = resourcesOf(json, 'AWS::S3::BucketPolicy').filter(([, p]) => p.Properties.Bucket?.Ref === bucketId);
  expect(policies, `bucket policy of ${bucketId}`).toHaveLength(1);
  return list(policies[0]![1].Properties.PolicyDocument.Statement as Json[]);
}

function roleLogicalId(json: Json, name: string): string {
  const ids = resourcesOf(json, 'AWS::IAM::Role').map(([id]) => id).filter((id) => constructId(id) === name);
  expect(ids, `role ${name}`).toHaveLength(1);
  return ids[0]!;
}

/** Every identity-policy statement attached to a role (CDK default policies plus inline policies). */
function statementsOf(json: Json, roleName: string): Json[] {
  const roleId = roleLogicalId(json, roleName);
  const attached = resourcesOf(json, 'AWS::IAM::Policy')
    .filter(([, p]) => list(p.Properties.Roles).some((r: Json) => r.Ref === roleId))
    .flatMap(([, p]) => list(p.Properties.PolicyDocument.Statement) as Json[]);
  const inline = list(json.Resources[roleId].Properties.Policies as Json[]).flatMap((p) => list(p.PolicyDocument.Statement) as Json[]);
  return [...attached, ...inline];
}

/** Sorted `action resource` pairs for a role's Allow statements. */
function permissionsOf(json: Json, roleName: string): string[] {
  const out: string[] = [];
  for (const s of statementsOf(json, roleName)) {
    expect(s.Effect, `${roleName} has only Allow statements`).toBe('Allow');
    for (const action of list(s.Action as string[])) for (const r of list(s.Resource)) out.push(`${action} ${render(r)}`);
  }
  return out.sort();
}

function functionForRole(json: Json, roleName: string): Json {
  const roleId = roleLogicalId(json, roleName);
  const fns = resourcesOf(json, 'AWS::Lambda::Function').filter(([, f]) => f.Properties.Role?.['Fn::GetAtt']?.[0] === roleId);
  expect(fns, `function for ${roleName}`).toHaveLength(1);
  return fns[0]![1];
}

/** Every policy statement in the template, from identity, trust, bucket and Lambda resource policies. */
function allStatements(json: Json): Json[] {
  const out: Json[] = [];
  for (const [, r] of Object.entries(json.Resources as Json) as [string, Json][]) {
    const p = r.Properties ?? {};
    if (r.Type === 'AWS::IAM::Policy' || r.Type === 'AWS::S3::BucketPolicy') out.push(...list(p.PolicyDocument.Statement as Json[]));
    if (r.Type === 'AWS::IAM::Role') {
      out.push(...list(p.AssumeRolePolicyDocument.Statement as Json[]));
      for (const inline of list(p.Policies as Json[])) out.push(...list(inline.PolicyDocument.Statement as Json[]));
    }
    if (r.Type === 'AWS::Lambda::Permission') out.push({ Effect: 'Allow', Action: p.Action });
  }
  return out;
}

const LOGS = (group: string) => [`logs:CreateLogStream ${group}.Arn`, `logs:PutLogEvents ${group}.Arn`];

/** The complete IAM allowlist. Any permission change in tasks 4 to 7 must update this table on purpose. */
const EXPECTED_PERMISSIONS: Record<string, string[]> = {
  CreateCaseRole: [
    'dynamodb:PutItem Customers.Arn',
    // Task 7: reads the active-case lease item (partition ACTIVE_CASES only, see the IAM tests).
    'dynamodb:GetItem Cases.Arn',
    // Task 8.3: no UpdateItem. Case state and the lease item are written with conditional PutItem only.
    'dynamodb:PutItem Cases.Arn',
    's3:PutObject CaseObjects.Arn/cases/*/exports/*',
    's3:PutObject CaseObjects.Arn/cases/*/snapshots/*',
    ...LOGS('CreateCaseLogs'),
  ],
  GetCaseRole: ['dynamodb:GetItem Cases.Arn', ...LOGS('GetCaseLogs')],
  CommandsRole: [
    'dynamodb:GetItem Cases.Arn',
    // Task 8.3: no UpdateItem, as for CreateCaseRole.
    'dynamodb:PutItem Cases.Arn',
    'dynamodb:DeleteItem Customers.Arn',
    'dynamodb:PutItem Customers.Arn',
    'dynamodb:DeleteItem CustomerAnalytics.Arn',
    's3:DeleteObject CaseObjects.Arn/cases/*/exports/*',
    's3:DeleteObjectVersion CaseObjects.Arn/cases/*/exports/*',
    's3:GetObjectVersion CaseObjects.Arn/cases/*/snapshots/*',
    's3:DeleteObjectVersion CaseObjects.Arn/cases/*/snapshots/*',
    'sts:AssumeRole VerifierRole.Arn',
    ...LOGS('CommandsLogs'),
  ],
  VerifierRole: [
    'dynamodb:GetItem Customers.Arn',
    'dynamodb:GetItem CustomerAnalytics.Arn',
    's3:GetObject CaseObjects.Arn/cases/*',
    's3:GetObjectVersion CaseObjects.Arn/cases/*',
    's3:ListBucket CaseObjects.Arn',
    's3:ListBucketVersions CaseObjects.Arn',
  ],
  ReplicaRole: [
    'dynamodb:DescribeStream Customers.StreamArn',
    'dynamodb:GetRecords Customers.StreamArn',
    'dynamodb:GetShardIterator Customers.StreamArn',
    'dynamodb:ListStreams Customers.Arn/stream/*',
    // Task 6: the replica applies a REMOVE as a conditional PutItem of a tombstone, so it needs no DeleteItem.
    'dynamodb:PutItem CustomerAnalytics.Arn',
    ...LOGS('ReplicaLogs'),
  ],
};

const WRITE_ACTIONS = /^(dynamodb:(PutItem|UpdateItem|DeleteItem|BatchWriteItem)|s3:(PutObject|DeleteObject|DeleteObjectVersion|RestoreObject))$/;

let json: Json;
let template: Template;
let stack: AfterimageStack;

beforeAll(() => {
  ({ json, template, stack } = synth());
}, 120_000);

describe('frontend origin (AWS-4)', () => {
  it.each([ORIGIN, 'http://localhost:3000', 'http://127.0.0.1:3000'])('accepts the exact origin %s', (origin) => {
    expect(parseFrontendOrigin(origin)).toBe(origin);
  });

  it.each([undefined, '', '*', 'https://*.afterimage.example', `${ORIGIN}/`, `${ORIGIN}/app`, 'http://afterimage.example.org', 'ftp://localhost', 'null'])(
    'rejects %s',
    (origin) => {
      expect(() => parseFrontendOrigin(origin)).toThrow(/frontend origin/i);
    },
  );

  it('the stack refuses to synthesize with a wildcard origin', () => {
    expect(() => synth('*')).toThrow(/frontend origin/i);
  });
});

describe('resources (AWS-1)', () => {
  it('is environment-agnostic, so synth needs no account, region or credentials (AWS-9)', () => {
    expect(stack.environment).toBe('aws://unknown-account/unknown-region');
  });

  it('defines three on-demand tables keyed by pk and sk with a TTL attribute', () => {
    const tables = resourcesOf(json, 'AWS::DynamoDB::Table');
    expect(tables.map(([id]) => constructId(id)).sort()).toEqual(['Cases', 'CustomerAnalytics', 'Customers']);
    for (const [, t] of tables) {
      expect(t.Properties.BillingMode).toBe('PAY_PER_REQUEST');
      expect(t.Properties.KeySchema).toEqual([
        { AttributeName: 'pk', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ]);
      expect(t.Properties.TimeToLiveSpecification).toEqual({ AttributeName: TTL_ATTRIBUTE, Enabled: true });
    }
  });

  it('streams only the customers table, with old and new images for the replica', () => {
    const streamed = resourcesOf(json, 'AWS::DynamoDB::Table').filter(([, t]) => t.Properties.StreamSpecification);
    expect(streamed.map(([id]) => constructId(id))).toEqual(['Customers']);
    expect(streamed[0]![1].Properties.StreamSpecification).toEqual({ StreamViewType: 'NEW_AND_OLD_IMAGES' });
  });

  it('defines one versioned, private, encrypted case bucket that only accepts TLS', () => {
    // Two buckets in all: the case bucket here and the site bucket of task 10.1 (see "frontend hosting").
    expect(resourcesOf(json, 'AWS::S3::Bucket').map(([id]) => constructId(id)).sort()).toEqual(['CaseObjects', 'SiteBucket']);
    const [bucketId, bucket] = resourceNamed(json, 'AWS::S3::Bucket', 'CaseObjects');
    const p = bucket.Properties;
    expect(p.VersioningConfiguration).toEqual({ Status: 'Enabled' });
    expect(p.PublicAccessBlockConfiguration).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
    expect(p.BucketEncryption.ServerSideEncryptionConfiguration).toEqual([{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }]);
    const statements = bucketPolicyStatements(json, bucketId);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatchObject({ Effect: 'Deny', Action: 's3:*', Condition: { Bool: { 'aws:SecureTransport': 'false' } } });
  });

  it('expires leftover case objects and versions so the retained bucket drains itself', () => {
    const [, bucket] = resourceNamed(json, 'AWS::S3::Bucket', 'CaseObjects');
    expect(bucket.DeletionPolicy).toBe('Retain');
    const rules = bucket.Properties.LifecycleConfiguration.Rules as Json[];
    expect(rules.every((r) => r.Prefix === 'cases/' && r.Status === 'Enabled')).toBe(true);
    expect(rules.find((r) => r.ExpirationInDays === 1)).toMatchObject({
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
      AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
    });
    expect(rules.find((r) => r.ExpiredObjectDeleteMarker === true)).toBeDefined();
  });

  it('routes exactly the three contract routes, each to its own function', () => {
    const routes = resourcesOf(json, 'AWS::ApiGatewayV2::Route').map(([, r]) => r.Properties.RouteKey);
    expect(routes.sort()).toEqual(['GET /cases/{id}', 'POST /cases', 'POST /cases/{id}/commands']);
    const uris = resourcesOf(json, 'AWS::ApiGatewayV2::Integration').map(([, i]) => render(i.Properties.IntegrationUri));
    expect(new Set(uris).size).toBe(3);
    expect(resourcesOf(json, 'AWS::ApiGatewayV2::Api')).toHaveLength(1);
  });

  it('allows CORS only for the exact frontend origin, GET/POST/OPTIONS, Content-Type and credentials (AWS-4)', () => {
    const [, api] = resourcesOf(json, 'AWS::ApiGatewayV2::Api')[0]!;
    const cors = api.Properties.CorsConfiguration;
    expect(cors.AllowOrigins).toEqual([ORIGIN]);
    expect([...cors.AllowMethods].sort()).toEqual(['GET', 'OPTIONS', 'POST']);
    expect(cors.AllowHeaders).toEqual(['Content-Type']);
    expect(cors.AllowCredentials).toBe(true);
    expect(cors.ExposeHeaders).toBeUndefined();
  });

  it('throttles the default stage and writes no access logs, which would hold caller IPs (AWS-3)', () => {
    // Reviewed values (spec 06 task 7; burst lowered from 20 in task 9). A change here is a deliberate change of the abuse limit.
    expect(API_THROTTLE).toEqual({ rateLimit: 10, burstLimit: 10 });
    const stages = resourcesOf(json, 'AWS::ApiGatewayV2::Stage');
    expect(stages).toHaveLength(1);
    const p = stages[0]![1].Properties;
    expect(p.StageName).toBe('$default');
    expect(p.AutoDeploy).toBe(true);
    expect(p.DefaultRouteSettings).toMatchObject({
      ThrottlingRateLimit: API_THROTTLE.rateLimit,
      ThrottlingBurstLimit: API_THROTTLE.burstLimit,
    });
    expect(p.AccessLogSettings).toBeUndefined();
  });

  it('runs four Node.js 22 functions, each logging to its own group kept for 7 days', () => {
    const fns = resourcesOf(json, 'AWS::Lambda::Function');
    expect(fns).toHaveLength(4);
    const groups = new Map(resourcesOf(json, 'AWS::Logs::LogGroup'));
    expect(groups.size).toBe(4);
    for (const [, g] of groups) expect(g.Properties.RetentionInDays).toBe(7);
    const used = new Set<string>();
    for (const [, f] of fns) {
      expect(f.Properties.Runtime).toBe('nodejs22.x');
      const ref = f.Properties.LoggingConfig.LogGroup.Ref as string;
      expect(groups.has(ref)).toBe(true);
      used.add(ref);
    }
    expect(used.size).toBe(4);
  });

  it('keeps every log group in the template for 7 days and leaves no way to create one without retention (spec 06 task 8)', () => {
    const types = Object.values(json.Resources as Json).map((r: Json) => r.Type as string);
    // Only plain log groups: no LogRetention custom resource, no subscription filters or other log resources.
    expect([...new Set(types.filter((t) => /^(AWS::Logs::|Custom::LogRetention)/.test(t)))]).toEqual(['AWS::Logs::LogGroup']);
    for (const [id, g] of resourcesOf(json, 'AWS::Logs::LogGroup')) {
      expect(g.Properties.RetentionInDays, id).toBe(7);
      expect(g.DeletionPolicy, id).toBe('Delete');
    }
    // Lambda writes to /aws/lambda/<name> with no retention if it may create that group itself. No role can.
    for (const s of allStatements(json).filter((x) => x.Effect === 'Allow')) {
      for (const action of list(s.Action as string[])) expect(action).not.toMatch(/^logs:(CreateLogGroup|PutRetentionPolicy|DeleteRetentionPolicy)$/);
    }
    // The stage writes no access logs (AWS-3), so it needs no log group either.
    expect(resourcesOf(json, 'AWS::ApiGatewayV2::Stage')[0]![1].Properties.AccessLogSettings).toBeUndefined();
  });

  it('bundles every function for Node.js 22 and leaves @aws-sdk/* to the runtime (spec 06 task 4)', () => {
    expect(LAMBDA_BUNDLING).toEqual({ minify: true, sourceMap: false, target: 'node22', externalModules: ['@aws-sdk/*'] });
  });

  it('gives each function only the resource names it needs, from the stack, never from the client', () => {
    const envOf = (role: string) => Object.keys(functionForRole(json, role).Properties.Environment?.Variables ?? {}).sort();
    expect(envOf('CreateCaseRole')).toEqual(['BUCKET_NAME', 'CASES_TABLE', 'CUSTOMERS_TABLE', 'FRONTEND_ORIGIN', 'MAX_ACTIVE_CASES']);
    expect(envOf('GetCaseRole')).toEqual(['CASES_TABLE', 'FRONTEND_ORIGIN']);
    expect(envOf('CommandsRole')).toEqual(['ANALYTICS_TABLE', 'BUCKET_NAME', 'CASES_TABLE', 'CUSTOMERS_TABLE', 'FRONTEND_ORIGIN', 'VERIFIER_ROLE_ARN']);
    expect(envOf('ReplicaRole')).toEqual(['ANALYTICS_TABLE']);
  });

  it('gives the three route functions the same exact origin as the CORS configuration (spec 06 task 8.2, AWS-4)', () => {
    for (const role of ['CreateCaseRole', 'GetCaseRole', 'CommandsRole']) {
      expect(functionForRole(json, role).Properties.Environment.Variables.FRONTEND_ORIGIN, role).toBe(ORIGIN);
    }
    const local = synth('http://localhost:3000').json;
    expect(functionForRole(local, 'GetCaseRole').Properties.Environment.Variables.FRONTEND_ORIGIN).toBe('http://localhost:3000');
  });

  it('sets the global active-case cap on the create-case function, and refuses an invalid cap (spec 06 task 7, AWS-7)', () => {
    expect(MAX_ACTIVE_CASES).toBe(100);
    expect(functionForRole(json, 'CreateCaseRole').Properties.Environment.Variables.MAX_ACTIVE_CASES).toBe('100');
    const custom = new AfterimageStack(testApp(), 'CapStack', { ...BASE_PROPS, maxActiveCases: 5 });
    const createFn = Object.values(Template.fromStack(custom).toJSON().Resources as Json).find(
      (r: Json) => r.Type === 'AWS::Lambda::Function' && r.Properties.Environment?.Variables?.MAX_ACTIVE_CASES,
    ) as Json;
    expect(createFn.Properties.Environment.Variables.MAX_ACTIVE_CASES).toBe('5');
    for (const maxActiveCases of [0, 2001, 1.5]) {
      expect(() => new AfterimageStack(testApp(), 'BadCap', { ...BASE_PROPS, maxActiveCases })).toThrow(/maxActiveCases/);
    }
  }, 60_000);

  it('feeds the replica function from the customers stream', () => {
    const mappings = resourcesOf(json, 'AWS::Lambda::EventSourceMapping');
    expect(mappings).toHaveLength(1);
    const p = mappings[0]![1].Properties;
    expect(render(p.EventSourceArn)).toBe('Customers.StreamArn');
    const replicaFnId = resourcesOf(json, 'AWS::Lambda::Function').find(([, f]) => f === functionForRole(json, 'ReplicaRole'))![0];
    expect(p.FunctionName).toEqual({ Ref: replicaFnId });
  });

  it('lets the replica report the first failed record, so a retry resumes there in order (spec 06 task 6)', () => {
    const p = resourcesOf(json, 'AWS::Lambda::EventSourceMapping')[0]![1].Properties;
    expect(p).toMatchObject({
      StartingPosition: 'TRIM_HORIZON',
      BatchSize: 10,
      MaximumRetryAttempts: 2,
      BisectBatchOnFunctionError: true,
      FunctionResponseTypes: ['ReportBatchItemFailures'],
    });
    // A record older than 1 hour is never delivered again. Every replica item, tombstones included, lives
    // 1 hour after its write (DEFAULT_CASE_TTL_SECONDS), so a tombstone outlives any record older than it.
    expect(p.MaximumRecordAgeInSeconds).toBe(3600);
    expect(p.ParallelizationFactor ?? 1).toBe(1);
  });

  it('contains no Step Functions, SQS, Bedrock, Amplify or custom-resource Lambdas', () => {
    const types = Object.values(json.Resources as Json).map((r: Json) => r.Type as string);
    for (const t of types) expect(t).not.toMatch(/^(AWS::(StepFunctions|SQS|SNS|Bedrock|Amplify|CloudFormation::CustomResource)|Custom::)/);
  });
});

describe('IAM (AWS-6)', () => {
  it('has no Allow statement with a wildcard action anywhere in the template', () => {
    for (const s of allStatements(json).filter((x) => x.Effect === 'Allow')) {
      for (const action of list(s.Action as string[])) expect(action, JSON.stringify(s)).not.toContain('*');
    }
  });

  it('uses the only wildcard action in Denies that refuse non-TLS requests, one per bucket', () => {
    const wildDenies = allStatements(json).filter((s) => s.Effect === 'Deny');
    // The case bucket and the site bucket (task 10.1) each have one.
    expect(wildDenies).toHaveLength(2);
    for (const s of wildDenies) expect(s).toMatchObject({ Action: 's3:*', Condition: { Bool: { 'aws:SecureTransport': 'false' } } });
  });

  it('attaches no AWS managed policies (AWSLambdaBasicExecutionRole grants logs on every group)', () => {
    for (const [, r] of resourcesOf(json, 'AWS::IAM::Role')) expect(r.Properties.ManagedPolicyArns).toBeUndefined();
  });

  it.each(Object.entries(EXPECTED_PERMISSIONS))('%s has exactly the reviewed permissions', (role, expected) => {
    expect(permissionsOf(json, role)).toEqual([...expected].sort());
  });

  it('allows dynamodb:UpdateItem nowhere: every DynamoDB write is a PutItem or DeleteItem (spec 06 task 8.3)', () => {
    for (const s of allStatements(json).filter((x) => x.Effect === 'Allow')) {
      expect(list(s.Action as string[]), JSON.stringify(s)).not.toContain('dynamodb:UpdateItem');
    }
  });

  it('has no roles beyond the reviewed five', () => {
    expect(resourcesOf(json, 'AWS::IAM::Role').map(([id]) => constructId(id)).sort()).toEqual(Object.keys(EXPECTED_PERMISSIONS).sort());
  });

  it('scopes every S3 object permission to the cases/ prefix', () => {
    for (const role of Object.keys(EXPECTED_PERMISSIONS)) {
      for (const s of statementsOf(json, role)) {
        const objectActions = list(s.Action as string[]).filter((a) => /^s3:.*Object/.test(a));
        if (!objectActions.length) continue;
        for (const r of list(s.Resource)) expect(render(r)).toMatch(/^CaseObjects\.Arn\/cases\//);
      }
    }
  });

  it('lets the create-case role read only the active-case lease partition of the Cases table (spec 06 task 7)', () => {
    const reads = statementsOf(json, 'CreateCaseRole').filter((s) => list(s.Action as string[]).includes('dynamodb:GetItem'));
    expect(reads).toHaveLength(1);
    expect(list(reads[0]!.Action as string[])).toEqual(['dynamodb:GetItem']);
    expect(list(reads[0]!.Resource).map(render)).toEqual(['Cases.Arn']);
    expect(reads[0]!.Condition).toEqual({ 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': ['ACTIVE_CASES'] } });
  });

  it('lets the verifier list only under cases/', () => {
    const listing = statementsOf(json, 'VerifierRole').filter((s) => list(s.Action as string[]).some((a) => a.startsWith('s3:ListBucket')));
    expect(listing).toHaveLength(1);
    expect(listing[0]!.Condition).toEqual({ StringLike: { 's3:prefix': 'cases/*' } });
  });

  it('keeps GET /cases/{id} read-only: no write on case state, customer data or the bucket', () => {
    for (const p of permissionsOf(json, 'GetCaseRole')) expect(p.split(' ')[0]).not.toMatch(WRITE_ACTIONS);
  });

  it('keeps the verifier read-only and assumable only by the commands role', () => {
    for (const p of permissionsOf(json, 'VerifierRole')) expect(p.split(' ')[0]).not.toMatch(WRITE_ACTIONS);
    const trust = list(json.Resources[roleLogicalId(json, 'VerifierRole')].Properties.AssumeRolePolicyDocument.Statement as Json[]);
    expect(trust).toHaveLength(1);
    expect(trust[0]).toMatchObject({ Effect: 'Allow', Action: 'sts:AssumeRole' });
    expect(render(trust[0]!.Principal.AWS)).toBe('CommandsRole.Arn');
    const assumers = Object.keys(EXPECTED_PERMISSIONS).filter((role) => permissionsOf(json, role).some((p) => p.startsWith('sts:AssumeRole')));
    expect(assumers).toEqual(['CommandsRole']);
  });

  it('lets the replica write only the analytics table, never customers, cases or the bucket', () => {
    for (const p of permissionsOf(json, 'ReplicaRole')) {
      const [action, resource] = p.split(' ');
      if (WRITE_ACTIONS.test(action!)) expect(resource).toBe('CustomerAnalytics.Arn');
      expect(resource).not.toMatch(/^(Cases|CaseObjects)\./);
      if (resource!.startsWith('Customers.')) expect(action).toMatch(/^dynamodb:(DescribeStream|GetRecords|GetShardIterator|ListStreams)$/);
    }
  });

  it('lets API Gateway invoke exactly the three route functions', () => {
    const perms = resourcesOf(json, 'AWS::Lambda::Permission');
    expect(perms).toHaveLength(3);
    for (const [, p] of perms) {
      expect(p.Properties.Action).toBe('lambda:InvokeFunction');
      expect(p.Properties.Principal).toBe('apigateway.amazonaws.com');
      expect(render(p.Properties.SourceArn)).toContain('CaseApi');
    }
    template.resourceCountIs('AWS::Lambda::Permission', 3);
  });
});

/** Managed cache policy `Managed-CachingDisabled` ("Use managed cache policies", CloudFront Developer Guide). */
const CACHING_DISABLED_POLICY_ID = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad';
const ALL_METHODS = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'];

describe('frontend hosting (spec 06 task 10.1, AWS-1, AWS-3, AWS-4, AWS-11)', () => {
  const site = () => resourceNamed(json, 'AWS::S3::Bucket', 'SiteBucket');
  const distribution = () => resourceNamed(json, 'AWS::CloudFront::Distribution', 'SiteDistribution');
  const config = () => distribution()[1].Properties.DistributionConfig as Json;
  const origins = () => list(config().Origins as Json[]);
  const s3Origin = () => {
    const found = origins().filter((o) => o.S3OriginConfig);
    expect(found).toHaveLength(1);
    return found[0]!;
  };
  const apiOrigin = () => {
    const found = origins().filter((o) => o.CustomOriginConfig);
    expect(found).toHaveLength(1);
    return found[0]!;
  };
  const apiBehaviors = () => list(config().CacheBehaviors as Json[]);

  it('adds one private site bucket: no public access, SSE-S3, no versioning, retained', () => {
    const [, bucket] = site();
    const p = bucket.Properties;
    expect(p.PublicAccessBlockConfiguration).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
    expect(p.BucketEncryption.ServerSideEncryptionConfiguration).toEqual([{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }]);
    expect(p.OwnershipControls).toEqual({ Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] });
    expect(p.VersioningConfiguration).toBeUndefined();
    expect(p.WebsiteConfiguration).toBeUndefined();
    expect(p.LoggingConfiguration).toBeUndefined();
    // RETAIN: autoDeleteObjects would add a custom-resource Lambda. Teardown empties the bucket by hand.
    expect(bucket.DeletionPolicy).toBe('Retain');
    expect(bucket.UpdateReplacePolicy).toBe('Retain');
  });

  it('lets only this distribution read site objects (s3:GetObject) and refuses non-TLS requests', () => {
    const [siteId] = site();
    const statements = bucketPolicyStatements(json, siteId);
    expect(statements).toHaveLength(2);
    expect(statements.find((s) => s.Effect === 'Deny')).toMatchObject({
      Action: 's3:*',
      Condition: { Bool: { 'aws:SecureTransport': 'false' } },
    });
    const allows = statements.filter((s) => s.Effect === 'Allow');
    expect(allows).toHaveLength(1);
    const allow = allows[0]!;
    expect(list(allow.Action as string[])).toEqual(['s3:GetObject']);
    expect(allow.Principal).toEqual({ Service: 'cloudfront.amazonaws.com' });
    expect(list(allow.Resource).map(render)).toEqual(['SiteBucket.Arn/*']);
    expect(Object.keys(allow.Condition)).toEqual(['StringEquals']);
    expect(Object.keys(allow.Condition.StringEquals)).toEqual(['AWS:SourceArn']);
    expect(render(allow.Condition.StringEquals['AWS:SourceArn'])).toBe('arn:AWS::Partition:cloudfront::AWS::AccountId:distribution/SiteDistribution');
  });

  it('reads the site bucket through origin access control with SigV4 on every request, not a legacy OAI', () => {
    const oacs = resourcesOf(json, 'AWS::CloudFront::OriginAccessControl');
    expect(oacs).toHaveLength(1);
    const [oacId, oac] = oacs[0]!;
    expect(oac.Properties.OriginAccessControlConfig).toMatchObject({
      OriginAccessControlOriginType: 's3',
      SigningBehavior: 'always',
      SigningProtocol: 'sigv4',
    });
    expect(resourcesOf(json, 'AWS::CloudFront::CloudFrontOriginAccessIdentity')).toEqual([]);
    const origin = s3Origin();
    expect(origin.DomainName).toEqual({ 'Fn::GetAtt': [site()[0], 'RegionalDomainName'] });
    expect(origin.OriginAccessControlId).toEqual({ 'Fn::GetAtt': [oacId, 'Id'] });
    expect(origin.S3OriginConfig.OriginAccessIdentity ?? '').toBe('');
    expect(origin.OriginPath).toBeUndefined();
  });

  it('serves index.html from the site bucket by default, redirecting HTTP to HTTPS, GET and HEAD only', () => {
    const c = config();
    expect(c.Enabled).toBe(true);
    expect(c.DefaultRootObject).toBe('index.html');
    expect(c.DefaultCacheBehavior).toMatchObject({
      TargetOriginId: s3Origin().Id,
      ViewerProtocolPolicy: 'redirect-to-https',
      AllowedMethods: ['GET', 'HEAD'],
    });
    expect(c.DefaultCacheBehavior.OriginRequestPolicyId).toBeUndefined();
  });

  it('sends /cases and /cases/* to the HTTP API over HTTPS only, uncached, with all methods', () => {
    const [apiId] = resourcesOf(json, 'AWS::ApiGatewayV2::Api')[0]!;
    const origin = apiOrigin();
    // The host name of the API's own endpoint. The $default stage has no path prefix, so no OriginPath.
    expect(origin.DomainName).toEqual({ 'Fn::Select': [2, { 'Fn::Split': ['/', { 'Fn::GetAtt': [apiId, 'ApiEndpoint'] }] }] });
    expect(origin.CustomOriginConfig).toMatchObject({ OriginProtocolPolicy: 'https-only', OriginSSLProtocols: ['TLSv1.2'] });
    expect(origin.OriginPath).toBeUndefined();
    expect(origins()).toHaveLength(2);

    const [policyId] = resourcesOf(json, 'AWS::CloudFront::OriginRequestPolicy')[0]!;
    const behaviors = apiBehaviors();
    expect(behaviors.map((b) => b.PathPattern)).toEqual(['/cases', '/cases/*']);
    for (const b of behaviors) {
      expect(b.TargetOriginId, b.PathPattern).toBe(origin.Id);
      expect([...b.AllowedMethods].sort(), b.PathPattern).toEqual(ALL_METHODS);
      expect(b.CachePolicyId, b.PathPattern).toBe(CACHING_DISABLED_POLICY_ID);
      expect(b.OriginRequestPolicyId, b.PathPattern).toEqual({ Ref: policyId });
      expect(b.ViewerProtocolPolicy, b.PathPattern).toBe('redirect-to-https');
      expect(b.ResponseHeadersPolicyId, b.PathPattern).toBeUndefined();
    }
  });

  it('forwards only Origin and Content-Type to the API: no cookies, no query strings, no viewer Host', () => {
    const policies = resourcesOf(json, 'AWS::CloudFront::OriginRequestPolicy');
    expect(policies).toHaveLength(1);
    const p = policies[0]![1].Properties.OriginRequestPolicyConfig;
    expect(p.HeadersConfig).toEqual({ HeaderBehavior: 'whitelist', Headers: ['Origin', 'Content-Type'] });
    expect(p.CookiesConfig).toEqual({ CookieBehavior: 'none' });
    expect(p.QueryStringsConfig).toEqual({ QueryStringBehavior: 'none' });
  });

  it('writes no CloudFront logs and uses the default domain and certificate, PriceClass_200, no WAF and no custom error pages', () => {
    const c = config();
    // Standard and real-time logs would hold viewer IP addresses (AWS-3).
    expect(c.Logging).toBeUndefined();
    for (const b of [c.DefaultCacheBehavior, ...apiBehaviors()]) expect(b.RealtimeLogConfigArn).toBeUndefined();
    expect(c.PriceClass).toBe('PriceClass_200');
    expect(c.Aliases).toBeUndefined();
    expect(c.ViewerCertificate ?? { CloudFrontDefaultCertificate: true }).toEqual({ CloudFrontDefaultCertificate: true });
    expect(c.WebACLId).toBeUndefined();
    // Error pages apply to every behavior, so they would replace the API's JSON 403 and 404 bodies.
    expect(c.CustomErrorResponses).toBeUndefined();
    const types = Object.values(json.Resources as Json).map((r: Json) => r.Type as string);
    expect(resourcesOf(json, 'AWS::CloudFront::Distribution')).toHaveLength(1);
    for (const t of types) expect(t).not.toMatch(/^AWS::(CloudFront::RealtimeLogConfig|Logs::Delivery|WAFv2|Route53|CertificateManager|Kinesis)/);
  });

  it('outputs the site URL, the site bucket name and the distribution ID', () => {
    const [siteId] = site();
    const [distributionId] = distribution();
    expect(json.Outputs.SiteUrl.Value).toEqual({ 'Fn::Join': ['', ['https://', { 'Fn::GetAtt': [distributionId, 'DomainName'] }]] });
    expect(json.Outputs.SiteBucketName.Value).toEqual({ Ref: siteId });
    expect(json.Outputs.SiteDistributionId.Value).toEqual({ Ref: distributionId });
  });

  it('keeps CORS and FRONTEND_ORIGIN on the context origin, so the API and functions never refer to the distribution', () => {
    const [distributionId] = distribution();
    const [, api] = resourcesOf(json, 'AWS::ApiGatewayV2::Api')[0]!;
    expect(api.Properties.CorsConfiguration.AllowOrigins).toEqual([ORIGIN]);
    for (const type of ['AWS::ApiGatewayV2::Api', 'AWS::ApiGatewayV2::Stage', 'AWS::Lambda::Function', 'AWS::IAM::Role', 'AWS::IAM::Policy']) {
      for (const [id, r] of resourcesOf(json, type)) expect(JSON.stringify(r), id).not.toContain(distributionId);
    }
  });

  it('adds no Lambda, Lambda permission, IAM role, edge function, custom resource or BucketDeployment', () => {
    template.resourceCountIs('AWS::Lambda::Function', 4);
    template.resourceCountIs('AWS::Lambda::Permission', 3);
    template.resourceCountIs('AWS::IAM::Role', Object.keys(EXPECTED_PERMISSIONS).length);
    const types = Object.values(json.Resources as Json).map((r: Json) => r.Type as string);
    for (const t of types) expect(t).not.toMatch(/^(AWS::CloudFront::Function|AWS::CloudFormation::CustomResource|Custom::)/);
    for (const b of [config().DefaultCacheBehavior, ...apiBehaviors()]) {
      expect(b.FunctionAssociations).toBeUndefined();
      expect(b.LambdaFunctionAssociations).toBeUndefined();
    }
  });
});

describe('budget settings (spec 06 task 8, AWS-9)', () => {
  it.each([
    [5, 5],
    ['5', 5],
    ['12.5', 12.5],
    [0.01, 0.01],
    ['99.99', 99.99],
    [100, 100],
  ])('accepts the amount %j', (value, amount) => {
    expect(parseBudgetUsd(value)).toBe(amount);
  });

  it.each([undefined, null, '', ' 5', '5 ', 0, '0', '0.00', -1, '-1', 100.01, 101, '1e2', 5.555, '5.555', '05', NaN, Infinity, 'abc', '0x10', true, [5], { usd: 5 }])(
    'rejects the amount %j',
    (value) => {
      expect(() => parseBudgetUsd(value)).toThrow(/budget amount/i);
    },
  );

  it.each([BUDGET_EMAIL, 'billing.alerts+afterimage@example.org', 'OWNER@Sub.Example.NET'])('accepts the email %j', (email) => {
    expect(parseBudgetEmail(email)).toBe(email);
  });

  it.each([
    undefined,
    null,
    42,
    '',
    'owner',
    'owner@',
    '@example.com',
    'owner@example',
    'owner@@example.com',
    ' owner@example.com',
    'owner@example.com ',
    'own er@example.com',
    'owner@example.com\nbcc@example.com',
    'owner@example.com\r',
    'a@example.com,b@example.com',
    'owner@example.com;x',
    'owner@-example.com',
    'owner@example-.com',
    'owner@example..com',
    '.owner@example.com',
    'owner.@example.com',
    'own..er@example.com',
    'owner@example.c',
    'owner@example.123',
    '"owner"@example.com',
    'Owner <owner@example.com>',
    `${'a'.repeat(65)}@example.com`,
    // 265 characters, each label valid: only the 254-character limit rejects it.
    `owner@${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.com`,
  ])('rejects the email %j', (email) => {
    expect(() => parseBudgetEmail(email)).toThrow(/budget alert email/i);
  });

  it('never echoes the rejected address in the error', () => {
    let message = '';
    try {
      parseBudgetEmail('alerts@example');
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/budget alert email/i);
    expect(message).not.toContain('alerts@');
  });
});

describe('budget alarm (spec 06 task 8, AWS-9)', () => {
  const budgetOf = (j: Json): [string, Json] => {
    const found = resourcesOf(j, 'AWS::Budgets::Budget');
    expect(found).toHaveLength(1);
    return found[0]!;
  };

  it('defines exactly one monthly COST budget for the configured amount, with no filter, so it covers the whole account', () => {
    // toEqual also pins what is absent: no BudgetName (a fixed name breaks replacement), CostFilters,
    // FilterExpression, TimePeriod, PlannedBudgetLimits or AutoAdjustData.
    expect(budgetOf(json)[1].Properties.Budget).toEqual({
      BudgetType: 'COST',
      TimeUnit: 'MONTHLY',
      BudgetLimit: { Amount: BASE_PROPS.budgetUsd, Unit: 'USD' },
      // Credits, such as hackathon credits, would otherwise offset the cost and keep every alert silent.
      CostTypes: { IncludeCredit: false },
    });
  });

  it('emails at 80% and 100% of actual cost and at 100% of forecast cost', () => {
    const notifications = budgetOf(json)[1].Properties.NotificationsWithSubscribers as Json[];
    expect(notifications.map((n) => n.Notification)).toEqual([
      { NotificationType: 'ACTUAL', ComparisonOperator: 'GREATER_THAN', Threshold: 80, ThresholdType: 'PERCENTAGE' },
      { NotificationType: 'ACTUAL', ComparisonOperator: 'GREATER_THAN', Threshold: 100, ThresholdType: 'PERCENTAGE' },
      { NotificationType: 'FORECASTED', ComparisonOperator: 'GREATER_THAN', Threshold: 100, ThresholdType: 'PERCENTAGE' },
    ]);
    for (const n of notifications) expect(n.Subscribers).toEqual([{ SubscriptionType: 'EMAIL', Address: BUDGET_EMAIL }]);
  });

  it('only notifies: no budget action, no SNS topic, and the address appears nowhere but the three subscribers', () => {
    const types = Object.values(json.Resources as Json).map((r: Json) => r.Type as string);
    expect(types.filter((t) => t.startsWith('AWS::Budgets::'))).toEqual(['AWS::Budgets::Budget']);
    expect(types.filter((t) => t.startsWith('AWS::SNS::'))).toEqual([]);
    expect(JSON.stringify(json).split(BUDGET_EMAIL).length - 1).toBe(3);
  });

  it('carries the project tags and names the generated budget in a stack output', () => {
    const [id, budget] = budgetOf(json);
    expect(budget.Properties.ResourceTags).toEqual(
      expect.arrayContaining([
        { Key: 'project', Value: 'afterimage' },
        { Key: 'data', Value: 'synthetic' },
      ]),
    );
    expect(json.Outputs.BudgetName.Value).toEqual({ Ref: id });
  });

  it('warns at synth when the alerts go to a reserved example domain that receives no mail', () => {
    Annotations.fromStack(stack).hasWarning('*', Match.stringLikeRegexp('reserved example domain'));
  });

  it.each([
    ['no budget email', { budgetEmail: undefined }, /budget alert email.*missing/i],
    ['an invalid budget email', { budgetEmail: 'owner@example' }, /budget alert email/i],
    ['a budget of 0 USD', { budgetUsd: 0 }, /budget amount/i],
    ['a budget of 500 USD', { budgetUsd: 500 }, /budget amount/i],
  ])('the stack refuses to synthesize with %s', (_label, override, error) => {
    expect(() => new AfterimageStack(testApp(), 'BadBudget', { ...BASE_PROPS, ...(override as object) })).toThrow(error);
  });
});

describe('app context (spec 06 task 8, AWS-9)', () => {
  const cdkJson = JSON.parse(readFileSync(join(__dirname, '..', 'cdk.json'), 'utf8')) as { context: Record<string, unknown> };
  /** The context `cdk synth` and `cdk deploy` see: cdk.json plus `-c` values, which arrive as strings. */
  const appWith = (cli: Record<string, string>) => testApp({ ...cdkJson.context, ...cli });
  const amountOf = (s: AfterimageStack) =>
    resourcesOf(Template.fromStack(s).toJSON(), 'AWS::Budgets::Budget')[0]![1].Properties.Budget.BudgetLimit;

  it('keeps a 5 USD default in cdk.json and no budget email or any other address', () => {
    expect(cdkJson.context[BUDGET_USD_CONTEXT]).toBe(5);
    expect(cdkJson.context).not.toHaveProperty(BUDGET_EMAIL_CONTEXT);
    expect(JSON.stringify(cdkJson)).not.toContain('@');
  });

  it('defaults the frontend origin in cdk.json to an exact https origin, the CloudFront site (task 10.5, AWS-4)', () => {
    const origin = cdkJson.context[FRONTEND_ORIGIN_CONTEXT];
    expect(parseFrontendOrigin(origin)).toBe(origin);
    expect(new URL(origin as string).protocol).toBe('https:');
  });

  it('refuses to synthesize without a budget alert email, so no deploy can skip the alarm', () => {
    expect(() => defineAfterimageApp(appWith({}))).toThrow(/budget alert email.*missing.*-c afterimage:budgetEmail=/i);
  });

  it('builds AfterimageDev from cdk.json and the -c email, with the cdk.json amount', () => {
    const stack = defineAfterimageApp(appWith({ [BUDGET_EMAIL_CONTEXT]: BUDGET_EMAIL }));
    expect(stack.stackName).toBe('AfterimageDev');
    expect(amountOf(stack)).toEqual({ Amount: 5, Unit: 'USD' });
  }, 60_000);

  it('takes a -c amount given as a string', () => {
    expect(amountOf(defineAfterimageApp(appWith({ [BUDGET_EMAIL_CONTEXT]: BUDGET_EMAIL, [BUDGET_USD_CONTEXT]: '12.5' })))).toEqual({
      Amount: 12.5,
      Unit: 'USD',
    });
  }, 60_000);

  it('refuses an invalid -c amount', () => {
    expect(() => defineAfterimageApp(appWith({ [BUDGET_EMAIL_CONTEXT]: BUDGET_EMAIL, [BUDGET_USD_CONTEXT]: '0' }))).toThrow(/budget amount/i);
  });
});

describe('optional custom domain (AWS-11)', () => {
  const DOMAIN = 'www.afterimage.example';
  const CERT = 'arn:aws:acm:us-east-1:123456789012:certificate/12345678-1234-1234-1234-123456789012';
  const withDomain = (frontendOrigin = `https://${DOMAIN}`) =>
    Template.fromStack(
      new AfterimageStack(testApp(), 'DomainStack', { ...BASE_PROPS, frontendOrigin, siteDomain: { domainName: DOMAIN, certificateArn: CERT } }),
    );

  it('adds the alias and the imported us-east-1 certificate, and keeps CORS on the same origin', () => {
    const template = withDomain();
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Aliases: [DOMAIN],
        ViewerCertificate: Match.objectLike({ AcmCertificateArn: CERT, SslSupportMethod: 'sni-only', MinimumProtocolVersion: 'TLSv1.2_2021' }),
      }),
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', { CorsConfiguration: Match.objectLike({ AllowOrigins: [`https://${DOMAIN}`] }) });
    expect(template.toJSON().Outputs.SiteUrl.Value).toBe(`https://${DOMAIN}`);
  });

  it('creates no certificate or DNS resource', () => {
    const template = withDomain();
    template.resourceCountIs('AWS::CertificateManager::Certificate', 0);
    template.resourceCountIs('AWS::Route53::RecordSet', 0);
  });

  it('refuses a frontend origin that differs from the custom domain', () => {
    expect(() => withDomain('https://d111111abcdef8.cloudfront.net')).toThrow(/frontendOrigin must be exactly/);
  });

  it('parses only a complete, exact domain and a us-east-1 certificate', () => {
    expect(parseSiteDomain(undefined, undefined)).toBeUndefined();
    expect(parseSiteDomain(DOMAIN, CERT)).toEqual({ domainName: DOMAIN, certificateArn: CERT });
    expect(() => parseSiteDomain(DOMAIN, undefined)).toThrow(/both/);
    expect(() => parseSiteDomain(undefined, CERT)).toThrow(/both/);
    expect(() => parseSiteDomain('*.afterimage.example', CERT)).toThrow(/custom domain/);
    expect(() => parseSiteDomain('https://www.afterimage.example', CERT)).toThrow(/custom domain/);
    expect(() => parseSiteDomain(DOMAIN, CERT.replace('us-east-1', 'ap-southeast-3'))).toThrow(/us-east-1/);
  });
});
