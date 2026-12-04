# Spec 10 — Tasks (unchecked means not done; check a task only after its tests pass; APPROVAL marks a stop for the owner)
Paths are written from the repository root. Facts, commands and numbers are in `design.md`. Before starting, read "Before you start a task" in `design.md`. To run a task, click "Start task" above it in Kiro.

- [x] 1. Check tools and access, sign in to HyperFrames, and create an empty `video/` project that renders a title card in the app's fonts. (VIDEO-8, VIDEO-13)
  - Time limit: 45 min. APPROVAL before any install, and before `aws sts get-caller-identity`.
  - HyperFrames, in this order:
    - Run the usage note once (`events --skill=hyperframes`), then `memory --json`, `usage --json` and `auth status`.
    - If not signed in: ask the owner to open Terminal → New Terminal in Kiro, run `node "C:\Users\User\.kiro\skills\hyperframes\scripts\plugin-cli.mjs" auth login` from the repository root, and say when it is done.
  - Checks:
    - `ffmpeg -version` and `ffprobe -version`.
    - `agent-browser doctor --offline --quick`.
    - The ElevenLabs key: present, never printed. Read the plan tier.
    - The AWS identity: an IAM user, not root. The owner may need to run `aws login --region ap-southeast-1` first.
  - Setup:
    - Run `init video --skip-skills --skill=hyperframes` from the repository root.
    - Add `video/.gitignore`.
    - Add `video/scripts/sync-assets.mjs`. It copies into `video/assets/` (all gitignored): the Latin fonts (`node_modules/@fontsource/dm-sans/files/` weights 400/500/600/700, `node_modules/@fontsource/germania-one/files/` weight 400), the license texts from `public/licenses/`, the sounds from `public/audio/`, and `app/icon.svg`.
  - Tests first: `video/scripts/test/project.test.mjs` checks that:
    - the gitignore covers footage, stills, voice, effects, copied assets and renders;
    - the fonts and licenses exist after sync;
    - there is no `.ts` file under `video/`.
  - Done when:
    - the tests pass and `check --json` reports 0 errors;
    - the root `npm.cmd run typecheck` and `npm.cmd test` still pass;
    - a snapshot shows "Afterimage" in Germania One on #120e15;
    - `video/CAPTURE.md` holds a table of tool versions and access results.

- [x] 2. Study the 2025 winning demo videos and write `video/REFERENCES.md`. (VIDEO-3, VIDEO-14)
  - Time limit: 45 min. No sign-in anywhere.
  - Use a separate agent-browser session limited to Devpost and YouTube domains. Start from "2025 references" in `design.md`.
  - Open `https://kiroween-2025.devpost.com/project-gallery`. Read the prize labels for 1st, 2nd and 3rd place and Best Costume Contest, and collect their YouTube links.
  - For up to 4 videos, collect the title, length and transcript ("Show transcript" on YouTube), and take one frame every 10 s. Keep the frames in `%TEMP%` only.
  - For each video, write:
    - a beat table (time, picture, words, whether Kiro is shown);
    - what happens in the first 10 s;
    - how Kiro is shown;
    - the end card.
  - Then write "adopt" and "avoid" lists, mapped to the four Presentation questions in `design.md`.
  - Stop at any CAPTCHA, bot check or sign-in wall, and ask the owner to paste the winner names and YouTube links.
  - Done when: `REFERENCES.md` covers at least 2 winning videos, or records exactly what blocked the study. No frames or audio are in the repository.

- [x] 3. Write the script, `SPEC.md` and the claims list, with tests, and get the owner's approval of the script. (VIDEO-1, VIDEO-3, VIDEO-4, VIDEO-9, VIDEO-11, VIDEO-12)
  - Time limit: 1 h, plus the owner's review. APPROVAL of the script before any ElevenLabs credits are spent (task 8).
  - Start from "The film" in `design.md`, and adjust it using `REFERENCES.md`.
  - Write:
    - `video/script.json`: for each beat, the id, start, end, picture, on-screen lines (marked `verbatim` where they are), narration, pronunciation hints, sources, and placeholders such as `{{primaryClearAt}}`;
    - `video/SCRIPT.md`: the readable table;
    - `video/SPEC.md`: the HyperFrames spec (GOAL, OUTPUT, TIME, LOOK, OBJECTS, MOTION, SHOTS, BANNED, QA), with numbers taken from "Look" and "Sound";
    - `video/STORYLINES.md`: the three storylines from planning, with "Case ER-017" marked as the pick.
  - Tests first: `video/scripts/test/script.test.mjs` checks that:
    - narration totals at most 260 words, and each beat's narration fits its window at 2.2 words per second;
    - on-screen lines are at most 6 words, except `verbatim` lines (at most 12 words over at most 2 lines);
    - beats are contiguous, with a total of at most 172 s;
    - banned terms are absent;
    - every claim has at least one source;
    - no on-screen line repeats a narration sentence word for word;
    - every placeholder has a known name.
  - Done when: the tests pass, and the owner's approval is recorded in `SCRIPT.md`.

