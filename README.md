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
| `analytics` | DynamoDB replica table | A copy that erasure often misses |
| `export` | S3 object | A file export |
| `backup` | Versioned S3 snapshot | The retained copy that can bring the record back |

## Try it

Open the [live demo](https://afterimage.web.id). The label above the map says whether you are in the **Connected workspace** (real AWS reads) or the browser-only **Demo workspace**.

1. **Erase primary record** removes the active record. Its finding stays pending.
2. **Scan all locations** reads the four stores. The primary reads clear and three copies survive, drawn as ghosts. A dashed path marks a possible restore.
3. **Restore from backup** imports the snapshot and reads the primary again. A confirmed read brings the apparition out of the primary grave. Reduced motion shows a still portrait instead.
4. **View certificate** lists the latest findings and the primary readings on either side of the last import. **Print / save PDF** exports them.

Select any location to read its evidence or to erase and recheck a single copy. **Reset case** starts a new investigation.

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
- The stack is AWS CDK v2 in TypeScript. The frontend is hosted from a private S3 bucket behind CloudFront. A real run against AWS was recorded on 2026-12-03 (see `backend/docs/BUILD_LOG.md` and `backend/docs/evidence/`).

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
npm test
npm run validate:starter
npm run audit:submission
```

To point the frontend at an API, set `NEXT_PUBLIC_AFTERIMAGE_API_BASE` to the HTTPS API origin (for example `https://api.example.org/v1`) before building. The interface then switches to **Connected workspace**. Deployment steps, including the optional custom domain, are in [backend/infra/README.md](backend/infra/README.md). Deploying creates AWS resources and costs money, so do it only in an account you own.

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