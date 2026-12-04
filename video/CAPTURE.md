# Capture log

## Tools and access (task 1, checked 2026-12-03)

| Item | Result |
|---|---|
| Node.js | v24.18.0 |
| npm | 12.0.1 |
| HyperFrames CLI | 0.10.10, signed in (OAuth, valid until 2026-12-13), plan Free, `usage --json` reports "unknown" |
| ffmpeg / ffprobe | 9.0-full_build (gyan.dev), installed. Nothing was installed in this task |
| agent-browser | 0.45.0, `doctor --offline --quick`: 7 pass, 0 warn, 0 fail. Chrome 158.0.8127.88 |
| AWS CLI | 2.43.0 |
| AWS identity | IAM user `afterimage-admin` (not root), region ap-southeast-1. Account ID masked |
| ElevenLabs key | Present in the root `.env` per the owner. Not read by the agent (Kiro blocked the read). Plan tier: owner to report; if Free, the YouTube title needs "elevenlabs.io" |
| HyperFrames `check --json` | 0 errors, 0 warnings on the title card |
| Root `npm.cmd run typecheck` / `npm.cmd test` | pass / 18 of 18 pass |
| `node --test "video/scripts/test/*.test.mjs"` | 4 of 4 pass |

## Takes

### Main run, case A (task 5, 2026-12-03)
Owner approval (VIDEO-8): 1 case plus 1 spare, read-only AWS calls. The spare was not used. Case hash `b26a88a4153a`. The case ID was kept only in a `%TEMP%` state file, now deleted. Evidence: `backend/docs/evidence/case-b26a88a4153a.json` (exported 2026-12-03, within the hour, `dirty: true`) and `case-b26a88a4153a-aws-reads.json` (masked). The page was not reloaded during the case.

| Take | Start (UTC) | Footage | Click log |
|---|---|---|---|
| `caseA-main` | 2026-12-03 17:29:17.4 (video start, ±0.53 s; `record start` ran 17:29:16.9 to 17:29:18.0) | `video/assets/footage/caseA-raw.webm` (60 fps, 179.9 s) and `caseA-30fps-intra.mp4` (1920x1080, constant 30 fps, 5398 frames, all-intra) | `video/capture/caseA-main.json` |

Click log of `caseA-main` (ms from video start; command response ends in brackets):
1. 12 166 "Erase primary record" (response end 13 843)
2. 24 691 "Scan all locations" (25 454)
3. 94 494 "Restore from backup" (95 334)
4. 124 903 "View certificate"
5. 140 297 "Investigation" (back to the map)
6. 153 080 "Analytics replica, Recheck needed. View evidence" (selects the store)
7. 163 804 "Recheck this location" (164 313)
8. 225 308 "Certificate" nav link. This click came after `record stop` (the video is 179.9 s), to take the 2x certificate still. Not in the footage.

Sequence and UTC times (from the evidence file and the AWS reads file):
- Scan: primary and analytics clear 17:29:42, export and backup found.
- AWS read 1 (primary `get-item --consistent-read`): 17:30:10.955Z, no `Item`. Object versions listed. Snapshot version `VGPZDjrl` read at 17:30:37.973Z, holds `CUS-0713` and the record tag.
- Restore: event 17:30:52.452Z, return confirmed 17:30:52.492Z (seq 7, then 8).
- AWS read 2: 17:31:12.802Z, item back with `restoredFrom` SNP-0042, version `VGPZDjrl`, command `cf83c58f`. The tag equals the snapshot's tag.
- Apparition footage (response end + 1.78 s to + 5.65 s, 97.1 s to 101.0 s): 88 distinct frames in 3.87 s with `mpdecimate`, about 22.7 effective fps, above the 20 fps threshold. The spare case and the replay cover were not needed.
- "Connected workspace" is on the page (checked in the DOM).
- Stills at 2x: `video/assets/stills/caseA-ledger-2x.png` (map and ledger after the analytics recheck) and `caseA-certificate-2x.png`.
- Recording start gap: the click log uses the midpoint of the `record start` call, so audio cues may need a shift of up to 0.53 s.
- Slip to note: the snapshot body in S3 contains the case ID, and one console print of it appeared in the agent's session output. The committed files do not contain it (checked), and the masked file drops that field.

