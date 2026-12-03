# API shell
The `dev` script of `@afterimage/api` starts the local Fastify server on `127.0.0.1:8787` (`API_HOST`, `API_PORT`). It serves the three contract routes `POST /cases`, `GET /cases/{id}` and `POST /cases/{id}/commands` over in-memory fakes (`src/handler.ts`). Local only, not deployed, fictional data. Do not treat a response from this shell as evidence about AWS.

Limits (spec 06 task 7), none based on visitor identity:
- A body over 16 KiB gets `413 {"code":"BODY_TOO_LARGE"}`, also when Fastify's `bodyLimit` refuses it.
- `POST /cases` gets `429 {"code":"CASE_LIMIT_REACHED"}` once `MAX_ACTIVE_CASES` cases (default 100) hold a live lease.
- A case expires `CASE_TTL_SECONDS` (default 3600) after its last write; then GET and commands get `404 {"code":"CASE_NOT_FOUND"}`.
- Fastify's logger is off. Each request writes one JSON line to stdout with the method, route template, status, short error code, command type and the first 12 hex characters of the SHA-256 of the case ID. No case ID, IP address, user agent, cookie or body.

The package exports one module, `@afterimage/api/handler` (`dist/handler.js`), which the route Lambdas in `apps/lambdas` use with the AWS adapters (spec 06 task 8.2). Build it first (`npm run build` from `backend/`).
