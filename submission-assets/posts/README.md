# Blog and LinkedIn posts for the Kiroween 2026 bonus prizes

- `blog.md`: blog post for the Bonus Blog prize (about 1,200 words)
- `linkedin.md`: LinkedIn post for the Social Blitz prize, plus which media to attach

## Rules (from the live rules page, read 2026-12-04)

Bonus Blog
- A public post about Kiro and the project build, on a third-party blog platform, published during the submission period.
- The post must say it was written as part of the Kiroween 2026 hackathon (the first line of `blog.md` does this).
- Put the post URL in the Devpost submission form.

Social Blitz
- The post must start with `#KiroweenHackathon26`, before any other text.
- It must include your favorite thing about Kiro and how it changed the way you approached development.
- Judged on original thoughts versus AI writing, insights about Kiro, and the quality of images or video. 5 winners.
- Your LinkedIn profile must match your submission details. Put the post URL in the Devpost form.

## Publish order (deadline: before 00:00 WIB tonight)

1. Read both drafts out loud and change anything that does not sound like you (see "Lines to check" below).
2. Publish `blog.md` on alfianh.id. Upload the four images from `../gallery/` and update the image paths.
3. Cross-post the same text on dev.to (or Hashnode or Medium) with the canonical URL set to the alfianh.id post. On dev.to, put `canonical_url: <alfianh.id URL>` in the front matter. A self-hosted site may not count as a "third-party blog platform", and the cross-post covers that.
4. Put the blog URL into `linkedin.md` in place of `<BLOG URL>`, then post on LinkedIn with the video (option A in `linkedin.md`). Tag the Kiro company page if LinkedIn suggests it.
5. Open both posts in a private window to confirm they are public.
6. In the Devpost form, add the blog URL (dev.to URL as the main one) and the LinkedIn post URL.

## Lines to check

These sentences state your own opinion or experience. Keep them only if they are true for you:
- Blog: "My favorite Kiro feature is steering."
- Blog: "That changed how I work with an agent. I now ask it to write down what it ran, when, and what it did not check."
- Blog: "Most of Afterimage went through specs."
- LinkedIn: "That changed how I start a project. I write the rules and a spec first..."

The LinkedIn judges look for original thoughts. Rewriting the first two paragraphs of the LinkedIn post in your own words, even roughly, helps more than any edit from me.

## Sources for the facts in both drafts

- Steps, timestamps, IAM fault test, test counts, cost and video: `backend/docs/BUILD_LOG.md` (entries "Evaluation row 5 on AWS" and "Demo video")
- Specs, steering, hook and agents: `backend/docs/KIRO-USAGE.md` and `.kiro/`
- Steering rules quoted: `.kiro/steering/01-guardrails.md` (rule 3) and `.kiro/steering/20-aws-first.md`
- Screenshots: `../gallery/`; video and captions: `video/renders/`
