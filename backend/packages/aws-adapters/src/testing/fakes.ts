/**
 * TEST DOUBLES ONLY. An in-memory stand-in for two DynamoDB tables and one versioned S3 bucket, exposed
 * through the same ports the SDK bindings implement. It records every call input so tests can check
 * which keys were touched. It is not evidence about AWS.
 */
import type {
  DeleteItemInput,
  DeleteObjectInput,
  DynamoReadPort,
  DynamoWritePort,
  GetItemInput,
  GetObjectInput,
  GetObjectResult,
  PutItemInput,
  PutObjectInput,
  S3ReadPort,
  S3WritePort,
} from '../ports.js';

export type Op = 'getItem' | 'putItem' | 'deleteItem' | 'getObject' | 'putObject' | 'deleteObject' | 'getObjectVersion';
export interface Call {
  op: Op;
  input: Record<string, unknown>;
}
/** Replaces one operation until removed. It may return a value, throw, or never settle. */
export type Fault = (input: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;

interface Version {
  versionId: string;
  body?: string;
  deleteMarker?: true;
}

export const sdkError = (name: string, status: number, message = `${name}: arn:aws:iam::123456789012:role/secret denied`) =>
  Object.assign(new Error(message), { name, $metadata: { httpStatusCode: status } });

export class FakeAws {
  readonly calls: Call[] = [];
  readonly faults = new Map<Op, Fault>();
  readonly tables = new Map<string, Map<string, Record<string, unknown>>>();
  readonly versions = new Map<string, Version[]>();
  /** Off: PutObject returns no VersionId, like a bucket that never had versioning. */
  versioning = true;
  private next = 0;

  private table(name: string) {
    let t = this.tables.get(name);
    if (!t) this.tables.set(name, (t = new Map()));
    return t;
  }

  private record(op: Op, input: object, signal?: AbortSignal): Promise<unknown> | undefined {
    this.calls.push({ op, input: structuredClone(input) as Record<string, unknown> });
    const fault = this.faults.get(op);
    return fault ? fault(input as Record<string, unknown>, signal) : undefined;
  }

  item(table: string, key: { pk: string; sk: string }): Record<string, unknown> | undefined {
    return this.table(table).get(`${key.pk}|${key.sk}`);
  }

  setItem(table: string, item: Record<string, unknown>): void {
    this.table(table).set(`${item.pk}|${item.sk}`, structuredClone(item));
  }

  versionsOf(bucket: string, key: string): Version[] {
    return this.versions.get(`${bucket}/${key}`) ?? [];
  }

  /** Adds a version as if another writer had uploaded it. */
  putVersion(bucket: string, key: string, body: string): string {
    const versionId = `v${++this.next}`;
    this.versions.set(`${bucket}/${key}`, [...this.versionsOf(bucket, key), { versionId, body }]);
    return versionId;
  }

  /** A plain DeleteObject without VersionId on a versioned bucket: hides the object behind a delete marker. */
  addDeleteMarker(bucket: string, key: string): void {
    this.versions.set(`${bucket}/${key}`, [...this.versionsOf(bucket, key), { versionId: `dm${++this.next}`, deleteMarker: true }]);
  }

  private readObject(input: GetObjectInput): GetObjectResult {
    const all = this.versionsOf(input.Bucket, input.Key);
    if (input.VersionId !== undefined) {
      const v = all.find((x) => x.versionId === input.VersionId);
      if (!v) return { kind: 'missing', code: 'NoSuchVersion', deleteMarker: false };
      if (v.deleteMarker) throw sdkError('MethodNotAllowed', 405);
      return { kind: 'object', body: v.body!, versionId: v.versionId };
    }
    const latest = all.at(-1);
    if (!latest) return { kind: 'missing', code: 'NoSuchKey', deleteMarker: false };
    if (latest.deleteMarker) return { kind: 'missing', code: 'NoSuchKey', deleteMarker: true };
    return { kind: 'object', body: latest.body!, versionId: latest.versionId };
  }

  dynamoRead(): DynamoReadPort {
    return {
      getItem: async (input: GetItemInput, signal) => {
        const faulted = this.record('getItem', input, signal);
        if (faulted) return faulted as never;
        const item = this.item(input.TableName, input.Key);
        return item ? { Item: structuredClone(item) } : {};
      },
    };
  }

  dynamoWrite(): DynamoWritePort {
    return {
      putItem: async (input: PutItemInput) => {
        const faulted = this.record('putItem', input);
        if (faulted) return faulted as never;
        const exists = this.item(input.TableName, input.Item as { pk: string; sk: string }) !== undefined;
        if (input.ConditionExpression === 'attribute_not_exists(#pk)' && exists) return 'condition-failed';
        this.setItem(input.TableName, input.Item);
        return 'written';
      },
      deleteItem: async (input: DeleteItemInput) => {
        const faulted = this.record('deleteItem', input);
        if (faulted) return faulted as never;
        this.table(input.TableName).delete(`${input.Key.pk}|${input.Key.sk}`);
      },
    };
  }

  s3Read(): S3ReadPort {
    return {
      getObject: async (input, signal) => {
        const faulted = this.record('getObject', input, signal);
        if (faulted) return faulted as never;
        return this.readObject(input);
      },
    };
  }

  s3Write(): S3WritePort {
    return {
      putObject: async (input: PutObjectInput) => {
        const faulted = this.record('putObject', input);
        if (faulted) return faulted as never;
        const versionId = this.putVersion(input.Bucket, input.Key, input.Body);
        return this.versioning ? { versionId } : {};
      },
      deleteObject: async (input: DeleteObjectInput) => {
        const faulted = this.record('deleteObject', input);
        if (faulted) return faulted as never;
        const key = `${input.Bucket}/${input.Key}`;
        this.versions.set(key, this.versionsOf(input.Bucket, input.Key).filter((v) => v.versionId !== input.VersionId));
      },
      getObjectVersion: async (input) => {
        const faulted = this.record('getObjectVersion', input);
        if (faulted) return faulted as never;
        return this.readObject(input);
      },
    };
  }
}

export const CONFIG = Object.freeze({
  customersTable: 'AfterimageDev-Customers-TEST',
  analyticsTable: 'AfterimageDev-CustomerAnalytics-TEST',
  bucketName: 'afterimagedev-caseobjects-test',
});

/** Two valid case IDs in the API's format. */
export const CASE_A = 'AAAAAAAAAAAAAAAAAAAAAA';
export const CASE_B = 'BBBBBBBBBBBBBBBBBBBBBw';
