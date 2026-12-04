# Design — 10
Paths are written from the repository root. This design is the owner-approved plan from the planning session held on the same day the spec was written. The facts below were read in that session.

## Before you start a task
- If the memory tool is available, read these memories: `afterimage-elevenlabs-video-only`, `afterimage-pr-delivery-workflow`, `afterimage-aws-failed-read-fault-injection`, `afterimage-no-vercel-mentions`, `powershell-script-pitfalls-windows`, `afterimage-backend-build-order-dist`, `afterimage-no-cookies-privacy`, `user-new-to-kiro-explain-basics`. A memory overrides this design where they conflict. Say so when that happens.
- Load these skills: `hyperframes`, `hyperframes-cli` and `media-use` before HyperFrames or audio work, and `agent-browser` before browser work. The manual steering file `.kiro/steering/submission-evidence.md` applies.
- Shell: Windows PowerShell 5.1. Chain with `;`, not `&&`. Call `npm.cmd` and `npx.cmd`. Read files with `Get-Content -Encoding UTF8`.
- HyperFrames commands run as `node "C:\Users\User\.kiro\skills\hyperframes\scripts\plugin-cli.mjs" <command>`. Run `init video` from the repository root and every other command from `video/`.
- The owner is new to Kiro. When you ask the owner to do something in Kiro, give the click path.

## Owner decisions
1. Storyline "Case ER-017": one case worked from the request to the certificate, with the live cemetery map as the home shot.
2. Finish within 24 hours: one recording session, ElevenLabs narration and effects, the app's own music, and Kiro shown from its real files.
3. The agent records the live site with agent-browser. The recording has no visible cursor and no app sound. The edit draws the cursor at the logged clicks and rebuilds the app's sound from its own files at the logged times.
4. The agent asks the owner to sign in to HyperFrames when it is needed.
5. The control run is a failed verifying read after the import, made with a temporary IAM Deny (see "Failed-read method" below).
6. Commit after recording. The evidence files will say `dirty: true`.
7. Study the 2025 winning videos as references before the script is final.
8. Format: 1920×1080, 30 fps, target 2:48, never above 2:55. Narration goes in an uploaded SRT and is not burned in. ElevenLabs is used for the video only. Nothing is deployed.

## Kiroween 2026 rules that shape the video
The live rules are at `https://kiroween.devpost.com/rules`. The planning session read them through a reader service because the page blocks automated fetches. Check them again before submitting.
- The submission period ends Dec 4, 2026, 2:00 PM PT (22:00 UTC; Dec 5, 05:00 WIB). No extensions.
- The video must be less than 3 minutes, show the project functioning, be public on YouTube only, and contain no third-party trademarks or copyrighted music without permission.
- The code must be on GitHub only, public, with an OSI license visible and `/.kiro` at the root. "Insufficient use of Kiro will result in disqualification."
- Judging uses five criteria, 20% each: Potential Impact, Technological Implementation, Design, Innovation/Idea and Presentation. The rules define Presentation as: "Does the video clearly demonstrate the project working end-to-end? Does the pitch communicate what problem is solved, who it's for, and why it matters? Is the overall presentation easy to follow? Is the presentation creative and memorable?"
- The Best Demo bonus ($1,000) goes to the top Presentation score among the top 10% of entries overall.
- Judging may use automated AI-driven analysis. Upload accurate captions, and add chapters to the description.
- The write-up topics include Kiro IDE/CLI/Web/Crew, custom agents, hooks, specs, steering, MCP, property-based testing and powers. Claim only what was actually used.

## 2025 references (input to task 2)
- Confirmed: InteractionKit won the 2025 Grand Prize, according to the description of `github.com/Harpita-P/Kiro-InteractionKit`. It is a Skeleton Crew template with two apps.
- The archived 2025 gallery (747 projects) starts with InteractionKit, UnitSet, SpookBnB, Faxi, rumorNet, Impulse Kit, Seance, Splat-n-Treat, BlueKai, donutamagotchi, Type To Death and Splice. Devpost usually lists winners first, but the archive shows no prize labels.
- The 2025 gallery is now at `https://kiroween-2025.devpost.com/project-gallery`, behind a bot check. Stop at any CAPTCHA or sign-in wall and ask the owner for the winner names and YouTube links.

## Facts the build relies on

