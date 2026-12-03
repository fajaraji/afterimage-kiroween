/**
 * Server configuration for the adapters. Table names, the bucket name and the verifier role ARN come
 * only from the Lambda environment that the CDK stack sets (`infra/lib/afterimage-stack.ts`), never from
 * a request. Each value is checked at construction; an error names the variable, never its value.
 */
import { AdapterConfigError } from './errors.js';

export interface WriterConfig {
  /** `CUSTOMERS_TABLE`: the primary store. */
  customersTable: string;
  /** `BUCKET_NAME`: the one versioned bucket that holds the export and snapshot objects. */
  bucketName: string;
  /** `ANALYTICS_TABLE`: only the commands Lambda has it, to erase the replica copy. */
  analyticsTable?: string;
}

export interface ReaderConfig {
  customersTable: string;
  analyticsTable: string;
  bucketName: string;
}

export interface VerifierEnvConfig extends ReaderConfig {
  /** `VERIFIER_ROLE_ARN`: the read-only role the reader assumes for every evidence read. */
  verifierRoleArn: string;
}

export type Env = Readonly<Record<string, string | undefined>>;

const TABLE_NAME = /^[A-Za-z0-9_.-]{3,255}$/;
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const ROLE_ARN = /^arn:aws[a-z-]*:iam::\d{12}:role\/[A-Za-z0-9+=,.@_/-]{1,512}$/;

export function parseTableName(label: string, value: unknown): string {
  if (typeof value !== 'string' || !TABLE_NAME.test(value)) throw new AdapterConfigError(`INVALID_${label}`);
  return value;
}

export function parseBucketName(label: string, value: unknown): string {
  if (typeof value !== 'string' || !BUCKET_NAME.test(value) || value.includes('..')) throw new AdapterConfigError(`INVALID_${label}`);
  return value;
}

export function parseRoleArn(label: string, value: unknown): string {
  if (typeof value !== 'string' || !ROLE_ARN.test(value)) throw new AdapterConfigError(`INVALID_${label}`);
  return value;
}

export function parseWriterConfig(config: WriterConfig): WriterConfig {
  const customersTable = parseTableName('CUSTOMERS_TABLE', config.customersTable);
  const bucketName = parseBucketName('BUCKET_NAME', config.bucketName);
  if (config.analyticsTable === undefined) return { customersTable, bucketName };
  const analyticsTable = parseTableName('ANALYTICS_TABLE', config.analyticsTable);
  if (analyticsTable === customersTable) throw new AdapterConfigError('TABLES_NOT_INDEPENDENT');
  return { customersTable, bucketName, analyticsTable };
}

export function parseReaderConfig(config: ReaderConfig): ReaderConfig {
  const customersTable = parseTableName('CUSTOMERS_TABLE', config.customersTable);
  const analyticsTable = parseTableName('ANALYTICS_TABLE', config.analyticsTable);
  const bucketName = parseBucketName('BUCKET_NAME', config.bucketName);
  if (analyticsTable === customersTable) throw new AdapterConfigError('TABLES_NOT_INDEPENDENT');
  return { customersTable, analyticsTable, bucketName };
}

/** Writer config for the create-case Lambda (no analytics table) and the commands Lambda. */
export function writerConfigFromEnv(env: Env): WriterConfig {
  return parseWriterConfig({
    customersTable: env.CUSTOMERS_TABLE as string,
    bucketName: env.BUCKET_NAME as string,
    ...(env.ANALYTICS_TABLE === undefined ? {} : { analyticsTable: env.ANALYTICS_TABLE }),
  });
}

export interface CaseStateConfig {
  /** `CASES_TABLE`: case state, command log and restore journal. */
  casesTable: string;
}

/** Case-state config for the three API Lambdas. */
export function caseStateConfigFromEnv(env: Env): CaseStateConfig {
  return { casesTable: parseTableName('CASES_TABLE', env.CASES_TABLE) };
}

export interface ActiveCasesConfig extends CaseStateConfig {
  /** `MAX_ACTIVE_CASES`: the global cap (AWS-7). Unset means the default cap. */
  maxActive?: number;
}

/** Active-case cap config: `CASES_TABLE` and the optional `MAX_ACTIVE_CASES` (whole number). */
export function activeCasesConfigFromEnv(env: Env): ActiveCasesConfig {
  const casesTable = parseTableName('CASES_TABLE', env.CASES_TABLE);
  const raw = env.MAX_ACTIVE_CASES;
  if (raw === undefined) return { casesTable };
  if (!/^[0-9]{1,6}$/.test(raw)) throw new AdapterConfigError('INVALID_MAX_ACTIVE_CASES');
  return { casesTable, maxActive: Number(raw) };
}

export interface ReplicaConfig {
  /** `ANALYTICS_TABLE`: the replica the stream Lambda writes. The stream itself is set by the event source mapping. */
  analyticsTable: string;
}

/** Replica config for the stream Lambda. */
export function replicaConfigFromEnv(env: Env): ReplicaConfig {
  return { analyticsTable: parseTableName('ANALYTICS_TABLE', env.ANALYTICS_TABLE) };
}

/** Reader config for the commands Lambda. */
export function verifierConfigFromEnv(env: Env): VerifierEnvConfig {
  return {
    ...parseReaderConfig({
      customersTable: env.CUSTOMERS_TABLE as string,
      analyticsTable: env.ANALYTICS_TABLE as string,
      bucketName: env.BUCKET_NAME as string,
    }),
    verifierRoleArn: parseRoleArn('VERIFIER_ROLE_ARN', env.VERIFIER_ROLE_ARN),
  };
}
