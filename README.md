# Afterimage

**Erase a customer record. Restore a backup. Then read the primary again to see whether the record came back.**

[Live demo](https://afterimage.web.id) | [Demo video (under 3 min)](https://youtu.be/nv6ybJa3pjE) | [How Kiro was used](backend/docs/KIRO-USAGE.md) | [Security and privacy](backend/docs/SECURITY-PRIVACY.md) | [Demo shot list](backend/docs/DEMO.md) | [Build log](backend/docs/BUILD_LOG.md)

Kiroween 2026, **Costume Contest**. A Halloween shadow theatre built around a real privacy problem: a deletion request can succeed in the primary database while copies survive in an analytics replica, a file export and a backup snapshot.

> All data is fictional. One synthetic customer (Evelyn Marlow, `CUS-0713`) lives in one isolated case. Afterimage is a demonstration, not a compliance product. It makes no GDPR or legal-erasure claim.

## The idea

"Deleted" is a claim. Afterimage only reports what a direct read of a store returns, and it shows the UTC time of that read.

One run proves three facts:

1. After the erase, a fresh read of the **primary** finds nothing.
2. The **backup** still holds a version with the record.
3. After the restore, a new read of the primary finds the record again.

If a read fails, the store is shown as **unverified**, never as clear. A return is only reported after a matching new read.

## The four stores

| Store | Backed by (AWS) | Role |
|---|---|---|
| `primary` | DynamoDB table | The record being erased |
| `analytics` | DynamoDB replica table | Follows primary changes asynchronously through DynamoDB Streams |
| `export` | S3 object | A file export |
| `backup` | Versioned S3 snapshot | The retained copy that can bring the record back |

## Try it

Open the live AWS demo above at `afterimage.web.id`, the custom domain on CloudFront. The header says **Connected workspace** and the first action is **Erase primary record**. The default local frontend shows **Demo workspace** and runs in the browser.

1. **Erase primary record** removes the active record. Its finding stays pending.
2. **Scan all locations** reads the four stores. Look for a headstone on the primary and a ghost in the backup vault. The export also survives primary erasure. Analytics can still contain the record or already be clear when the scan reaches it. A dashed path marks the possible restore.
3. **Restore from backup** reads the retained S3 version, imports its record into DynamoDB and checks the primary again. A confirmed return brings the apparition out of the primary grave. If the import succeeds but the primary read fails, the log records the import and the primary remains unverified. Reduced motion shows a still portrait for a confirmed return.
4. **View certificate** lists the latest findings and the primary readings on either side of the last import. **Print / save PDF** exports them.

Select a location to read its evidence or to erase and recheck one copy. **Replay the return** replays a confirmed apparition in the current case without issuing another restore. Save the certificate before refreshing. Both **Reset case** and a browser refresh start a new investigation. The in-page **Reload case** action offered after a request error rereads the current case while it is open.

The logical snapshot name `SNP-0042` is reused across cases. To trace the published video, compare the source version and record tag in the masked AWS reads for its main case. The failed-read control used a separate case. [Main case evidence](backend/docs/evidence/case-b26a88a4153a-aws-reads.json) · [Control evidence](backend/docs/evidence/case-59ecb1ac8fc3-aws-reads.json) · [Checklist for the next recording](https://github.com/fajaraji/afterimage-kiroween/issues/24)

## How it works

```
Browser (static Next.js export)
   |  POST /cases   GET /cases/{id}   POST /cases/{id}/commands
   v
CloudFront --> API Gateway HTTP API --> Lambda (Node.js) --> DynamoDB + S3 (versioned)
```

- Responses are synchronous and return the full case file. Commands are deduplicated by `commandId`. A stale `expectedRevision` returns 409.
- **Same address for site and API.** CloudFront serves the static site from a private S3 bucket and sends `/cases` and `/cases/*` to the API, so browser calls are same-origin. The live site uses the custom domain `afterimage.web.id`; the stack imports an existing ACM certificate and does not manage DNS.
- **No cookies and no visitor identifiers.** The unguessable case ID is the only access credential. Unknown or expired IDs return 404 and case data expires after a short TTL.
- The server derives every table, key and path from the case ID. The client never names a resource.
- State-proving DynamoDB reads use `ConsistentRead`. S3 checks name the versioning scope, because a delete marker can hide an object while older versions remain.
- The stack is AWS CDK v2 in TypeScript. CloudFront serves the static Next.js export from a private S3 bucket and routes case requests to API Gateway. The backend seeds synthetic data in DynamoDB and S3 and stores the S3 version returned at snapshot creation. [AWS run log](backend/docs/BUILD_LOG.md)

Contract: [docs/backend-contract.md](docs/backend-contract.md). Architecture: [backend/docs/ARCHITECTURE.md](backend/docs/ARCHITECTURE.md).

## Built with Kiro

The backend was specified and built with Kiro. The root [`.kiro/`](.kiro) directory holds the work:

- **Specs:** foundation (01), deletion replay (02), verification (03), reporting and submission (05), AWS serverless (06) and the demo video (10). Numbers 04 and 07 to 09 are unused.
- **Steering:** product, guardrails, engineering, repo layout, API contracts, frontend and AWS-first rules, including the rule that no deploy, IAM change or spend happens without owner approval.
- **Hook, agents and skills:** a save-time workspace check, three review and scenario agents, and four skills.

[backend/docs/KIRO-USAGE.md](backend/docs/KIRO-USAGE.md) lists what was actually used and what was not (no MCP servers, no property-based tests). The frontend was built by a teammate with Codex before the backend plan was imported. The demo video was made with HyperFrames and an ElevenLabs voiceover.

## Run it locally

Node.js 22.13 or newer.

```sh
# Frontend (repository root)
npm ci
npm run dev          # http://localhost:3000, browser-only Demo workspace
npm test
npm run typecheck
npm run build        # static export in out/

# Backend (backend/)
cd backend
npm ci
npm run build -w @afterimage/contracts
npm run build -w @afterimage/aws-adapters
npm run build -w @afterimage/api
npm test
npm run validate:starter
npm run audit:submission
```

To point the frontend at an API, set `NEXT_PUBLIC_AFTERIMAGE_API_BASE` to the HTTPS API origin (for example `https://api.example.org/v1`) before building. The interface then switches to **Connected workspace**. Deployment steps, including the optional custom domain, are in [backend/infra/README.md](backend/infra/README.md). Deploying creates AWS resources and costs money, so do it only in an account you own.

For local integration, run `npm run dev` from `backend/` after building the workspace packages above. Set `NEXT_PUBLIC_AFTERIMAGE_API_BASE=http://localhost:8787` in the frontend environment and restart Next.js. That configuration exercises the HTTP API with in-memory stores. The AWS release sets the API base at frontend build time. [Deployment steps](backend/infra/README.md)

## Repository map

| Path | Contents |
|---|---|
| `app/`, `components/`, `lib/`, `public/`, `tests/` | Next.js frontend |
| `backend/apps/api` | Request handler and local Fastify dev shell |
| `backend/apps/lambdas` | Lambda entry points for the three routes and the analytics replica |
| `backend/packages/*` | Contracts, engine and the DynamoDB and S3 adapters |
| `backend/infra` | CDK stack: API, tables, buckets, CloudFront site, optional custom domain, budget alert |
| `backend/docs` | Architecture, security, demo shot list, build log, evidence |
| `video/` | Demo video sources |
| `submission-assets/` | Devpost cover, logo and gallery screenshots with their HTML sources |
| `docs/` | Browser API contract and the frontend team's backend handoff (Indonesian) |
| `.kiro/` | Specs, steering, hook, agents, skills |

## Limits

- Synthetic data only. No production connectors, no arbitrary delete endpoints.
- The case ID is a capability link, not authentication.
- Case data is short-lived by design.

## Assets and license

The cemetery, harvest moon, gates, jack-o'-lanterns and apparitions are drawn in Canvas. The score mixes chapel bells, a filing drawer, paper, a stone door and a creature snarl. Creature recordings come from Freedoom and the CC0 foley is by laleksic ([recording credits](public/licenses/Cemetery-audio.txt)). DM Sans and Germania One are bundled under the SIL Open Font License. Lucide supplies the icons. License notices are in [public/licenses](public/licenses). The source is available under [MIT](LICENSE).