- [x] 4. Rehearse on the live site and choose the capture settings. (VIDEO-2, VIDEO-7, VIDEO-8)
  - Time limit: 45 min. APPROVAL: at most 2 throwaway cases.
  - Use agent-browser with `--allowed-domains d3gqz5mr2cdh01.cloudfront.net` and a 1920×1080 viewport.
  - Compare agent-browser's video recording at device scale 2 and 1. If frames drop during the 5.65 s apparition, try headed Chrome recorded with ffmpeg `gdigrab`.
  - Inject an observation-only logger that changes nothing in the app. It records a time origin, every click (time, x, y, element box, button label) and each `/commands` response end (through PerformanceObserver).
  - Run erase, scan and restore.
  - Measure effective fps and duplicated frames across the apparition with `ffprobe` and `mpdecimate`.
  - Convert to constant 30 fps all-intra MP4, and save stills of the ledger and the certificate at 2×.
  - Case ID: handle it as described in `design.md`.
  - Tests first: `video/scripts/test/capture.test.mjs` checks:
    - the click-log schema;
    - no 22-character ID-shaped string;
    - times always increase;
    - every click box lies inside 1920×1080;
    - every command has a response time.
  - Done when: `video/CAPTURE.md` records the chosen method and the measurements, and a 20 s rehearsal clip plays in the HyperFrames preview with the cursor drawn at the logged clicks.

- [x] 5. Record the main run (case A) with the AWS reads, and export its evidence. (VIDEO-2, VIDEO-4, VIDEO-5, VIDEO-7, VIDEO-8)
  - Time limit: 1 h 15 min. APPROVAL: 1 case plus 1 spare, and the read-only calls listed under "AWS" in `design.md`.
  - Do not reload the page during case A. Run these steps in order:
    1. Open the site, erase, then scan.
    2. AWS read 1: the primary has no item, and the snapshot version body holds the record.
    3. Restore, in one take.
    4. AWS read 2: the restored item, with `restoredFrom` and the tag.
    5. "View certificate": hold on it and take stills.
    6. Back on the map, run "Recheck this location" on analytics.
    7. Export the evidence within the hour.
  - Write `backend/docs/evidence/case-<hash>-aws-reads.json`, masked as described under "Evidence export" in `design.md`. Delete the `%TEMP%` state file at the end.
  - Tests first: `video/scripts/test/evidence.test.mjs` (case A) checks that:
    - the three facts are `verified` and have UTC times;
    - the `restore` seq is lower than the `return` seq;
    - read 1 succeeded and found no `Item`;
    - the snapshot body has `CUS-0713`;
    - the snapshot's tag equals the restored item's tag;
    - `restoredFrom` is `SNP-0042`, with a matching version prefix;
    - both files pass `findLeaks`, imported from `backend/scripts/export-evidence.mjs`;
    - neither file contains a 22-character ID-shaped string.
  - Done when: the tests pass, and every take is listed in `CAPTURE.md` with its start time and click log.

- [x] 6. Record the control run (case B) with the temporary IAM Deny, then restore IAM and check the live site. (VIDEO-6, VIDEO-7, VIDEO-8)
  - Time limit: 1 h. APPROVAL: show the owner the exact commands and the policy JSON first. Allowed: 1 case plus 1 post-check case.
  - Follow "Failed-read method" in `design.md` exactly.
    - Open case B with "Reset case", and record the dialog.
    - Remove the Deny even if a step fails.
  - Record the hinge, the missing apparition, "Out of scope", the guide text and the certificate gap.
  - Run the owner-credential `get-item` to show the record is back, then export case B's evidence.
  - Tests first: extend `evidence.test.mjs` for case B to check that:
    - the restore is recorded, there is no `return` event, and `primaryReturnedAfterRestore` is unverified;
    - the AWS read shows the item with `restoredFrom` `SNP-0042`;
    - the leak checks pass;
    - the post-check case shows "Resurrected".
  - Done when: the tests pass, `VerifierRole` has only the stack policy, and the add and remove times are in `CAPTURE.md`.

