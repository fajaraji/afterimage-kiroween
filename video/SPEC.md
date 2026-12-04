# Afterimage demo video: HyperFrames spec

Source of truth for words: `script.json`. Numbers come from `.kiro/specs/10-demo-video/design.md` ("Look", "Sound"). Footage, voice and effects are not in git.

## GOAL
Show, in under three minutes and with the sound off or on, that an erased fictional customer (Evelyn Marlow, case ER-017) came back from a retained backup, and that only a fresh read proved it. Three facts from one live Connected run, each with a UTC read time: the primary read empty, a backup version holding the record, and a new primary read finding the restored record. Then a separate control case where the verifier's read fails and no return is confirmed, and Kiro shown from real repository files. Audience: a privacy officer and a hackathon judge. Presentation criterion: end-to-end, clear pitch, easy to follow, memorable.

## OUTPUT
- 1920×1080, 30 fps, H.264 with audio, English.
- Target 2:48 (168 s), never above 2:55; the script test caps beats at 172 s.
- `captions.en.srt` from the script (not burned in). Loudness about -14 LUFS integrated, true peak at or below -1 dBTP.
- Uploaded by the owner to YouTube, public.

## TIME
| Beat | Window | Scene id |
|---|---|---|
| 1 | 0:00-0:12 | hook |
| 2 | 0:12-0:25 | erase |
| 3 | 0:25-0:42 | scan |
| 4 | 0:42-0:57 | aws-reads |
| 5 | 0:57-1:20 | restore |
| 6 | 1:20-1:44 | certificate |
| 7 | 1:44-2:14 | kiro |
| 8 | 2:14-2:34 | control |
| 9 | 2:34-2:48 | end |

The voice sets the timing. Narration fits each window at 2.2 words per second. The product is named on screen by 0:12 and the audience is stated in the first sentence.

## LOOK
- Real footage covers at least 80% of the frame in product beats. Background and any remaining space: #120e15.
- Accent #f7a466 only on the return stamp, the end card and at most one highlighted word per shot.
- Certificate: parchment #f1e6d4, ink #33292d.
- AWS CLI panel: #160f19, text #f5e9df, at least 28 px, bundled monospace if HyperFrames ships one, otherwise DM Sans with tabular numbers.
- Kiro file cards: panel #1e1721, line #483541, file paths in DM Sans 600.
- Type: Germania One for titles at 72-96 px with tracking -0.8 px; DM Sans for body at 28 px or more. All text inside the 80% title-safe box.
- On-screen lines: at most 6 words, except verbatim lines (at most 12 words over at most 2 lines).

## OBJECTS
- The live app recording (no visible cursor, no app sound), converted to constant 30 fps all-intra MP4.
- A drawn cursor, 4-7% of the frame height, placed from the click log.
- 2x stills of the ledger and the certificate for zooms.
- A masked AWS CLI panel built from the evidence files (values verbatim, IDs cut to 8 characters).
- Kiro file cards built from `run-data.js` excerpts.
- The app icon and the end-card wordmark.
- Audio: ElevenLabs narration, the app's own sound files rebuilt at the logged times, at most 6 ElevenLabs effects (two whoosh takes, soft key ticks, one low bell).

## MOTION
- One main camera move per shot: 0.5 s, power2.inOut, to the control the cursor needs, then hold while the UI acts.
- Zooms 1.6-2x on stills captured at 2x.
- Each click lands on the frame where the next change starts; the cursor enters from off-screen.
- Enter each scene through an object already on screen: vault ghost to AWS panel; View certificate to parchment; headstone to Kiro file; Reset case dialog to control case.
- Titles land and hold. Nothing floats, breathes or drifts.
- Sound: chapel bed about 0.14 under the voice; the restore beat keeps the app's silence through the apparition (hinge, duck, roar at +1.78 s, as in design.md "App sound"). In the control run the hinge plays, then nothing. Effects sit 3-6 dB over the bed and peak one frame after the picture.

## SHOTS
1. hook: live map after the scan; app line and wordmark.
2. erase: zoom to the Connected workspace label; click Erase primary record; Recheck needed.
3. scan: Scan all locations; four reads 0.25 s apart; ledger with UTC times; dashed path vault to primary.
4. aws-reads: through the vault ghost into the masked CLI panel (no Item; snapshot body with CUS-0713).
5. restore: one take; hinge, silence, apparition, return route, UTC stamp.
6. certificate: parchment with both primary reads; S3 tag beside the DynamoDB tag; analytics recheck shows Copy found.
7. kiro: headstone to guardrails rule 2; VERIFY-1; hook; one approval line; file paths as labels.
8. control: Reset case dialog; blocked read; hinge, no apparition; Out of scope; certificate gap; CLI shows the record back.
9. end: case A certificate; icon carried in; wordmark; site URL; repository URL; one low bell.

## BANNED
- Browser chrome; AWS or Kiro logo artwork; invented UI.
- Glow or particles added by the edit; three cards in a row; a title over a dimmed screenshot; a logo docked in a corner; text that moves while it is being read.
- Small elements floating in an empty dark frame.
- Any case ID, account ID, ARN, physical resource name, email address, credential or key; version and command IDs longer than 8 characters.
- Any legal, regulatory or approval-stamp claim, or any claim of universal erasure.
- Found in the task 11 review (default looks): a missing-glyph box where a middle dot or ellipsis should be (source files saved in the wrong encoding); two cards crossfading so their text overlaps; a multi-line caption group where only the first line is faded out; an edit-drawn card past the 80% title-safe edge; a line held shorter than 0.5 s + 0.3 s a word; a lone file card centred in an empty dark frame for more than 10 s without a change.
- Naming the earlier frontend host or the removed earlier category plan.
- Unsourced on-screen values; a spoken-only Kiro mention without files on screen.

## QA
- `node --test "video/scripts/test/*.test.mjs"` passes from the repository root.
- HyperFrames `check --json` reports 0 errors after every edit; `snapshot --review` including the 360 px sheet before preview.
- Every on-screen time, ID and count exists in `assets/run-data.js`.
- Sound-off check: the three facts and the control result read without audio.
- Loudness measured with `audio <file> --json`; the owner listens to the preview.
- The owner approves the script (SCRIPT.md), the voice and the preview before the final render.
