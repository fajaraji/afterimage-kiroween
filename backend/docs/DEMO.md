# Demo video (Costume Contest): final shot list and capture gates
**Status: the cut is approved (2026-12-04, 168 s, 1920x1080, 30 fps) and uploaded by the owner.** YouTube link: https://youtu.be/nv6ybJa3pjE (an agent did not watch it). The Indonesian storyboard is in `../../docs/backend-handoff.md`. Sources: `video/script.json`, `video/SCRIPT.md`, `video/REVIEW.md`, `video/YOUTUBE.md`.
| Time | Shot | On-screen message |
|---|---|---|
| 0:00-0:12 | Live map after the scan: headstones on primary and analytics, ghosts on export and backup | "Can you prove every copy is gone?" |
| 0:12-0:25 | Connected workspace, erase primary record | "Erased. Not yet proven." |
| 0:25-0:42 | Scan all locations, four reads with UTC times | "Primary read: absent", "Backup read: present" |
| 0:42-0:57 | Masked AWS CLI reads of the same case | "This backup still holds Evelyn's record" |
| 0:57-1:20 | Restore in one take, apparition, UTC stamp | "A new primary read found Evelyn again" |
| 1:20-1:44 | Certificate, S3 tag beside the DynamoDB tag, analytics recheck | "Same case. Same record tag." |
| 1:44-2:14 | Kiro files: steering rules, VERIFY-1, CMD-9, a test, the hook, an approval line | file paths |
| 2:14-2:34 | Control run in a separate case, verifier read blocked on purpose | "Import succeeded. Verification failed." |
| 2:34-2:48 | End card | "Built with Kiro - fictional data only" |
## Capture gates
Evidence files are under `backend/docs/evidence/`. Main run (case A): `case-b26a88a4153a.json` and `case-b26a88a4153a-aws-reads.json`. Control run (case B): `case-59ecb1ac8fc3.json`, `case-59ecb1ac8fc3-aws-reads.json`, and `case-59ecb1ac8fc3-postcheck.json`. Click logs: `video/capture/`. Take notes: `video/CAPTURE.md`.
- [x] Captions come from a real run's AWS output. Account IDs, ARNs, case IDs and physical names are masked. Evidence: the `-aws-reads.json` files.
- [x] The `return` event appears only after a new read matched the backup version. Evidence: `case-b26a88a4153a.json` (restore seq 7, return seq 8).
- [x] The control run is labeled as a separate run. Evidence: `case-59ecb1ac8fc3.json` (no `return` event); IAM Deny added 17:45:27Z, removed 17:48:50Z (`video/CAPTURE.md`).
- [x] Real Kiro usage is shown from the repository's own files (`video/assets/run-data.js`).
- [x] A sanitized evidence file for each recorded run is saved with the commit (`dirty: true`).
- [ ] Watched muted by someone who has not seen the app. Not done.
- [ ] Under three minutes, tested from a fresh browser on the YouTube page. Not done (uploaded, not yet tested); the cut is 168 s.

