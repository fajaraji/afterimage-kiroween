/**
 * AWS SDK v3 bindings and factories for the Lambda handlers (spec 06 task 4).
 *
 * - Writer: DynamoDB and S3 clients with the Lambda's own role (default credential chain).
 * - Reader: separate DynamoDB and S3 clients whose credentials come from STS `AssumeRole` on
 *   `VERIFIER_ROLE_ARN`. No client is shared between the two (VERIFY-7).
 * - Case state: its own DynamoDB client with the Lambda's own role, for the Cases table only.
 * - Replica: a low-level DynamoDB client with the stream Lambda's own role, for CustomerAnalytics only.
 *
 * All names come from the environment (`config.ts`). Clients use a short connection and request
 * timeout and at most 2 attempts; the reader also races each read against its own deadline.
 * The Lambda bundles mark `@aws-sdk/*` as external, so at run time the SDK that ships with the
 * Node.js 22 runtime is used, not the version pinned here.
 */
import type { ActiveCaseCap, CaseStores, StoreReader, StoreWriter } from '@afterimage/contracts';
import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client, type S3ClientConfig } from '@aws-sdk/client-s3';
import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts';
import { createActiveCaseCap, type ActiveCaseCapOptions } from './active-cases.js';
import { createCaseState, type CaseStateOptions } from './case-state.js';
import { activeCasesConfigFromEnv, caseStateConfigFromEnv, replicaConfigFromEnv, verifierConfigFromEnv, writerConfigFromEnv, type Env } from './config.js';
import { assumedRoleCredentials } from './credentials.js';
import type {
  CaseTablePort,
  DynamoReadPort,
  DynamoWritePort,
  GetObjectInput,
  GetObjectResult,
  ReplicaTablePort,
  S3ReadPort,
  S3WritePort,
} from './ports.js';
import { createStoreReader, type StoreReaderOptions } from './reader.js';
import { createReplica, type Replica, type ReplicaOptions } from './replica.js';
import { createStoreWriter, type StoreWriterOptions } from './writer.js';

export interface SdkOptions {
  /** Defaults to the SDK's region resolution (`AWS_REGION` in Lambda). */
  region?: string;
  /** Replaces the default Node.js HTTP handler. Tests pass an in-process fake so no request leaves the process. */
  requestHandler?: S3ClientConfig['requestHandler'];
  /** Credentials for the writer and for the STS call. Defaults to the SDK chain, which is the Lambda role. */
  credentials?: S3ClientConfig['credentials'];
}

export const HTTP_TIMEOUTS = Object.freeze({ connectionTimeout: 1000, requestTimeout: 3000, throwOnRequestTimeout: true });
export const MAX_ATTEMPTS = 2;

function common(options: SdkOptions) {
  return {
    ...(options.region === undefined ? {} : { region: options.region }),
    maxAttempts: MAX_ATTEMPTS,
    requestHandler: options.requestHandler ?? { ...HTTP_TIMEOUTS },
  };
}

const nameOf = (err: unknown) => (err as { name?: unknown } | null)?.name;

// ---- DynamoDB ----

export function dynamoReadPort(doc: DynamoDBDocumentClient): DynamoReadPort {
  return {
    getItem: async (input, signal) => {
      const out = await doc.send(new GetCommand(input), { abortSignal: signal });
      return out.Item === undefined ? {} : { Item: out.Item };
    },
  };
}

export function dynamoWritePort(doc: DynamoDBDocumentClient): DynamoWritePort {
  return {
    putItem: async (input) => {
      try {
        await doc.send(new PutCommand(input));
        return 'written';
      } catch (err) {
        if (nameOf(err) === 'ConditionalCheckFailedException') return 'condition-failed';
        throw err;
      }
    },
    deleteItem: async (input) => {
      await doc.send(new DeleteCommand(input));
    },
  };
}

/** The Cases table: consistent GetItem and (conditional) PutItem. */
export function caseTablePort(doc: DynamoDBDocumentClient): CaseTablePort {
  return {
    getItem: async (input) => {
      const out = await doc.send(new GetCommand(input));
      return out.Item === undefined ? {} : { Item: out.Item };
    },
    putItem: async (input) => {
      try {
        await doc.send(new PutCommand(input));
        return 'written';
      } catch (err) {
        if (nameOf(err) === 'ConditionalCheckFailedException') return 'condition-failed';
        throw err;
      }
    },
  };
}

/**
 * The CustomerAnalytics table for the replica Lambda: conditional PutItem on the low-level client, so
 * the stream image goes out in its AttributeValue form and its numbers are never converted.
 */
export function replicaTablePort(client: DynamoDBClient): ReplicaTablePort {
  return {
    putItem: async (input) => {
      try {
        await client.send(new PutItemCommand(input));
        return 'written';
      } catch (err) {
        if (nameOf(err) === 'ConditionalCheckFailedException') return 'condition-failed';
        throw err;
      }
    },
  };
}

// ---- S3 ----

/**
 * Classifies a GetObject error. Only an HTTP 404 named `NoSuchKey` or `NoSuchVersion` is `missing`; a
 * 404 for a missing bucket, a 403 or anything else is not. The SDK keeps the raw response on the
 * error as `$response`, which carries the `x-amz-delete-marker` header.
 */
