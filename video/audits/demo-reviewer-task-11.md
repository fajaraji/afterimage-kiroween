# demo-reviewer audit (spec 10 task 11, final cut list)
Agent: `demo-reviewer` (Kiro custom agent). Run: 2026-12-04, on the cut after the first review fixes (encoding glyphs, kiro card crossfade, hook line hold) and before the fixes in `video/REVIEW.md`. The text below the line is the agent's output, unchanged.
---
**Scope and limits.** I changed no files. I read the inputs only as text. I did not view footage, renders, snapshots, `script.json` in full, `PROGRESS.md`, `audits/` or the test files. Every "reads without audio" and "visible label" judgement below comes from the composition source and the evidence JSON, not from frames. Line numbers are from grep or the file view. The `index.html` line numbers are approximate.

## Audit table

| # | Item | Status | Reason and file:line |
|---|---|---|---|
| **Scene 1, hook (0:00–0:12)** | | | |
| 1 | On-screen text: "Can you prove every copy is gone?" (0.3–3 s), then "Fictional customer · Real AWS reads" (3.1–6.6 s) | OK | `hook.html:15,18`. Both are 36 px, and the lines are not repeated in the narration. |
| 2 | Product name on screen by 0:12 (VIDEO-3, SPEC "TIME") | RISK | `script.json` lists "Afterimage" as hook on-screen text, but `hook.html:14-20` has only two lines and no wordmark. The narration first says the name at 12.3 s (`index.html` voice-2, `captions.en.srt` cue 3). It is on screen by 0:12 only if the app header in the footage shows it, which I could not check. |
| 3 | Problem, who, why in the first 12 s | OK | Narration cues 1–2 (0.3–8.0 s) name the privacy officer, the erase and the backup restore. 8–12 s has no narration and only the app footage. |
| 4 | Connected label visible | RISK | The hook does not zoom to the label. The zoom to the label is in `erase.html:32-34` (scale 1.6 around the top-right, held about 4 s). `CAPTURE.md` says the label was checked in the DOM, not in a frame. |
| **Scene 2, erase (0:12–0:25)** | | | |
| 5 | "Erased. Not yet proven." at 22.3 s abs | OK | `erase.html:22`. It lands about when the narration says "A delete proves nothing yet". |
| 6 | "Recheck needed" is listed as verbatim on screen in `script.json` and `SCRIPT.md` | RISK | No composition draws it. It exists only as small app text in the footage. |
| 7 | Cursor click time vs. log | OK | Click at 8.4 s in the scene; footage 3.766 + 8.4 = 12.166 s, which matches `run-data.js` clicks (Erase primary record, 12166.5 ms). |
| **Scene 3, scan (0:25–0:42)** | | | |
| 8 | Fact 1: "Primary read: absent / Primary 17:29:42 UTC" | OK | `scan.html:21-22`. `run-data.js` `facts.primaryClearBeforeRestore.atUtc` = 17:29:42 (verified). |
| 9 | Fact 2: "Backup read: present / Backup 17:29:42 UTC" | OK | `scan.html:25-26`. `run-data.js` `facts.backupHeldRecord.atUtc` = 17:29:42, from the live scan read (verified). |
| 10 | Facts 1 and 2 never on screen together | RISK | The primary pair is hidden at 5.8 s (`scan.html` timeline) and the backup pair appears at 6.2 s. A viewer reads them one after the other. This is acceptable, but fact 1 is gone before the ghost is explained. |
| 11 | Narration claim "replica followed the delete" | OK | `run-data.js` analytics `clear` at 17:29:42. |
| **Scene 4, aws-reads (0:42–0:57)** | | | |
| 12 | Values in the CLI panel exist in the evidence | OK | `aws-reads.html:30,35,38-40` against `case-b26a88a4153a-aws-reads.json`. Times 17:30:10 and 17:30:37, version `VGPZDjrl` (8 characters), tag `ixmSzFkgXZPK5yjp`, subject `CUS-0713`. |
| 13 | CLI panel shown as AWS CLI output (VIDEO-5, "values verbatim") | RISK | `aws-reads.html:29-31`. The panel is a hand-built HTML rebuild. The command is shortened (no table or key arguments). "No Item in the response" is not CLI text. The real result is `"item": null` with `ok: true`. The label says "AWS CLI · same case · IDs masked", which presents a paraphrase as output. It comes from real masked reads, not from a simulator, but "verbatim" is not met. |
| 14 | Simulator output presented as AWS evidence | OK | `case-b26a88a4153a.json` has `"source": "remote-api"` and `dirty: true`. No composition mounts `rehearsal.html`. |
| 15 | Time gap between the app read (17:29:42) and the CLI reads (17:30:10 / 17:30:37) | RISK | No on-screen text explains why there are two times. Narration says "reads the same items". Low severity. |
| 16 | Title "This backup still holds Evelyn's record" | OK | `aws-reads.html:42`, 72 px, Germania One, inside the title-safe box. |
| **Scene 5, restore (0:57–1:20)** | | | |
| 17 | Fact 3: "New read found Evelyn again / Return confirmed 17:30:52 UTC" | OK | `restore.html:24-25`. `run-data.js` `primaryReturnedAfterRestore.atUtc` = 17:30:52 (verified). It appears at 67.6 s abs, after the apparition. |
| 18 | "Snapshot imported" at 4.74 s | OK | `restore.html:21`. Response end is 95.334 s, so the scene time is 4.54 s. |
| 19 | Sound cues | OK | `index.html` hinge at 61.54 and roar at 63.32, which is +1.78 s. |
| 20 | The overlay at x 860–1500, y 112 may sit on the app's own return stamp | RISK | The app draws its own "Return confirmed … Backup vault → Primary" stamp. The overlay shortens it and may cover or duplicate it. Needs a snapshot at about 68–72 s. |
| 21 | Apparition frame rate | OK | `CAPTURE.md`: 88 distinct frames in 3.87 s, about 22.7 fps. |
| **Scene 6, certificate (1:20–1:44)** | | | |
| 22 | "Last read before import" and "Read after import", each with a UTC time, readable on screen | RISK | Only 1920×1080 footage with a 1.5× zoom for 3 s (`certificate.html` timeline). No 2× still is used, although the design says to zoom on stills. The certificate text is likely under 28 px, so the primary before and after times are weakly readable without audio. Fact 3 does have the 36 px overlay in scene 5. |
| 23 | Tag card "Same case. Same record tag." | RISK | `certificate.html:31-38`. The values equal the evidence (S3 and DynamoDB tag `ixmSzFkgXZPK5yjp`). Three problems: it is on screen for only 2.3 s with 7 text rows. Its right edge is 1440+384 = 1824 px, outside the 80% title-safe box (x ≤ 1728). It is an edit-drawn card, so it borders on the "invented UI" ban. |
| 24 | "The replica copied her back" | OK | `certificate.html:41`. `run-data.js` event seq 9, analytics Copy found at 17:32:01. Click times match the log (12.2, 13.08, 14.2 s). |
| 25 | Captions in sync with the audio | **BLOCKED** | See #38. |
| **Scene 7, Kiro (1:44–2:14)** | | | |
| 26 | Card text exists in `run-data.js` and the repo | OK | `kiro.html:25-42`. Rule 2 truncated with "…" (a substring). VERIFY-1 excerpt. Hook trigger string matches `.kiro/hooks/workspace-check.json:6`. The BUILD_LOG line is at `BUILD_LOG.md:213`. |
| 27 | Kiro claims match recorded use | OK | The narration says "a hook is set up to check", which matches `BUILD_LOG.md:25` ("makes no claim about how often it fired"). No agent, MCP or Powers claim is made. |
| 28 | The approval card quotes a step whose check did not run | RISK | `kiro.html:42` quotes the approval line at `BUILD_LOG.md:213`. The same entry says the identity check was "not run" (`BUILD_LOG.md:216`). Narration "AWS steps waited for our approval" is true. The card could be read as "the check ran". |
| 29 | Narration says "tests listed first" | RISK | No card shows a task list or a test. The card for CMD-9 and the test name were cut (`run-data.js` has `cmd9` and `testName`, unused). The claim is spoken only, against VIDEO-9 ("quote real repository files verbatim"). |
| 30 | Evidence of Kiro doing work (Kiroween: "insufficient use of Kiro") | RISK | The scene shows files only, no Kiro session or task run. `run-data.js` `taskRuns` (3 specs, 33 tasks, 70 runs) and `backendTests` (593 passed) are generated but not used on screen. |
| 31 | "Small cards floating in empty dark frame" | RISK | `kiro.html:24` draws an opaque `#120e15` background from 2.2 s. Each 1400 px wide card is about 360 px tall at y 260, which is roughly a quarter of the frame, on near-black for 27.8 s. Design "Look" bans this. Text sizes are 30–50 px, so legibility is fine. |
| **Scene 8, control (2:14–2:34)** | | | |
| 32 | Control result reads without audio | OK | "Control run · separate case" (0.4 s), "Verifier read blocked on purpose" (4.8 s), "Import succeeded. Verification failed." (12.0 s) and "No confirmed return" (15.2 s), at `control.html:44,47,37,50`. `run-data.js` `caseB.facts.primaryReturnedAfterRestore.status` = "unverified". |
| 33 | CLI panel values | OK | `control.html:31` has 17:51:26 UTC, which matches `case-59ecb1ac8fc3-aws-reads.json`. The tag is not shown, so it cannot be confused with case A's tag. |
| 34 | CLI panel is not verbatim | RISK | `control.html:33,35` shows `"Item": found` and `"restoredFrom": "SNP-0042"`. Both are paraphrases of the JSON. Same issue as #13. |
| 35 | Legibility of the key control message | RISK | The panel is on screen 3.0 s (10.6–13.6 s, `control.html:28`). "Import succeeded. Verification failed." appears at 12.0 s, so it is held about 1.6 s with a hard cut. |
| 36 | Narration ahead of the picture | RISK | Narration "the record is back in DynamoDB" is spoken at roughly 142–146 s abs. The panel shows 144.6–147.6 s. This is a lead of about 2 s, and it depends on the final voice timing. |
| **Scene 9, end (2:34–2:48)** | | | |
| 37 | End card text | OK | `end.html:29-33`. "Afterimage", "Proof is the last verified read", the site URL and repo URL at 34 px, and "Built with Kiro · fictional data only". The icon is the app's own. No AWS or Kiro logo. Last text bottom ≈ 934 px, inside the title-safe box. |
| **Cross-cutting** | | | |
| 38 | `captions.en.srt` timing against `index.html` voice clips | **BLOCKED** | Captions for the first four scenes and the restore sentences match. These are early, by `index.html` voice start vs. SRT cue: certificate 83 s vs 80.3 s (−2.7 s), Kiro 106 s vs 104.3 s (−1.7 s), control 136.9 s vs 134.3 s (−2.6 s), end 159 s vs 154.3 s (−4.7 s). The SRT ends at 2:40.9 but the last voice clip ends at 165.5 s. VIDEO-11 requires captions that match the script, and YouTube auto-sync risk applies. |
| 39 | Total length | OK | `index.html` root `data-duration="168"` = 2:48, under 2:55 and under 3:00. |
| 40 | Case ID, ARN, account ID, physical name in compositions, script, SRT | OK | A grep for case hashes, `arn:aws`, 12-digit numbers and the earlier host name found no match. Version IDs are 8 characters. The site URL is the permitted public address. |
| 41 | GDPR or compliance claims, logos, browser chrome | OK, partly unchecked | No such text in any composition. Footage was not viewed, so chrome and the app header are not confirmed. |
| 42 | Every on-screen value exists in `run-data.js` (VIDEO-4) | RISK | All times, tags, version IDs, and Kiro excerpts do. The site URL, repo URL, "Evelyn" and the 24 hand-typed labels do not, and the CLI-panel paraphrases (#13, #34) are not data. Whether `claims.test.mjs` covers these is unknown. |
| 43 | Text under 28 px and title-safe | RISK, partly OK | No composition text is below 28 px (smallest 28 px, `certificate.html:12`). The only title-safe breach found is the tag card (#23). Footage text from the app itself (ledger, certificate rows) is likely under 28 px at 1×. |
| 44 | Overlay slots over the app header | RISK | All `.slot` lines sit at left 860, top 112, width 640 (`hook.html:8` and the same line in each scene). They may cover the app header or the Connected label. Needs a snapshot. |
| 45 | Presentation questions | OK, partly | End-to-end: erase, scan, restore, certificate, control. First 12 s: yes (#3). Easy to follow: yes, one name and one customer. Memorable: the apparition plus the control case. Weak point: the Kiro scene is the only static stretch, 30 s. |

## Ranked list

**P0 (fix before the owner approves the preview)**
1. Captions do not match the audio for four scenes (#38, `captions.en.srt` cues 19–37 against `index.html` voice-5..8). Regenerate the SRT from the final voice timings.
2. Return the product name to the first 12 s, or confirm in a snapshot that the app header shows it (#2, `hook.html:14-20`). Add "Afterimage" to the hook.
3. Confirm with `snapshot` that the Connected label and the app's "Recheck needed" are legible (#4, #6, #44). Nothing in the files proves it.

**P1**
4. Do not present rebuilt panels as raw CLI output (#13, #34, `aws-reads.html:29-31`, `control.html:30-35`). Show the real JSON lines, such as `"item": null`, or relabel as "excerpt".
5. Make the three certificate facts readable (#22). Use the 2× certificate still, as the design says, for the before/after reads.
6. Tag card (#23): pull it inside x ≤ 1728, show it longer than 2.3 s, and cut it to the single line the narration needs.
7. Control panel: hold "Import succeeded. Verification failed." for at least 2.5 s (#35, `control.html:28`) and check the narration lead (#36).
8. Kiro scene (#29, #30, #31): show one real task or test line (CMD-9 and its test name are already in `run-data.js`), add the task-run counts, and fill the frame instead of floating cards. The line "tests listed first" needs a visible source.

**P2**
9. Restore overlay may cover the app's return stamp (#20); the card line at `kiro.html:42` could read as "check ran" (#28); and add the site and repo URLs to `run-data.js` (#42).
10. Fact 1 disappears before fact 2 appears (#10), and the two time stamps (17:29:42 vs 17:30:10) are unexplained (#15). Consider keeping both lines until 7 s.