### App (live, Connected)
- **Site and API:**
  - Site: `https://d3gqz5mr2cdh01.cloudfront.net`. The API is on the same address (`/cases`, `/cases/{id}`, `/cases/{id}/commands`), and the allowed origin is the site URL.
  - Reloading the page opens a new case. The case ID lives only in page memory, and the page never shows it.
  - A case expires 1 hour after its last command.
- **Synthetic data:**
  - Subject: Evelyn Marlow, `CUS-0713`. Case reference: `ER-017`. Snapshot: `SNP-0042`.
  - Stores: Primary database (DynamoDB), Analytics replica (DynamoDB Streams), File export (S3 object) and Backup vault (S3 snapshot).
- **Labels, verbatim:**
  - Header and buttons: "Connected workspace", "Erase primary record", "Scan all locations", "Restore from backup", "View certificate", "Recheck this location", "Erase this copy", and "Reset case" (its dialog is titled "Reset this case?").
  - Store states: "Recheck needed", "Verified clear", "Copy found", "Resurrected", and "Out of scope" (unverified).
  - Return stamp: "Return confirmed … Backup vault → Primary · HH:MM:SS UTC".
  - Certificate: "What changed at the primary database?", "Last read before import", "Read after import", "The read found no matching customer record.", "A read confirmed the record returned from snapshot SNP-0042 in the backup vault.", outcome "Copies remain", and "Case update N".
  - Restore event detail: "Snapshot SNP-0042 was imported from the backup vault into the primary database."
  - Failed-read case: guide text "The import was recorded, but the primary could not be read. The certificate shows that gap.", event "Primary database · Unverified", detail "The read failed. This location is unverified.", and certificate outcome "Unverified".
- **Behavior on AWS:**
  - The replica writes a delete marker about 1 s after the erase, so a scan reads 2 clear (primary, analytics) and 2 found (export, backup).
  - After a verified restore, analytics shows "Recheck needed", and a recheck finds the copy again.
  - A scan takes about 1 s and a restore about 0.6 s.
  - The account's Lambda concurrency limit is 10, so send requests one at a time.

### App sound (`lib/soundscape.ts`, `lib/haunting.ts`)
- **Bed:** `public/audio/chapel.mp3`, looped, with a mix gain of 0.88.
- **Erase:** `archive-drawer.mp3`.
- **Scan:** `index-read.mp3` once per store at +0, +0.25, +0.5 and +0.75 s. Pan is −0.4 for primary and export, +0.4 for analytics and backup.
- **Restore:**
  - `vault-hinge.mp3` at the response, panned 0.22.
  - The bed ramps to 0.07 within 0.24 s and recovers from +1.6 s (time constant 0.38 s).
  - On a confirmed return only: `crypt-roar.mp3` at +1.78 s. The score holds at 0.015 (time constant 0.12 s) and recovers from +7.15 s (time constant 1.2 s).
  - The scene retreats at +4.2 s and ends at +5.65 s.
- **Failed-read restore:** the hinge and the duck only, with no roar.
- **Credits:**
  - Creature vocals: the Freedoom project (BSD-3, `public/licenses/Freedoom.txt`).
  - Foley: laleksic (CC0).
  - The strings, celesta waltz and low impact were composed for the demo (`public/licenses/Cemetery-audio.txt`).
  - Fonts: DM Sans and Germania One (SIL OFL, `public/licenses/`).

### AWS
- **Stack:** `AfterimageDev` in `ap-southeast-1`. Physical names come from `aws cloudformation describe-stack-resources --stack-name AfterimageDev`. Never print or commit them.
- **Shell setup for AWS commands** (as in `backend/docs/BUILD_LOG.md`):
  - Remove `AWS_CONFIG_FILE`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_PROFILE` and any key variables.
  - Set `AWS_REGION` and `AWS_DEFAULT_REGION` to `ap-southeast-1`, and set `AWS_EC2_METADATA_DISABLED=true`.
  - Refresh `PATH` from the machine and user values inside each command.
  - Mask account IDs, case IDs and physical names before printing anything.
- **Keys:**
  - Customers and CustomerAnalytics: `pk` = `CASE#<caseId>`, `sk` = `SUBJECT#CUS-0713`.
  - Objects: `cases/<caseId>/exports/customers.csv` and `cases/<caseId>/snapshots/SNP-0042.json`, in a versioned bucket.