- [x] 7. Build the data module and the Kiro material, and run the custom-agent check. (VIDEO-4, VIDEO-9)
  - Time limit: 45 min.
  - `video/scripts/build-run-data.mjs` writes `video/assets/run-data.js` (`window.RUN = {…}`) from:
    - both evidence files, both AWS read files and the click logs;
    - rules 2 and 3 of `.kiro/steering/01-guardrails.md`, verbatim;
    - VERIFY-1 (`.kiro/specs/03-verification/requirements.md`) and CMD-9 (`.kiro/specs/02-deletion-replay/requirements.md`), verbatim;
    - the test name "does not report a return when the verifying primary read fails" from `backend/apps/api/src/handler.test.ts`;
    - the trigger and command from `.kiro/hooks/workspace-check.json`;
    - one "Owner approval" line from `backend/docs/BUILD_LOG.md`;
    - task-run counts and the date range from the `tasks.meta.json` files;
    - the summary of today's backend `npm.cmd test` run, saved to `video/capture/backend-tests.txt`.
  - Run the `demo-reviewer` and `privacy-reviewer` custom agents on `video/SCRIPT.md` and both evidence files. Save their output verbatim in `video/audits/`, and fix every MISSING or BLOCKED item.
  - Optional for the owner: two Kiro screenshots, the spec 06 task list and the Agent Hooks panel. Give click-by-click instructions, and mask anything personal.
  - Tests first: `video/scripts/test/claims.test.mjs` checks that:
    - every value in `run-data.js` can be rebuilt from its source;
    - every Kiro excerpt is a substring of its file;
    - every script placeholder resolves;
    - no banned term or leak pattern appears.
  - Done when: the tests pass, and both audit files exist.

- [x] 8. Make the narration and sound with ElevenLabs. (VIDEO-8, VIDEO-10)
  - Time limit: 1 h 15 min, plus the owner's listening. APPROVAL before each generation batch.
  - Write `video/scripts/elevenlabs.mjs` as described under "ElevenLabs" in `design.md`.
  - Step 1: generate the hook line in 3 voices that fit "low, dry, measured narrator". The owner picks by ear, because the agent cannot hear audio.
  - Step 2: generate every line with word timings. The owner listens. Redo any mispronounced "Kiro", "Evelyn Marlow" or "DynamoDB", respelling only in the text sent to the voice.
  - Step 3: generate at most 6 effects: two whoosh takes, soft key ticks and one low bell, plus parchment only if it is needed.
  - Convert to WAV, normalize the voice, and write `video/assets/audio-manifest.json` (file, duration, source, model, voice name, word timings).
  - Tests first: `video/scripts/test/audio.test.mjs` checks that:
    - every narration line has a file;
    - each clip is at least 0.5 s shorter than its beat;
    - word timings always increase;
    - every audio file has a manifest entry.
  - Done when: the tests pass, and the owner approved the voice and the effects.

- [x] 9. Build beats 1 to 5 (the hook to the return) with sound, and share a rough-cut preview. (VIDEO-2, VIDEO-3, VIDEO-4, VIDEO-5, VIDEO-10)
  - Time limit: 2 h 30 min.
  - Build the scenes `hook`, `erase`, `scan`, `aws-reads` and `restore` as `video/SPEC.md` describes:
    - the narration sets the timing;
    - rebuild the app's sound mix at the logged response times ("App sound" in `design.md`), with the bed at about 0.14 under the voice;
    - draw the cursor at 4–7% of the frame height, with each click on the frame where the next change starts;
    - zoom 1.6–2× on stills for text;
    - enter the AWS panel through the vault ghost.
  - Tests first:
    - `video/scripts/test/timeline.test.mjs`: scene starts and durations from `timeline --json` match `script.json`.
    - Extend `claims.test.mjs` to scan the compositions: every time, ID and count string on screen exists in `run-data.js`.
  - Done when: the tests pass, `check --json` reports 0 errors, and the owner has a `preview --background` link to 0:00–1:20.