Rehearsal takes are below.

## Rehearsal and capture method (task 4, 2026-12-03)
Two throwaway cases were opened on the live site (approved maximum; hashes of the case IDs: `84837ee01d89`, `9e0575908399`). The IDs were kept only in `%TEMP%` state files, which are deleted. Browser: agent-browser 0.45.0 with `--allowed-domains d3gqz5mr2cdh01.cloudfront.net`, viewport 1920x1080. Nothing else was touched (no AWS, IAM or ElevenLabs).

| Item | Result |
|---|---|
| Observation-only logger | `video/scripts/capture-logger.js`, injected with `--init-script`. One passive capture-phase click listener and one PerformanceObserver on `/commands`. It never reads URLs. `build-click-log.mjs` writes `video/capture/<take>.json` with times in ms from the recording start |
| Case A1 (device scale 1, screencast, 30 fps) | Worked. Erase, scan, restore, certificate all ran. 71.8 s, 2153 frames written, 412 distinct frames from Chrome. Click log: `video/capture/rehearsal-s1.json` (4 clicks, 3 commands, each with a response end). Video start is known to within about 0.3 s (the time between the `record start` call and its return) |
| Case A2 (device scale 2 via `set viewport 1920 1080 2`) | Not usable for video. `record stop` failed with "Recording encoder fell more than 500 ms behind capture", and no file was kept. Also, `click @ref` lands at half the coordinates under scale 2 (clicked at 572,485 instead of 1145,971); `mouse move` at doubled coordinates hit the right spot. Screenshots at scale 2 work and are 3840x2160 |
| Apparition frames, case A1, first play (restore response + 1.78 s to + 5.65 s) | 168 frames written; ffmpeg `mpdecimate` keeps 61, so **10.9 effective fps** (about 36 % of 30). Per second: 29, 9, 17 distinct frames, then the scene ends. Frames drop on a cold first play |
| Apparition, "Replay the return" (no new command, no new case), 30 fps recording | 114 frames, 85 distinct = **22.4 fps** (steady 21 to 26 per second) |
| Apparition, replay, `--fps 60` recording | 228 frames, 99 distinct = **26.1 fps**. Chrome delivers about 26 to 30 distinct frames per second at best |
| gdigrab fallback | Not tried. The display is 1138x711, so a headed 1920x1080 window cannot be captured whole, and a third case was outside the approval. Open risk for task 5, see below |
| Frame-duplicate metric | `mpdecimate` is the measure. Exact frame-hash counts (`framemd5`) are not reliable because x264 re-encodes duplicate input slightly differently |
| Conversion | `ffmpeg -r 30 -fps_mode cfr -c:v libx264 -preset slow -crf 12..14 -x264-params keyint=1 -pix_fmt yuv420p -an`. Constant 30 fps, 1920x1080, yuv420p, 600 frames for the 20 s clip. All-intra is large: about 240 MB for 72 s at crf 12 |
| Stills at 2x | `video/assets/stills/rehearsal-ledger-2x.png` and `rehearsal-certificate-2x.png`, 3840x2160, taken with `set viewport 1920 1080 2` then `screenshot` |
| Rehearsal clip | `video/assets/footage/rehearsal-clip-20s.mp4` (20 s from 28 s of case A1: scan click at 1.13 s, restore click at 12.87 s, apparition from about 15.5 s). Scene `video/compositions/rehearsal.html` (built by `scripts/build-rehearsal.mjs`), mounted in `index.html` at 4 s. `check --json`: 0 errors, 2 warnings (no sound, 3.25 s still title card), both expected for a rehearsal. Snapshot at 16.87 s shows the cursor on "Restore from backup". Studio: `http://localhost:3002/#project/video` |

