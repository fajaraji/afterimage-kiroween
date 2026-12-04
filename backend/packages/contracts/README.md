# Shared contracts
Types and strict runtime parsers (no dependencies) shared by the API, the adapters and the Lambdas.

- `validate.ts`: allowlists (`STORE_IDS`: `primary`, `analytics`, `export`, `backup`) and parsers for untrusted JSON. An ID becomes a store ID only through the allowlist, and no value is ever used as an ARN, path or query.
- `casefile.ts`, `limits.ts`: the `CaseFile` shape the frontend validates in `../../../lib/case.ts`, and the request limits.
- `case-stores.ts`: the `StoreReader` and `StoreWriter` interfaces.
- `case-state.ts`, `case-state-conformance.ts`: the case-state store interface and the conformance suite that the in-memory and DynamoDB implementations both run.

`index.ts` still exports the run model of the earlier plan (`SCENARIO_IDS`, `RunEvidence`, action types). The `/cases` flow does not use it. Spec 01 design ("Older run contracts") says to retire it once nothing imports it and to update its tests rather than delete them. TypeScript types are not validation: parse every request body at the edge.