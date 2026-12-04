# LinkedIn post (Social Blitz)

Copy everything between the two lines. The first characters of the post must be the hashtag.

---

#KiroweenHackathon26

My favorite thing about Kiro is steering. You write your project rules in a few Markdown files, and the agent reads them at the start of every session.

On day one of Afterimage I wrote two:
1. A failed read is UNKNOWN, never PASS.
2. No AWS deploy, IAM change or spending without my approval.

Three weeks later the agent was still following both. Every AWS step stopped and waited for me: identity check, then cdk diff, then deploy.

The test I remember most: we blocked a database read on purpose to check that the app shows "Unverified". The first run still said "Return confirmed", and it looked like a bug. Kiro compared the timestamps, found that IAM had not applied the block yet, threw that run out and tried again after 150 seconds. The second run showed "Unverified".

Now I write the rules and a spec before any code, and I ask the agent to write down what it did not check. That list tells me what to test next.

Afterimage is our Costume Contest entry: a haunted cemetery where an erased customer record (fake data) comes back from a backup as a ghost, and every step is proven by a direct read on AWS.

How I built it: https://alfianh.id/en/blog/deleted-is-never-dead-afterimage-kiro
Demo video: https://youtu.be/nv6ybJa3pjE
Try it: https://afterimage.web.id
Code: https://github.com/fajaraji/afterimage-kiroween

#Kiro #AWS #AgenticCoding

---

## Media to attach

LinkedIn lets one post carry either one video or several images, not both.

Option A (recommended): native video
- File: `video/renders/afterimage-demo.mp4` (2:48, 65 MB)
- Captions: upload `video/renders/captions.en.srt` in the video settings, because many people watch LinkedIn muted
- Thumbnail: `video/renders/afterimage-thumbnail.jpg`

Option B: image carousel, in this order
1. `submission-assets/afterimage-cover-1500x1000.png`
2. `submission-assets/gallery/04-backup-evidence.png`
3. `submission-assets/gallery/06-primary-returned.png`
4. `submission-assets/gallery/09-certificate.png`

With option A, you can post the carousel images in the first comment.