- [x] 10. Build beats 6 to 9 and the captions, for the full cut. (VIDEO-1, VIDEO-6, VIDEO-9, VIDEO-11, VIDEO-12)
  - Time limit: 2 h 30 min. The deadline guard in `design.md` applies here.
  - Build:
    - the certificate on parchment, with the S3 tag beside the DynamoDB tag, and the analytics recheck;
    - the Kiro scene, opening from a headstone's "Verified clear";
    - the control case, opening from the "Reset case" dialog and labelled "Control run · separate case" and "Verifier read blocked on purpose";
    - the end card: the app icon carried in, the wordmark, the closing line on two lines, the site URL, `github.com/fajaraji/afterimage-kiroween`, "Built with Kiro · fictional data only", and one low bell.
  - `video/scripts/make-srt.mjs` writes `video/captions.en.srt` from `script.json` and the placed word timings.
  - Tests first:
    - `video/scripts/test/srt.test.mjs`: cues in order with no overlap, text equal to the script narration, at most 2 lines of 42 characters, and the last cue ending before the video does.
    - `timeline.test.mjs` asserts a total of at most 172 s.
    - `claims.test.mjs` covers every scene.
  - Done when: the tests pass, `check --json` reports 0 errors, and the owner has a preview link to the full cut.

- [x] 11. Review the cut, fix it, and get the owner's approval of the preview. (VIDEO-1, VIDEO-3, VIDEO-11)
  - Time limit: 1 h 30 min, plus the owner's review. APPROVAL of the preview before rendering.
  - Run `snapshot --review`, including the 360 px phone sheet, and go through the review questions of the HyperFrames skill.
  - Fix every P0 and P1 problem. Add each default look you find to BANNED in `video/SPEC.md`.
  - Write `video/REVIEW.md`: the creative calls made, what was measured and what was only looked at, the weakest shot, and any warnings kept, with the reason.
  - Do a sound-off check: the three facts and the control result must read without audio.
  - Run `demo-reviewer` on the final cut list.
  - If time allows, the owner shows the muted cut to someone who has not seen the app.
  - Done when: all tests pass, `check --json` reports 0 errors, and the owner approved the preview.

- [x] 12. Render, measure, and prepare the YouTube upload. (VIDEO-1, VIDEO-10, VIDEO-11, VIDEO-12)
  - Time limit: 45 min.
  - Render 1920×1080 at 30 fps to `video/renders/` (gitignored).
  - Measure with `audio <file> --json`. The target is about −14 LUFS integrated, with a true peak at or below −1 dBTP. If it is off, fix it with `normalize-audio` and render again.
  - Make a thumbnail from frame 0 (1280×720 JPG). After the render, pass on the HyperFrames desktop app line from the CLI output.
  - Write `video/YOUTUBE.md`:
    - a title of at most 100 characters, with "elevenlabs.io" if the plan is free;
    - a description with what it is, who it is for, the site and repository links, "fictional data only", and a short Kiro summary;
    - chapters: the first at 0:00, at least 3, each at least 10 s long;
    - credits: ElevenLabs for narration and effects; "Copyright © 2001-2024 Contributors to the Freedoom project" under BSD-3; laleksic, CC0; DM Sans and Germania One, SIL OFL; made with HyperFrames.
  - Tests first:
    - `video/scripts/test/render.test.mjs`: duration under 175 s, 1920×1080, 30 fps, an audio stream, and loudness in range according to the measured JSON.
    - `video/scripts/test/youtube.test.mjs`: required links and credits present, valid chapters, no banned terms.
  - Done when: the tests pass, and the owner has the MP4, `captions.en.srt`, the thumbnail and the YouTube text. The owner uploads the video as public, adds the SRT as English captions, and sends the link.

- [-] 13. Record the work in the repository and make one commit. (VIDEO-15)
  - Time limit: 45 min. APPROVAL of the file list before committing. Pushing is a separate approval.
  - Update:
    - `backend/docs/DEMO.md`: the final shot list, and the capture gates with evidence paths;
    - `backend/docs/HACKATHON.md`: the checklist and the YouTube link;
    - `backend/docs/BUILD_LOG.md`: one entry for the video work (approvals, AWS calls, cases by hash, the IAM Deny add and remove times, ElevenLabs use without the key, files), and a corrected status table at the top (row 5 tested on 2026-12-03, evidence files present, the video link).
  - Run `npm.cmd run validate:starter` and `npm.cmd run audit:submission` from `backend/`.
  - Make one commit with the `video/` sources, the evidence files of both cases and the docs, following memory `afterimage-pr-delivery-workflow`. Ask before pushing.
  - Done when: the audit shows the evidence file and the video link, and the commit exists.
