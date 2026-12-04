# Roadmap (Costume Contest, evidence first)
**Status:** phases 1 to 6 are done except the items in the "Open" list below. `AfterimageDev` and the CloudFront site are deployed to a sandbox account (spec 06 tasks 8.4 and 10.2), and the site uses the custom domain https://afterimage.web.id. The browser check through CloudFront ran on 2026-12-02 and 2026-12-03 (task 10.3). The owner's Cost Explorer export, received 2026-12-03, shows 0 USD for every listed service, with its limits in "Cost" in `../infra/README.md` (task 10.4). The demo video is uploaded. Deploy, `cdk bootstrap`, IAM changes and spend need the owner's explicit approval. Deadline: Dec 4, 2026 2:00 PM PST.

| Phase | Deliverable | Verification gate |
|---|---|---|
| 1 | Spec 01 tasks 8–10: four stores, finding mapping, `CaseFile` contract | Unit and contract tests pass |
| 2 | Spec 06 tasks 1–2: local `/cases` API, frontend connects locally | Frontend shows Connected and completes erase, scan, restore against in-memory adapters |
| 3 | Specs 02 and 03: commands, restore, verification | T-01 to T-10 pass |
| 4 | Spec 06 tasks 3–7: CDK synth, AWS adapters, replica, limits | Synth and diff reviewed by the owner |
| 5 | Spec 06 tasks 8–10: sandbox deploy, evaluation table, frontend on S3 + CloudFront | Real results recorded in `BUILD_LOG.md` |
| 6 | Spec 05: evidence export, audit script, video, submission | Public repo, working URL, video under 3 minutes |

## Cut lines
1. If the AWS flow is not working end to end a week before the deadline, stop adding features and fix correctness.
2. Never ship a `return` event that a read did not confirm. Cut features before cutting verification.
3. Freeze features three days before the deadline. Use the rest for security, accessibility, the live URL and the submission.

## Open
- Specs 02 and 03 tasks marked "Open:", and spec 01 tasks 6 and 7.
- `infra/cdk.json` does not yet name the custom domain (`../infra/README.md`, "Custom domain").
- Muted viewing of the video by a new viewer, a playback test from the YouTube page, and the Devpost entry (`HACKATHON.md`).

## Deferred
Per-revision certificate archive, extra stores, authentication, multi-region.