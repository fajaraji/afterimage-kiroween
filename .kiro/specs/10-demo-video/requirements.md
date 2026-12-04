# 10 — Demo video (Kiroween 2026, Costume Contest)
**Priority:** P0 · **Status:** not implemented · **Method:** requirements-first (EARS).
Paths in this spec are written from the repository root (for example `backend/docs/BUILD_LOG.md`, `video/SPEC.md`), because the work spans the root and `backend/`.

The demo video is scored directly by the Kiroween 2026 Presentation criterion (20% of the score) and is the only route to the Best Demo bonus. It shows one real Connected run of the live AWS app, a separate failed-read control case, and how Kiro was used. Facts, commands and approval gates: `design.md`. Work: `tasks.md`.

## Requirements
**VIDEO-1:** THE VIDEO SHALL run less than 2:55 (target 2:48) at 1920×1080 and 30 fps, in English, and SHALL be published publicly on YouTube.

**VIDEO-2:** WHEN the video shows the main story, THE VIDEO SHALL use footage of one Connected case on `https://d3gqz5mr2cdh01.cloudfront.net` with the "Connected workspace" label visible, and SHALL show three facts of that case, each with its UTC read time: the primary read empty, a backup version holding the record, and a new primary read finding the restored record.

**VIDEO-3:** THE VIDEO SHALL state within its first 12 seconds the problem, who it is for and why it matters, and SHALL show the app working end to end: erase, scan, restore and certificate.

**VIDEO-4:** WHEN a time, ID, count, record tag or app label appears on screen, THE VALUE SHALL come from the saved evidence files, the click logs or a repository file through one generated data module (`video/assets/run-data.js`). IF an on-screen value has no source, THEN the claims test SHALL fail.

**VIDEO-5:** WHEN the video shows AWS CLI output, THE PROJECT SHALL have run those read-only calls on the same case, SHALL show the values verbatim after masking, and SHALL label the panel as masked output of that case.

**VIDEO-6:** WHEN the video shows the control run, THE VIDEO SHALL label it as a separate case in which the verifier's read was blocked on purpose, and SHALL show that no return was confirmed. THE PROJECT SHALL remove the temporary IAM Deny in the same session and SHALL confirm a normal verified restore on the live site afterwards.

**VIDEO-7:** THE VIDEO, its captions, its YouTube text and every committed file SHALL contain no case ID, account ID, ARN, physical resource name, email address, credential or API key. Snapshot version IDs and command IDs SHALL be cut to their first 8 characters.

**VIDEO-8:** IF a step opens cases on the live site, calls AWS, changes IAM, installs software or spends ElevenLabs credits, THEN the agent SHALL get the owner's explicit approval for that step before it runs.

**VIDEO-9:** WHEN the video shows Kiro usage, THE VIDEO SHALL quote real repository files verbatim (steering, specs, tests, the hook, `backend/docs/BUILD_LOG.md`, custom-agent output) and SHALL name only Kiro features whose use is recorded.

**VIDEO-10:** THE VIDEO SHALL use ElevenLabs narration that the owner approved by ear, the app's own sound files at the logged action times, and ElevenLabs effects only where the app has none. THE FINAL MIX SHALL measure about −14 LUFS integrated with a true peak at or below −1 dBTP.

**VIDEO-11:** THE VIDEO SHALL be understandable with the sound off through on-screen text, and THE PROJECT SHALL upload the narration as an English SRT caption file whose text matches the script.

**VIDEO-12:** THE VIDEO and its YouTube text SHALL NOT make GDPR, compliance or certification claims, SHALL NOT name the earlier frontend host or the removed earlier category plan, and SHALL NOT show browser chrome, AWS or Kiro logo artwork or invented UI. THE YOUTUBE DESCRIPTION SHALL credit ElevenLabs, the Freedoom project (BSD-3 notice), laleksic (CC0) and the fonts (SIL OFL). WHERE the ElevenLabs plan is free, THE TITLE SHALL include "elevenlabs.io".

**VIDEO-13:** THE VIDEO PROJECT SHALL live in `video/` at the repository root, SHALL keep footage, audio, stills, renders and copied app assets out of git, and SHALL NOT change frontend files. The root `npm run typecheck` and `npm test` SHALL still pass.

**VIDEO-14:** WHEN the script is written, THE PROJECT SHALL base it on `video/REFERENCES.md`, which records what the 2025 winning demo videos did, and SHALL NOT copy their frames, audio or text into the repository beyond short quotes with links.

**VIDEO-15:** WHEN the video is published, THE PROJECT SHALL update `backend/docs/DEMO.md`, `backend/docs/HACKATHON.md` and `backend/docs/BUILD_LOG.md` with the evidence paths, approvals, AWS calls and the IAM Deny window, and SHALL make one commit of the video work following the owner's PR routine.

## Acceptance
- `node --test "video/scripts/test/*.test.mjs"` passes from the repository root, and HyperFrames `check --json` reports 0 errors.
- Both evidence files of each case in `backend/docs/evidence/` pass the leak patterns of `backend/scripts/export-evidence.mjs`.
- The owner approved the script, the voice and the preview before the final render.
- The rendered file is shorter than 2:55, and the public YouTube link is in `backend/docs/HACKATHON.md`.
