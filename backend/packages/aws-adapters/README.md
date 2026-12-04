# AWS adapters
DynamoDB and S3 implementations of the store, case-state, active-case and replica interfaces (spec 06 tasks 4 to 7).

- Keys come from the case ID only (`keys.ts`). Clients never name a table, bucket, key or ARN.
- `ports.ts`: the small client surfaces. The reader has no write method; the writer is never handed to the reader (VERIFY-7).
- `reader.ts`: primary reads use `ConsistentRead`; the backup is read by the `VersionId` recorded at seed; a failed read is `unreachable`, never `clear`.
- `writer.ts`: conditional import (no overwrite of a live record), snapshot delete by exact version.
- `case-state.ts`, `active-cases.ts`: case state with conditional revision writes, and the global case cap.
- `replica.ts`: idempotent copy of the primary stream into the analytics table.
- `sdk.ts`, `credentials.ts`: AWS SDK v3 bindings; the reader signs with the assumed `VerifierRole`.
- `testing/`: fakes that page like real DynamoDB and S3. Tests use these; real behavior was checked on AWS in spec 06 task 9 (`../../docs/BUILD_LOG.md`).