- **Main-case reads** (read-only; the owner approves them in task 5):
  - `dynamodb get-item --consistent-read --return-consumed-capacity TOTAL` on Customers, before and after the restore. Before: no `Item`. After: the item with `restoredFrom` (snapshot `SNP-0042`, its `versionId`, and the restore `commandId`) and the record tag.
  - `s3api list-object-versions --prefix cases/<caseId>/`.
  - `s3api get-object --version-id <seeded snapshot version>` on the snapshot. The body holds `CUS-0713` and the record tag.
  - `cloudformation describe-stacks` (for `LastUpdatedTime`) and `describe-stack-resources`.

### Failed-read method (first run 2026-12-03, case `3c6580a14cdd`, PASS)
1. With normal permissions, open a new case, erase and scan. The primary reads clear and the backup reads found.
2. Add an inline policy named `AfterimageVideoControlDenyPrimaryRead` to the stack's `VerifierRole`, with one statement: `Deny` `dynamodb:GetItem` on the Customers table ARN.
3. Wait at least 150 s. A 20 s wait was too short last time, and `simulate-principal-policy` reported the Deny before it applied to real reads.
4. Restore. Expected result:
   - a `restore` event, then an `inspection` "Primary database · Unverified", and no `return`;
   - primary `unreachable` with `checkedAt` null, labelled "Out of scope";
   - the hinge sounds, but no apparition appears.

   If the restore still returns, discard the case, wait longer and retry in a new case.
5. Remove the policy in the same session, even if a step failed. Confirm that `list-role-policies` shows only the stack policy and that `simulate-principal-policy` for `dynamodb:GetItem` on Customers returns `allowed`.
6. With the owner's credentials, run `get-item --consistent-read` on case B. It shows the record back, with `restoredFrom`: the import wrote it, and only the evidence read was blocked.
7. A few minutes later, run erase, scan and restore in a fresh case. It must show "Resurrected".

Log the times the policy was added and removed. While the Deny is in place, any visitor's restore fails.

### Evidence export
- **Command**, from `backend/`, within the hour:
  `$env:API_BASE='https://d3gqz5mr2cdh01.cloudfront.net'; $env:WEB_ORIGIN='https://d3gqz5mr2cdh01.cloudfront.net'; npm.cmd run export:evidence -- <caseId>`
  - It writes `backend/docs/evidence/case-<hash>.json`, where `<hash>` is the first 12 hex characters of the SHA-256 of the case ID.
  - It refuses to write if the output matches a leak pattern.
  - If `@afterimage/contracts` cannot be found, run `npm.cmd run build -w @afterimage/contracts` first.
- **Masked AWS reads** go next to it as `backend/docs/evidence/case-<hash>-aws-reads.json`:
  - logical names only ("Customers table", "case objects bucket");
  - version and command IDs cut to 8 characters;
  - no case ID, account ID or ARN.
- **Case ID handling:**
  - Take the ID from the page's own commands request in agent-browser's network log.
  - Keep it only in a state file under `%TEMP%`, print only its 12-hex hash, and delete the state file when the task ends.

### ElevenLabs
- **Key:** `ELEVENLABS_API_KEY` from the environment or the root `.env` (load it with `process.loadEnvFile`). Never print or log it.
- **Client:** REST calls with `fetch` from `video/scripts/elevenlabs.mjs`. No new dependency.
- **Narration:** `POST /v1/text-to-speech/{voice_id}/with-timestamps`, model `eleven_multilingual_v2`, a fixed `seed`, and `previous_text`/`next_text` for continuity between lines.
- **Voices and plan:** `GET /v2/voices` lists voices. `GET /v1/user/subscription` gives the plan tier.
- **Effects:** `POST /v1/sound-generation` with `model_id` `eleven_text_to_sound_v3` and `duration_seconds`. v2 is deprecated and will be removed on Mar 1, 2027.
- **Licensing:** the free plan has no commercial license and needs "elevenlabs.io" in the YouTube title. Paid plans include a commercial license.

