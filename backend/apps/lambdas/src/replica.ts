/**
 * DynamoDB Streams consumer that fills the analytics replica (spec 06 task 6; AWS-5).
 *
 * The logic is `createReplica` in `packages/aws-adapters` (`replica.ts`): every INSERT, MODIFY and REMOVE
 * from the Customers stream becomes one conditional PutItem on `ANALYTICS_TABLE`, guarded by the
 * record's sequence number, so a redelivered or older record changes nothing. The handler returns
 * `batchItemFailures` with the first record whose write failed; the event source mapping in
 * `infra/lib/afterimage-stack.ts` enables ReportBatchItemFailures, so Lambda retries from that record.
 *
 * The table name comes only from the environment the stack sets. A missing or invalid name throws inside
 * the invocation, so the batch fails instead of being reported as applied.
 */
import { createAwsReplica, type AwsReplicaOptions, type Env, type Replica, type StreamBatchResponse } from '@afterimage/aws-adapters';

export function createReplicaHandler(env: Env, options: AwsReplicaOptions = {}): (event: unknown) => Promise<StreamBatchResponse> {
  let replica: Replica | undefined;
  return async (event) => {
    replica ??= createAwsReplica(env, options);
    return replica.apply(event);
  };
}

export const handler = createReplicaHandler(process.env);
