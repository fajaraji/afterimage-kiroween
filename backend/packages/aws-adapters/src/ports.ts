/**
 * The small client surfaces the adapters use. `sdk.ts` binds them to AWS SDK v3 clients; unit tests
 * bind them to hand-written fakes. A read port has no write method and a write port is never handed
 * to the reader, so the verifier cannot write through its clients even by mistake (VERIFY-7).
 */
import type { CustomerKey, TableKey } from './keys.js';

export interface GetItemInput {
  TableName: string;
  Key: CustomerKey;
  ConsistentRead: true;
}
export interface PutItemInput {
  TableName: string;
  Item: Record<string, unknown>;
  ConditionExpression: string;
  ExpressionAttributeNames: Record<string, string>;
}
export interface DeleteItemInput {
  TableName: string;
  Key: CustomerKey;
}
export interface GetObjectInput {
  Bucket: string;
  Key: string;
  VersionId?: string;
}
export interface PutObjectInput {
  Bucket: string;
  Key: string;
  Body: string;
  ContentType: string;
}
export interface DeleteObjectInput {
  Bucket: string;
  Key: string;
  VersionId: string;
}

/**
 * Outcome of one GetObject. `missing` is only a real HTTP 404 `NoSuchKey` or `NoSuchVersion`; every
 * other failure (403, throttling, time-out, a missing bucket) is thrown by the port.
 * `deleteMarker` reports the `x-amz-delete-marker` header of the 404: `true` means the current version
 * is a delete marker, so older versions can remain; `undefined` means the response headers were not
 * available, so that question cannot be answered.
 */
export type GetObjectResult =
  | { kind: 'object'; body: string; versionId?: string }
  | { kind: 'missing'; code: 'NoSuchKey' | 'NoSuchVersion'; deleteMarker: boolean | undefined };

export interface DynamoReadPort {
  getItem(input: GetItemInput, signal: AbortSignal): Promise<{ Item?: Record<string, unknown> }>;
}
export interface S3ReadPort {
  getObject(input: GetObjectInput, signal: AbortSignal): Promise<GetObjectResult>;
}

export interface DynamoWritePort {
  /** `condition-failed` only for DynamoDB's `ConditionalCheckFailedException`; other errors are thrown. */
  putItem(input: PutItemInput): Promise<'written' | 'condition-failed'>;
  deleteItem(input: DeleteItemInput): Promise<void>;
}
export interface S3WritePort {
  /** `versionId` is the `x-amz-version-id` of the new version, absent if the bucket is not versioned. */
  putObject(input: PutObjectInput): Promise<{ versionId?: string }>;
  deleteObject(input: DeleteObjectInput): Promise<void>;
  /** Reads one named version for the restore import (`s3:GetObjectVersion` on the writer role). */
  getObjectVersion(input: GetObjectInput & { VersionId: string }): Promise<GetObjectResult>;
}

export interface CaseTableGetInput {
  TableName: string;
  Key: TableKey;
  ConsistentRead: true;
}
export interface CaseTablePutInput {
  TableName: string;
  Item: Record<string, unknown>;
  ConditionExpression?: string;
  ExpressionAttributeNames?: Record<string, string>;
  ExpressionAttributeValues?: Record<string, unknown>;
}
/**
 * The Cases table, with the Lambda's own role. Only GetItem and PutItem, the actions the stack grants
 * on that table (`infra/lib/afterimage-stack.ts`).
 */
export interface CaseTablePort {
  getItem(input: CaseTableGetInput): Promise<{ Item?: Record<string, unknown> }>;
  /** `condition-failed` only for DynamoDB's `ConditionalCheckFailedException`; other errors are thrown. */
  putItem(input: CaseTablePutInput): Promise<'written' | 'condition-failed'>;
}

/**
 * A DynamoDB attribute value in the JSON form the stream delivers and the low-level client sends.
 * Only the types the case writers produce: string, number (a decimal string), boolean, null, map, list.
 */
export type AttributeValue =
  | { S: string }
  | { N: string }
  | { BOOL: boolean }
  | { NULL: true }
  | { M: AttributeMap }
  | { L: AttributeValue[] };
export type AttributeMap = { [name: string]: AttributeValue };

export interface ReplicaPutInput {
  TableName: string;
  Item: AttributeMap;
  ConditionExpression: string;
  ExpressionAttributeNames: Record<string, string>;
  ExpressionAttributeValues: AttributeMap;
}
/**
 * The CustomerAnalytics table, for the replica Lambda only. Conditional PutItem only, the one action
 * ReplicaRole has on that table. Items stay in AttributeValue form, so a stream image is copied
 * without converting its numbers.
 */
export interface ReplicaTablePort {
  /** `condition-failed` only for DynamoDB's `ConditionalCheckFailedException`; other errors are thrown. */
  putItem(input: ReplicaPutInput): Promise<'written' | 'condition-failed'>;
}

export interface ReadPorts {
  dynamo: DynamoReadPort;
  s3: S3ReadPort;
}
export interface WritePorts {
  dynamo: DynamoWritePort;
  s3: S3WritePort;
}
