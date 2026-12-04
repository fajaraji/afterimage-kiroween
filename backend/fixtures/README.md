# Fixtures
Four fictional `CaseFile` snapshots of one case (Evelyn Marlow, `CUS-0713`): `case-start.json`, `case-erased.json`, `case-scanned.json` and `case-restored.json`. They are test inputs and expected shapes, copied from what `startDemo` and `runDemo` in `../../lib/case.ts` produce. `packages/aws-adapters/src/case-state.test.ts` and `scripts/export-evidence.test.mjs` use them. A fixture is never evidence of an observed result.

Evidence from real runs on AWS is a different thing. It lives in `../docs/evidence/` (sanitized files from `npm run export:evidence`) and is described in `../docs/BUILD_LOG.md`.

The earlier scenario and agent-action fixtures were removed with the old plan (ADR-0007).