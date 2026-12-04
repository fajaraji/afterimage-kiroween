# Changelog
Entries are newest first. Dates and evidence for each item are in `docs/BUILD_LOG.md`.
## 2026-12-04
- Custom domain for the CloudFront site: optional CDK context `afterimage:siteDomain` and `afterimage:siteCertificateArn` (`infra/lib/site-domain.ts`). The stack imports an existing us-east-1 ACM certificate and creates no DNS. The owner reports the deployment of https://afterimage.web.id. `infra/cdk.json` still names the old origin.
- Demo video (168 s) approved and uploaded: https://youtu.be/nv6ybJa3pjE. Sources are in `video/`, evidence for two cases in `docs/evidence/`.
- Devpost cover, logo and gallery screenshots added in `submission-assets/`.
- Docs reconciled with the code: file index rebuilt, status texts, package READMEs, fixtures README.
## 2026-12-03
- Evaluation row 5 run on AWS (failed read after a restore import). Browser check through CloudFront. Cost Explorer export recorded. Kiro usage write-up (`docs/KIRO-USAGE.md`). Sanitized evidence export and submission audit (spec 05).
## 2026-12-02
- Frontend hosting moved to S3 and CloudFront on the same address as the API (spec 06 task 10). Reset on reload (task 11, ADR-0008).
## 2026-12-01
- Sandbox deploy of `AfterimageDev` and the evaluation table on AWS (spec 06 tasks 8.4 and 9).
## Merge into the Afterimage repo
- Merged into the Afterimage repo. Category is Costume Contest (ADR-0007). Backend follows the frontend browser API (`/cases`). No cookies or visitor identifiers (ADR-0008). Specs 01, 02, 03, 05 and 06 rewritten. The Frankenstein-era plan (specs 04, 07 to 09, Strands and agent-action docs, ADRs 0004 to 0006) was removed. AWS adapter test fakes page like real DynamoDB and S3.
## Earlier scaffold (0.0.1 to 0.0.4, 2026-11-07)
- Project documentation, Kiro steering, specs, skills, agents and hook, and a minimal API scaffold. Versions 0.0.2 to 0.0.4 planned an AWS-first Strands investigator and a Frankenstein category; both plans were dropped and nothing of them was deployed.