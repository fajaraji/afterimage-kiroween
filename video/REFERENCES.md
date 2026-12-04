# 2025 winning demo videos: reference study (task 2)

Study date: 2026-12-03. Four videos were watched through public YouTube pages: Faxi, Protocol Resurrection Machine, Necro OS and GeoSpirits. Method details and limits are in "Method and limits". Prize rank is not stated for any of them (see "Prize labels").

## Earlier attempt (short note)
The first attempt opened `https://kiroween-2025.devpost.com/project-gallery` and hit a Cloudflare "Just a moment..." bot check ("Performing security verification"). The check was not bypassed, so no prize labels or links could be read from Devpost. The owner then pasted nine YouTube links, which this pass used. The Devpost gallery was not opened again.

## Prize labels (do not invent ranks)
- Devpost marks all 66 projects as "Winner". The owner's list gives no rank or category.
- InteractionKit is the Grand Prize winner according to its GitHub description ([Harpita-P/Kiro-InteractionKit](https://github.com/Harpita-P/Kiro-InteractionKit)). It was not among the links, so it was not studied.
- Every video below is labelled "2025 winner, rank not stated".

## Method and limits
- A separate agent-browser session (`refs2025-…`), restricted with `--allowed-domains` to YouTube and Google media hosts. No sign-in. Pre-roll ads were waited out or skipped.
- Transcript: YouTube "Show transcript", read from the page. Faxi and Protocol Resurrection Machine have one. Necro OS and GeoSpirits show "Subtitles/closed captions unavailable", so their words are unknown and the tables say so.
- Frames: screenshots of the player, kept only in `%TEMP%\refs2025\`. Seeking in headless Chrome failed ("Something went wrong") after about 1:00, so a full 10 s grid was not possible. Frames were taken at 1 to 4 s, then at the times listed per video. Pictures between sampled times are not described. This is a limit of the study.
- Nothing from the videos is stored in the repository except short quotes (under 15 words each) and descriptions in my own words (VIDEO-14).

## Video 1: Faxi (2025 winner, rank not stated)
- Link: https://www.youtube.com/watch?v=P815zFoZgEY · Author: Robert Willson · Length 2:59 · Published Dec 2025 · No description text.
- Format: screen recording of the live site with a face-cam bubble at the lower left throughout. Spoken narration.

| Time | Picture | Words (paraphrase or short quote) | Kiro shown? |
|---|---|---|---|
| 0:00–0:09 | Landing page "Stay Independent. Stay Connected." with the face-cam bubble | Introduces himself and the idea: resurrecting fax machines for offline seniors in Japan | No |
| 0:09–0:29 | Same page; a hero panel cycles fax, a senior with a parcel, a handwritten note | Problem: the oldest population, many never used the internet, yet many homes still have a fax | No |
| 0:29–1:06 | Hero panel and site; shopping and email use cases | Promise: write a message, send a fax, "Faxi does the rest"; shopping delivered by Amazon, email by fax number; MCPs and APIs can add clinics | Mentions MCPs only |
| 1:06–1:46 | Demo page: create a fax by typing, upload a PDF | Admits no physical fax machine; "let the LLM write it"; presses "process message" | No |
| 1:46–2:11 | Processing, then the sent email shown in an inbox | "and it has been sent"; basic email test done | No |
| 2:11–2:44 | Shopping order form PDF for "shampoo" with circled choices, then the "Faxi's Response" panel, then the admin dashboard | Agent searches Amazon; user selects items and faxes back; admin sees open orders | No |
| 2:44–2:59 | Back on the landing page with product images | "built in basically two weeks"; thanks and asks for feedback | Spoken once, transcribed as "Hero" (see below) |

- First 10 s: a person says who he is and what the product does, in one sentence, while the product page is already on screen. Problem and audience (seniors in Japan) arrive by 0:25. Clear.
- How Kiro is shown: only in speech, once, at about 2:44 ("Hero has been incredible in building this for us" in the auto transcript, which is Kiro misheard). No Kiro screen, file or logo appeared in the frames sampled at 1–131 s and at 70, 125, 150, 165 and 176 s. Kiro is not shown in the sampled frames.
- End card: none observed. The last sampled frame (2:56) is the landing page. The video ends on a spoken thank-you.
- Note: a mis-heard "Kiro" in captions shows that a spoken-only mention is easy to lose. Judges using automated analysis may miss it.

## Video 2: Protocol Resurrection Machine (2025 winner, rank not stated)
- Link: https://www.youtube.com/watch?v=J8ugp0rqNUQ · Title on YouTube: "Protocol Resurrection Machine (Hackathon Project Demo)" · Length 2:58.
- Format: voice-over on a screen recording of a local app (`localhost:5173`), with sound effects or music marks in the transcript.

| Time | Picture | Words | Kiro shown? |
|---|---|---|---|
| 0:00–0:09 | Black frame with a glowing tombstone marked "RFC" | Old protocols and handwritten parsers | No |
| 0:09–0:18 | A page on OWASP A03 Injection with two red-boxed lines | Says old protocols are a major source of vulnerability | No |
| 0:18–0:47 | Dark-mode app: YAML spec on the left, generated code on the right, a console below | Define a protocol in YAML, validate, "auto fix", generate code in four languages | No |
| 0:47–1:22 | Code validation, then a simulation of an IoT sensor across gateways | Compile check in the back end; simulate how the protocols work together | No |
| 1:22–1:55 | Docs, then host discovery capturing 3 packets from a Gopher host | Documentation, discovery, a fingerprint database | No |
| 1:55–2:25 | MCP server panel with a `send_SensorReading` tool; console lines | Lets AI agents talk to old protocols; sends a sensor reading | MCP is the product's feature, not Kiro's |
| 2:25–2:44 | Same app, topology view (frame at 2:26 and 2:40) | "I used Kiro in building all of this"; credits specs and agent hooks | Spoken only; no Kiro screen |
| 2:44–2:58 | Topology view held, unchanged (sampled at 2:40 and 2:54) | Closing line about generating code securely | No |

- First 10 s: a title image, then a security article. The problem is stated in the first sentence, but the product is named only at about 0:12.
- How Kiro is shown: one spoken sentence at about 2:25 naming Kiro, specs and agent hooks. No spec file, hook file or Kiro UI was on screen in the sampled frames (1–61 s, 100, 125, 146, 160, 174).
- End card: none. The last frames are the app, frozen.
- Note: the app's UI was dense, with small text. At 1920×1080 on YouTube, it was hard to read in the sampled frames.

## Video 3: Necro OS (2025 winner, rank not stated)
- Link: https://www.youtube.com/watch?v=eHd-Mu7AGHE · Title: "NecroOS: A Windows 95-Inspired Horror Experience" · Author: Aryan Dahiya · Length 4:02 (over the 3-minute limit that applies in 2026) · Visibility shown on the page: "Unlisted".
- Description: "A haunted Windows 95 resurrection where an AI slowly takes over your system."
- No transcript and no captions. The words are unknown. The picture notes below come from frames only.

| Time | Picture | Words | Kiro shown? |
|---|---|---|---|
| 0:03 | Mode picker: Tourist, Normal, Nightmare and Permadeath, with a "Begin haunting" button | unknown (no captions) | Not in the frame |
| 0:15 | "Windows 95, Necro-OS Edition" loading bar on black | unknown | Not in the frame |
| 0:45 | Teal desktop, a calculator window and a "Cursed Clippy" chat window | unknown | Not in the frame |
| 1:40 | Notepad and the Clippy chat; the AI quotes a command in brackets | unknown | Not in the frame |
| 2:50 | Desktop tinted purple; a command prompt window open | unknown | Not in the frame |
| 3:55 | Blue screen: "PERMADEATH MODE: All progress has been lost." with an answer box | unknown | Not in the frame |

- First 10 s (0:03 frame): the video opens on the product's own first screen, a choice of difficulty with a red "Begin haunting" button. There is no spoken or written problem statement in the frame.
- How Kiro is shown: not seen in six sampled frames. Unknown for the rest.
- End card: not seen. The last sampled frame is a blue-screen game-over state, in the product's own style.
- Note: the product is the story. The theme (a haunted OS) is carried by the interface itself, with no explanation needed.

## Video 4: GeoSpirits (2025 winner, rank not stated)
- Link: https://www.youtube.com/watch?v=1-_p0gHavsQ · Title: "GeoSpirits : Resurrecting GeoCities" · Author: AK Deepankar · Length 1:51.
- Description: "Made using Kiro". No transcript and no captions. Words are unknown.

| Time | Picture | Words | Kiro shown? |
|---|---|---|---|
| 0:03 | A dark globe map in a browser window on a purple gradient background | unknown | Not in the frame |
| 0:12 | "my sites" grid of site cards (Thai Diaries, Spookyween and others) | unknown | Not in the frame |
| 0:40 | Site editor with a colour picker open | unknown | Not in the frame |
| 1:20 | A generated "Halloween Events Diary" page with a chat bot panel | unknown | Not in the frame |
| 1:51 | Last app frame, with the YouTube end-of-video controls | unknown | Not in the frame |

- First 10 s: the live product on a stylised background, no voice captions to read.
- How Kiro is shown: only in the description text ("Made using Kiro"). Not seen in five sampled frames.
- End card: none observed.

## Patterns across the four
- All four show the real product working, not slides. Three of the four never show a Kiro screen in the frames sampled. Kiro is a spoken sentence or a description line.
- Faxi states the problem and audience within 25 s. Protocol Resurrection Machine states the problem in the first sentence but delays the product name. Necro OS and GeoSpirits state nothing that I could read without captions.
- None of the four has a designed end card in the frames sampled.
- Length: 1:51, 2:58, 2:59 and 4:02. Only Necro OS is over three minutes.

## Adopt / avoid, by Presentation question
Questions are the four in the 2026 Presentation definition (`design.md`).

| Presentation question | Adopt | Avoid |
|---|---|---|
| 1. Does the video clearly demonstrate the project working end-to-end? | Show a real run on the live product from first action to result, as Faxi does with email and shopping orders. Show the console or response panel that proves the step ran (Protocol Resurrection Machine's console lines). | Long stretches on one frozen screen (Protocol Resurrection Machine's final 20 s). A result that appears only inside small text. |
| 2. Does the pitch say what problem is solved, who it is for, why it matters? | Say problem and audience in the first sentences, with a concrete group and place, as Faxi does (offline seniors in Japan, by 0:25). Name the product by 0:12 at the latest. | Opening with a title image or a general security article before naming the product. Leaving the audience unstated, as Necro OS and GeoSpirits do without captions. |
| 3. Is the overall presentation easy to follow? | One storyline and one main interface. Narration that matches the picture second by second. Upload accurate captions, since two of the four had none and their words cannot be read by a judge's tool. | A dense interface with small text, shown without zooming. A length over 3:00 (Necro OS at 4:02). Voice-over that mentions Kiro in a mis-heard word. |
| 4. Is it creative and memorable? | Let the product's own look carry the theme: Necro OS's Windows 95 boot and blue screen, or GeoSpirits's globe. Use one strong closing image or line. | Generic title cards. Ending on an unchanged app screen with no closing line or card (none of the four had one). |

Additional points for the Kiro requirement (VIDEO-9):
- Adopt: show Kiro from real files on screen (a steering rule, a spec requirement, a hook, a test), with file paths as labels. The four 2025 videos, from the frames sampled, rely on speech or text, so showing files would stand out.
- Avoid: a single spoken sentence about Kiro. Faxi's was mis-transcribed as "Hero".

## Compliance note (VIDEO-14)
No frames, audio or transcript files are stored in the repository. Quotes are limited to a few words. Frames and transcripts exist only in `%TEMP%\refs2025\`, outside the repository.

