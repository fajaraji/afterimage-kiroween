# Review of the full cut (spec 10 task 11)
Date: 2026-12-04. Cut: 9 scenes, 168 s, 1920×1080, 30 fps. Nothing is rendered yet (task 12 renders).

## Owner approval of the preview
**Status: APPROVED by the owner on 2026-12-04** (answer "Approve the preview" to the Kiro question after watching http://127.0.0.1:3002/#project/video). Task 12 may render. The muted viewing by someone who has not seen the app was not done.

## Creative calls
- Storyline "Case ER-017" (picked in `STORYLINES.md`). The other two storylines were not built.
- Real footage of the live app in every product beat. Edit-drawn items are limited to the cursor, short title lines, the masked CLI panels, the tag card and the Kiro file cards.
- The Kiro scene opens from a headstone's "Verified clear" and shows one file card at a time, now with the real test name under VERIFY-1 so "tests listed first" has a source on screen.
- The voice is held back in beats 6 to 9 until the picture reaches what the words name (`placement.mjs`).
- The hook now shows the wordmark line "Afterimage" above "Fictional customer · Real AWS reads".

## Problems found and fixed
| Rank | Where | Problem | Fix |
|---|---|---|---|
| P0 | aws-reads, control, end, hook, kiro | Missing-glyph box in place of "·" and "…" (`build-scenes.mjs` had been saved with U+FFFD) | Replaced with the real characters, rebuilt all scenes |
| P0 | kiro 1:56–2:00, 2:00–2:04 | Two file cards crossfaded at once, so their text overlapped (layout check `content_overlap` at 124.1 s) | Cards now start when the previous card has finished fading; `content_overlap` is gone |
| P0 | captions.en.srt | Cues for beats 6 to 9 were 1.7 to 4.7 s early against the voice (stale file; the test only checks beat windows) | Regenerated with `make-srt.mjs`; ends at 165.6 s |
| P1 | hook | "Can you prove every copy is gone?" held 1.9 s (floor 2.6 s); the second line faded out after 1.2 s | Held 2.7 s and 3.5 s; both lines of a group now fade together |
| P1 | hook | Product name not in an on-screen line in the first 12 s | "Afterimage" added as the first line of the second group |
| P1 | certificate | Tag card reached x = 1824, outside the 80% title-safe box (x ≤ 1728) | Moved left to end at x = 1728 |
| P1 | kiro | Narration says "tests listed first" with no test on screen; cards small | Test name added under VERIFY-1; cards wider (1400 px) with 40 to 50 px text |

Default looks added to BANNED in `SPEC.md`: missing-glyph box; overlapping crossfading cards; partial fade of a line group; edit-drawn card past the title-safe edge; a line held under its read time; a lone file card in an empty dark frame for over 10 s.

## Measured
- `check --json`: 0 errors. Layout warnings: `container_overflow` and `escaped_container` at 46.7 s and 121.3 s. Craft warnings: four `dead_stretch` (106.9, 116.1, 120.6, 124.8 s). 13 lint warnings (nested media start basis, dense sub-compositions).
- `node --test "video/scripts/test/*.test.mjs"`: 66 pass, 0 fail.
- `snapshot --review`: beat sheets, 8 seam strips and the 360 px phone sheets.
- Timings: the owner-facing numbers come from the click logs and evidence (`run-data.js`).

## Only looked at
- The review sheets and individual snapshots at 4.5, 90.5, 118, 123 and 124.1 s.
- Sound-off read: the three facts and the control result are on screen as text: "Primary read: absent / Primary 17:29:42 UTC", "Backup read: present / Backup 17:29:42 UTC", "Return confirmed 17:30:52 UTC" with "New read found Evelyn again", and "Control run · separate case", "Verifier read blocked on purpose", "Import succeeded. Verification failed.", "No confirmed return". Checked from compositions and snapshots, not by a person watching muted.
- The sound was not heard by me. Loudness is measured in task 12. The owner listens in the preview.

## Not checked
- The 360 px phone sheet: app footage text (ledger rows, certificate rows) is too small to read at 360 px. The overlay lines and card text are readable. Kept: the footage is the real app, and the facts are repeated in the overlays.
- Whether the overlay at the top of the frame covers the app's own return stamp at 68 to 72 s (`demo-reviewer` #20). Look at it in the preview.
- A viewer who has not seen the app has not watched the muted cut yet.

## Weakest shot
Scene 7, the Kiro scene (1:44–2:14). Four cards on a dark frame over 30 s, with the longest still stretches in the film. With more time: a screen recording of Kiro's task list (spec 06) and one test file, and the task-run counts that `run-data.js` already holds.

## Warnings kept, and why
- `dead_stretch` at 106.9 to 133.8 s: the Kiro cards are held while the narration names each file. Each card is the thing being spoken about. Cards change every 4 to 5 s.
- `container_overflow` and `escaped_container` at 46.7 s and 121.3 s: the zoom into the footage from the vault ghost (aws-reads) and the headstone label (kiro) scales the footage on purpose.
- Lint: `nested_media_start_basis_ambiguous` and `timeline_track_too_dense`: the start times are scene-local on purpose, and scenes are generated by `build-scenes.mjs`.
- The CLI panels (aws-reads, control) are hand-set text from the masked read files, not raw terminal output. They show the values of `*-aws-reads.json` and the label says "IDs masked". `demo-reviewer` ranked this P1 (#13, #34). Not changed because the script lines and the claims tests name this label. Decision for the owner: accept, or change the label to "excerpt".
- Control panel holds "Import succeeded. Verification failed." for about 1.6 s with a hard cut (`demo-reviewer` #35, P1). Not changed this round; it follows the voice timing, and the text "No confirmed return" stays up until the end of the scene.
- Certificate zoom uses the 1× footage, not a 2× still (`demo-reviewer` #22, P1). The certificate before/after reads are also named in narration and shown as overlay in beat 5.

## Audits
- `video/audits/demo-reviewer-task-11.md` (output unchanged). Three P0 items were fixed or checked (captions, product name, Connected label visible in the 4.5 s snapshot). P1 items 4, 5 and 7 are kept as listed above.