### HyperFrames
- When you are signed in, its audio engine picks HeyGen voices first, and its effects come from Openverse. Use neither; import the ElevenLabs files as media.
- **Composition rules:**
  - Every timed element has `class="clip"`, `data-start` and `data-duration`.
  - Each composition has one paused timeline, registered on `window.__timelines`.
  - No `Date.now()`, unseeded random numbers, network fetches or timers.
  - Scripts never play or seek media. `<video>` elements are muted, and every `<audio>` has an `id`.
  - Asset paths start with `assets/...`. Fonts load by `@font-face` from `assets/fonts/`.
- **Work loop:** run `check --json` after every edit and `snapshot --review` for review. Run `preview --background` before the render, and render only after the owner approves the preview.
- **Footage:** convert recordings to constant 30 fps H.264 all-intra MP4 (`-x264-params keyint=1`, yuv420p).

## The film (draft; task 3 may adjust it, and the owner approves it)

About 252 words of narration (roughly 115 s of speech in 168 s). Placeholders such as `{{primaryClearAt}}` are filled from `video/assets/run-data.js`.

| # | Time | Picture (real footage unless noted) | On screen | Narration (draft) |
|---|---|---|---|---|
| 1 | 0:00–0:12 | Live map after the scan: headstones on Primary and Analytics, ghosts over File export and Backup vault | App line "Can you prove every copy is gone?" · "Fictional customer · Real AWS reads" | "A privacy officer erases a customer and closes the ticket. But backups keep copies, and one restore can bring her back." |
| 2 | 0:12–0:25 | Zoom in on "Connected workspace"; the cursor clicks "Erase primary record"; primary shows "Recheck needed" | "Erased. Not yet proven." | "This is Afterimage, live on AWS, with one fictional customer, Evelyn Marlow. A delete proves nothing yet, so the primary waits for a fresh read." |
| 3 | 0:25–0:42 | "Scan all locations": four reads land 0.25 s apart; ledger rows show UTC times; a dashed path runs from the vault to the primary | "Primary read: absent" → "Backup read: present" | "Then it reads all four stores. A headstone means the read came back empty. A ghost means it found her. The replica followed the delete. The export and the backup did not." |
| 4 | 0:42–0:57 | Zoom through the vault ghost into masked AWS CLI output of this case: DynamoDB GetItem (consistent read) with no Item; S3 GetObject of the snapshot version with `CUS-0713` | "This backup still holds Evelyn's record" · "AWS CLI · same case · IDs masked" | "The AWS CLI reads the same items. DynamoDB returns no item. One retained snapshot version in S3 still carries her customer ID." |
| 5 | 0:57–1:20 | One take: "Restore from backup", the vault hinge, near silence, the apparition at +1.78 s, the return route, the UTC stamp | "Snapshot imported" → "A new primary read found Evelyn again" | Before the click: "So restore that snapshot, the way a team would after an outage." After the stamp: "The import alone proves nothing. The new read does." |
| 6 | 1:20–1:44 | "View certificate": parchment, "What changed at the primary database?", the before and after reads with UTC times; the S3 record tag next to the restored DynamoDB tag; back on the map, the analytics recheck shows "Copy found" | "Same case. Same record tag." → "The replica copied her back" | "The certificate keeps both primary reads: empty before the import, Evelyn after it. The restored item carries the snapshot's record tag. And the replica has copied her again." |
| 7 | 1:44–2:14 | A headstone's "Verified clear" becomes rule 2 of `.kiro/steering/01-guardrails.md`; then VERIFY-1 and CMD-9; the test that checks CMD-9 with today's test run; the hook; one owner-approval line from `backend/docs/BUILD_LOG.md`; the custom-agent check line, if it ran | File paths as labels | "We built the backend with Kiro. Steering files hold the rules it could not break: never infer deletion from an animation or an HTTP success. Specs turned those rules into requirements, with tests written first. A hook checks the workspace whenever backend code is saved, and every AWS step waited for our approval." Optional, only if task 7's agent check ran: "A custom Kiro agent checked this script against the evidence." |
| 8 | 2:14–2:34 | The "Reset case" dialog opens case B; erase and scan; the verifier's read is blocked; restore: hinge, no apparition, primary "Out of scope", the guide text; the certificate gap; the CLI shows the record back in DynamoDB | "Control run · separate case" → "Verifier read blocked on purpose" → "Import succeeded. Verification failed." → "No confirmed return" | "A control run, in a second case. We block the verifier's read on purpose. The import succeeds, and the record is back in DynamoDB. Afterimage still won't call it a return, because its own read failed." |
| 9 | 2:34–2:48 | Back to case A's certificate; the end card: the app icon carried in, the wordmark, the site URL, `github.com/fajaraji/afterimage-kiroween` | "An erasure report is only as good / as its last verified read" · "Built with Kiro · fictional data only" | "Afterimage uses fictional data. The lesson is real: after every restore, read again." |