### Chosen capture method for tasks 5 and 6
- agent-browser, device scale 1, 1920x1080, `record start <file> --fps 60`, then convert to constant 30 fps all-intra. Do not use scale 2 for video.
- Stills at 2x: switch to `set viewport 1920 1080 2`, take the screenshot, switch back. Use `mouse move` and `down`/`up` only at scale 1.
- Click positions come from the page log, not from the recording. Use `click @ref` (quote it in PowerShell: `'@e24'`).
- Do not use `wait --text`; it hung twice in this session. Poll with `snapshot -i` or `eval`.
- Open risk: the first (cold) apparition in a fresh case dropped to 10.9 fps at `--fps 30`, while a replay ran at 22 to 26 fps. The `--fps 60` setting was measured only on a replay. In task 5, use the spare case if the first take of the apparition is below about 20 effective fps. If it is, cover the main take's apparition with the replay footage of the same case ("Replay the return"), which uses the same animation and no new command.
- Time origin: the click log times are ms from the recording start. The case ID source is the page's own `/cases/<id>/commands` request in `network requests`; take the last unique match, because the log keeps earlier pages' requests.

### Control run, case B (task 6, 2026-12-03)
Owner approval (VIDEO-8): the exact commands and the policy JSON were shown and approved; 1 case plus 1 post-check case. Case hash `59ecb1ac8fc3` (a first, mistaken hash `0bfe935e70c3` came from a script slip and was not used). The case ID was kept only in a `%TEMP%` state file, deleted at the end. Page loads also create a case, so the page load before "Reset case" and the page load of the post-check case each opened one more unused case. Evidence: `backend/docs/evidence/case-59ecb1ac8fc3.json` (exported 2026-12-03, within the hour) and `case-59ecb1ac8fc3-aws-reads.json` (masked).

IAM Deny added (UTC): 2026-12-03T17:45:27Z
IAM Deny removed (UTC): 2026-12-03T17:48:50Z

- Inline policy `AfterimageVideoControlDenyPrimaryRead` (one `Deny dynamodb:GetItem` on the Customers table) on the stack's `VerifierRole`. Erase and scan ran first, with normal permissions. Wait before the restore: about 3 min (the restore ran 17:48:29Z, 182 s after the add).
- Removal confirmed: `list-role-policies` shows only the stack policy (`VerifierRoleDefaultPolicy...`), `simulate-principal-policy` for `dynamodb:GetItem` on Customers returns `allowed`. The Deny was in place for 3 min 23 s.
- Result: events 1 to 8 are opened, erasure, 4 inspections, restore (seq 7), then inspection "unverified" (seq 8). There is no `return` event. Primary shows "Out of scope"; the guide text and the certificate gap ("Unverified", "Copies remain", "The read failed. This location is unverified.") are on screen. The hinge played, with no apparition.
- Owner-credential read, 17:51:26.603Z: `get-item --consistent-read` on case B found the item with `restoredFrom` SNP-0042. Only the verifier's read was blocked.
- Post-check case, 17:54:41Z (a few minutes after removal): erase, scan, restore, primary showed "Resurrected". Recorded in `backend/docs/evidence/case-59ecb1ac8fc3-postcheck.json`.

| Take | Start (UTC) | Footage | Click log |
|---|---|---|---|
| `caseB-control` | 2026-12-03 17:44:35.9 (video start, ±0.16 s; `record start` ran 17:44:35.7 to 17:44:36.0) | `video/assets/footage/caseB-raw.webm` (60 fps, 301.6 s) and `caseB-30fps-intra.mp4` (constant 30 fps, all-intra) | `video/capture/caseB-control.json` |

Click log of `caseB-control` (6 clicks, 3 commands, in ms from video start): "Reset case" (opens the dialog; recorded), "Reset case" (confirm), "Erase primary record", "Scan all locations", "Restore from backup" (response end 233 695), "View certificate". The recording includes the 150 s wait (about 17:45:30 to 17:48:20); cut it in the edit. The Deny add and remove calls happened between the scan and the restore, and after the restore, off screen.