export function s3Missing(err: unknown): Extract<GetObjectResult, { kind: 'missing' }> | undefined {
  const e = err as { name?: unknown; $metadata?: { httpStatusCode?: unknown }; $response?: { headers?: unknown } } | null;
  if (!e || (e.name !== 'NoSuchKey' && e.name !== 'NoSuchVersion') || e.$metadata?.httpStatusCode !== 404) return undefined;
  const headers = e.$response?.headers;
  const deleteMarker =
    typeof headers === 'object' && headers !== null
      ? Object.entries(headers).some(([k, v]) => k.toLowerCase() === 'x-amz-delete-marker' && String(v).toLowerCase() === 'true')
      : undefined;
  return { kind: 'missing', code: e.name, deleteMarker };
}

async function getObject(s3: S3Client, input: GetObjectInput, signal?: AbortSignal): Promise<GetObjectResult> {
  try {
    const out = await s3.send(new GetObjectCommand(input), signal ? { abortSignal: signal } : {});
    const body = out.Body === undefined ? '' : await out.Body.transformToString('utf-8');
    return { kind: 'object', body, ...(out.VersionId === undefined ? {} : { versionId: out.VersionId }) };
  } catch (err) {
    const missing = s3Missing(err);
    if (missing) return missing;
    throw err;
  }
}

export function s3ReadPort(s3: S3Client): S3ReadPort {
  return { getObject: (input, signal) => getObject(s3, input, signal) };
}

export function s3WritePort(s3: S3Client): S3WritePort {
  return {
    putObject: async (input) => {
      const out = await s3.send(new PutObjectCommand(input));
      return out.VersionId === undefined ? {} : { versionId: out.VersionId };
    },
    deleteObject: async (input) => {
      await s3.send(new DeleteObjectCommand(input));
    },
    getObjectVersion: (input) => getObject(s3, input),
  };
}

// ---- factories ----

export type AwsWriterOptions = SdkOptions & StoreWriterOptions;
export type AwsReaderOptions = SdkOptions & StoreReaderOptions & { now?: () => Date };

/** Writer for the create-case Lambda (seed) and the commands Lambda (erase, restore import). */
export function createAwsStoreWriter(env: Env, options: AwsWriterOptions = {}): StoreWriter {
  const config = writerConfigFromEnv(env);
  const base = { ...common(options), ...(options.credentials === undefined ? {} : { credentials: options.credentials }) };
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient(base), { marshallOptions: { removeUndefinedValues: true } });
  return createStoreWriter({ dynamo: dynamoWritePort(doc), s3: s3WritePort(new S3Client(base)) }, config, options);
}

/** Reader for the commands Lambda. Every client it holds signs with the assumed verifier role. */
export function createAwsStoreReader(env: Env, options: AwsReaderOptions = {}): StoreReader {
  const { verifierRoleArn, ...config } = verifierConfigFromEnv(env);
  const base = common(options);
  const sts = new STSClient({ ...base, ...(options.credentials === undefined ? {} : { credentials: options.credentials }) });
  const credentials = assumedRoleCredentials((input) => sts.send(new AssumeRoleCommand(input)), verifierRoleArn, { now: options.now });
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ ...base, credentials }));
  return createStoreReader({ dynamo: dynamoReadPort(doc), s3: s3ReadPort(new S3Client({ ...base, credentials })) }, config, options);
}

/** Reader and writer for the commands Lambda, built from separate clients. */
export function createAwsCaseStores(env: Env, options: AwsReaderOptions & AwsWriterOptions = {}): CaseStores {
  return { reader: createAwsStoreReader(env, options), writer: createAwsStoreWriter(env, options) };
}

export type AwsReplicaOptions = SdkOptions & ReplicaOptions;

/**
 * Replica for the stream Lambda, on `ANALYTICS_TABLE` with the Lambda's own role (ReplicaRole), which
 * allows only PutItem on that table.
 */
export function createAwsReplica(env: Env, options: AwsReplicaOptions = {}): Replica {
  const config = replicaConfigFromEnv(env);
  const base = { ...common(options), ...(options.credentials === undefined ? {} : { credentials: options.credentials }) };
  return createReplica(replicaTablePort(new DynamoDBClient(base)), config, options);
}

export type AwsCaseStateOptions = SdkOptions & CaseStateOptions;

/**
 * Case state and restore journal on `CASES_TABLE`, for any of the three API Lambdas. Signs with the
 * Lambda's own role and uses only GetItem and PutItem on that table. Used by all three route Lambdas
 * (`apps/lambdas`, spec 06 task 8.2).
 */
export function createAwsCaseState(env: Env, options: AwsCaseStateOptions = {}) {
  const config = caseStateConfigFromEnv(env);
  const base = { ...common(options), ...(options.credentials === undefined ? {} : { credentials: options.credentials }) };
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient(base), { marshallOptions: { removeUndefinedValues: true } });
  return createCaseState(caseTablePort(doc), config, options);
}

export type AwsActiveCasesOptions = SdkOptions & Omit<ActiveCaseCapOptions, 'maxActive'>;

/**
 * Global active-case cap (spec 06 task 7) on `CASES_TABLE`, with the cap from `MAX_ACTIVE_CASES`.
 * For the create-case Lambda (claim, release) and the commands Lambda (refresh). Signs with the Lambda's
 * own role and uses only GetItem and PutItem on that table. Used by the create-case and commands Lambdas
 * (`apps/lambdas`, spec 06 task 8.2).
 */
export function createAwsActiveCases(env: Env, options: AwsActiveCasesOptions = {}): ActiveCaseCap {
  const { casesTable, maxActive } = activeCasesConfigFromEnv(env);
  const base = { ...common(options), ...(options.credentials === undefined ? {} : { credentials: options.credentials }) };
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient(base), { marshallOptions: { removeUndefinedValues: true } });
  return createActiveCaseCap(caseTablePort(doc), { casesTable }, { ...options, ...(maxActive === undefined ? {} : { maxActive }) });
}