Text rules:
- On-screen lines are at most 6 words. Lines marked `verbatim` (app UI text, or the team's storyboard in `docs/backend-handoff.md`) may run to 12 words, split over at most 2 lines.
- No on-screen line repeats a narration sentence word for word.

## Look
- **Real footage first:** in product beats, footage covers at least 80% of the frame. The app's night colour #120e15 fills any remaining space. Never show small elements floating in an empty dark frame.
- **Accent #f7a466:** only on the return stamp, the end card, and at most one highlighted word per shot.
- **Certificate:** parchment #f1e6d4 with ink #33292d.
- **AWS CLI panel:** #160f19 with text in #f5e9df. Use a bundled monospace face if HyperFrames ships one; otherwise DM Sans with tabular numbers. Text is at least 28 px.
- **Kiro file cards:** panel #1e1721 with a #483541 line, and file paths in DM Sans 600.
- **Type:**
  - Germania One for titles, 72–96 px, tracking −0.8 px.
  - DM Sans for body text, at least 28 px.
  - All text stays inside the 80% title-safe box.
- **Motion:**
  - The camera moves in 0.5 s (power2.inOut) to the control the cursor needs, then holds while the UI acts. One main camera move per shot.
  - Enter each scene through an object already on screen: vault ghost → AWS panel; "View certificate" → parchment; headstone → Kiro file; "Reset case" dialog → control case.
  - Titles land and hold. Nothing floats, breathes or drifts.
- **Cursor:** drawn at 4–7% of the frame height. It enters from off-screen, and each click lands on the frame where the next change starts.
- **Zooms:** 1.6–2× on stills captured at 2× for text.
- **Banned:** browser chrome; AWS or Kiro logo artwork; invented UI; glow or particles added by the edit; three cards in a row; a title over a dimmed screenshot; a logo docked in a corner; text that moves while it is being read.

## Sound
- **Timing and bed:** the voice sets the timing. `chapel.mp3` sits at about 0.14 under the voice.
- **App cues:** rebuilt at the logged response times, as in "App sound" above, with silence through the apparition. In the control run, the hinge plays and then nothing.
- **ElevenLabs effects**, only where the app has none:
  - two whoosh takes, rotated at scene changes;
  - soft key ticks under CLI lines;
  - one low bell under the end-card mark.

  Each hit sits 3–6 dB over the bed and peaks one frame after its picture.
- **Loudness:** about −14 LUFS integrated, with a true peak at or below −1 dBTP. The agent measures it but cannot hear it, so the owner listens to the preview.

## Pipeline
```mermaid
flowchart LR
  REF[REFERENCES.md: 2025 winners] --> SCRIPT[script.json and SCRIPT.md]
  SCRIPT --> EL[ElevenLabs voice and effects]
  AB[agent-browser takes and click logs] --> HF[HyperFrames compositions]
  CLI[AWS CLI reads, masked] --> DATA[assets/run-data.js]
  EXP[export-evidence.mjs] --> DATA
  IAM[Temporary IAM Deny, case B] --> AB
  DATA --> HF
  EL --> HF
  APP[App sounds, fonts, icon] --> HF
  HF --> QA[check, snapshot review, custom-agent check]
  QA --> PREV[Preview: owner approves]
  PREV --> OUT[MP4, captions.en.srt, YOUTUBE.md]
  OUT --> YT[Owner uploads to YouTube]
```

## Files
- **`video/`**, the HyperFrames project:
  - Documents: `SPEC.md`, `SCRIPT.md`, `STORYLINES.md`, `REFERENCES.md`, `CAPTURE.md`, `REVIEW.md`, `YOUTUBE.md`.
  - Content: `script.json` (beats, on-screen text, narration, sources), `index.html` and `compositions/*.html`, `captions.en.srt`.
  - Data and logs: `assets/run-data.js` (generated, committed), `capture/*.json` (click and response logs, no case IDs), `capture/backend-tests.txt`, `audits/` (custom-agent output, verbatim).
  - Code: `scripts/*.mjs` and `scripts/test/*.test.mjs`. No `.ts` files.
- **Excluded from git by `video/.gitignore`:** `assets/footage/`, `assets/stills/`, `assets/voice/`, `assets/sfx/`, `assets/audio/` (app sounds copied by `scripts/sync-assets.mjs`), `assets/fonts/`, `renders/`, the HyperFrames cache and any `.media/` folder.
- **Evidence:** `backend/docs/evidence/case-<hash>.json` and `case-<hash>-aws-reads.json`, for case A and case B.
- **Frontend files are read only.** Copy what the video needs (fonts, sounds, icon, license texts) into ignored folders under `video/assets/`.

## Tests
Run `node --test "video/scripts/test/*.test.mjs"` from the repository root.

| Test file | Task | What it checks |
|---|---|---|
| `project.test.mjs` | 1 | The gitignore coverage; fonts and licenses present after sync; no `.ts` files under `video/` |
| `script.test.mjs` | 3 | Word budget and fit per beat; line lengths; contiguous beats with a total of at most 172 s; banned terms; every claim has a source; no verbatim repeats between screen and narration; placeholders resolve |
| `capture.test.mjs` | 4 | The click-log schema; no ID-shaped strings; increasing times; click boxes inside the frame; a response time for every command |
| `evidence.test.mjs` | 5, 6 | Case A facts; record-tag equality; `restoredFrom`; case B shows no return; leak patterns |
| `claims.test.mjs` | 7, 9, 10 | `run-data.js` rebuilds from its sources; Kiro excerpts are substrings of their files; every on-screen value in the compositions exists in `run-data.js` |
| `audio.test.mjs` | 8 | A file for every line; durations fit their beats; increasing word timings; a manifest entry for every file |
| `timeline.test.mjs` | 9, 10 | Scene windows from `timeline --json` match `script.json`; total length |
| `srt.test.mjs` | 10 | Cue order; no overlap; text equals the script; line limits |
| `render.test.mjs` | 12 | Duration under 175 s; 1920×1080; 30 fps; audio present; loudness in range |
| `youtube.test.mjs` | 12 | Required links and credits; valid chapters; banned terms absent |

The banned-term list lives only in the test files under `video/`. Follow memory `afterimage-no-vercel-mentions`. If that memory forbids writing the earlier host's name even in a test, check for it without writing it in plain text, and call it "the earlier frontend host" in comments.

## Approval gates (VIDEO-8)
| Step | Task | What the owner approves |
|---|---|---|
| Installing any tool (for example ffmpeg) | 1 | The exact install command |
| AWS identity check | 1 | `aws sts get-caller-identity` |
| Script text | 3 | The script, before any ElevenLabs credits are spent |
| Rehearsal cases on the live site | 4 | At most 2 cases |
| Main run | 5 | 1 case plus 1 spare, and the read-only AWS calls listed in "AWS" |
| IAM Deny add and remove | 6 | The exact commands and the policy JSON; 1 case plus 1 post-check case |
| ElevenLabs batches | 8 | Voice candidates, the full narration, the effects |
| Voice | 8 | The owner picks and approves by ear |
| Preview | 11 | The cut, before the render |
| Upload | 12 | The owner uploads to YouTube |
| Commit | 13 | The file list; pushing is a separate approval |

## Time limits and deadline guard
- The task time limits add up to about 15.5 hours, plus the owner's reviews.
- Upload at least 4 hours before 22:00 UTC on Dec 4, 2026.
- If task 2 runs past 45 minutes, drop the frame sampling.
- If task 10 is not done 10 hours before the deadline, cut the replica moment in beat 6 and cut the Kiro scene to three file cards.
- Never cut the evidence tests or the claims tests.

## Outside this spec, but blocking the submission
- Judges read the repository's default branch, and the backend and most of `.kiro/` are uncommitted on `afterimage-backend`. Commit, push, merge and make the repository public, following the owner's PR routine.
- The Kiro write-up (the Devpost field, plus `backend/docs/KIRO-USAGE.md` for `audit-submission.mjs`) and the Devpost text description are not written yet.
- Optional bonuses: a blog post that mentions Kiroween 2026, and a social post that starts with #KiroweenHackathon26.
