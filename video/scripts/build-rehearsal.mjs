// Build compositions/rehearsal.html: the rehearsal clip with a cursor drawn at the logged clicks.
// Usage: node video/scripts/build-rehearsal.mjs [take=rehearsal-s1] [clipStartSec=28] [clipSec=20]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [take = 'rehearsal-s1', startArg = '28', lenArg = '20'] = process.argv.slice(2);
const clipStart = Number(startArg);
const clipLen = Number(lenArg);
const root = fileURLToPath(new URL('../', import.meta.url));
const log = JSON.parse(readFileSync(`${root}capture/${take}.json`, 'utf8'));

// Clicks that land inside the clip, in seconds from the clip start.
const clicks = log.clicks
  .map((c) => ({ ...c, at: c.t / 1000 - clipStart }))
  .filter((c) => c.at >= 0.2 && c.at < clipLen);
if (!clicks.length) throw new Error('no logged click inside the clip window');

const frameH = 1080;
const cursorH = Math.round(frameH * 0.06); // 4-7% of the frame height
const data = JSON.stringify(clicks.map((c) => ({ at: Math.round(c.at * 1000) / 1000, x: c.x, y: c.y, label: c.label })));

const html = `<template>
  <style>
    #root { position: absolute; inset: 0; background: #120e15; overflow: hidden; }
    #rh-footage { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    #rh-cursor { position: absolute; left: 0; top: 0; width: ${cursorH}px; height: ${cursorH}px; opacity: 0; }
    #rh-ripple { position: absolute; left: 0; top: 0; width: 96px; height: 96px; margin: -48px 0 0 -48px;
      border-radius: 50%; border: 4px solid #f5e9df; opacity: 0; }
  </style>
  <div id="root" data-composition-id="rehearsal" data-width="1920" data-height="1080">
    <video id="rh-footage" class="clip" data-start="0" data-duration="${clipLen}" data-track-index="0"
      src="assets/footage/rehearsal-clip-20s.mp4" muted playsinline></video>
    <div id="rh-ripple" class="clip" data-start="0" data-duration="${clipLen}" data-track-index="1"></div>
    <svg id="rh-cursor" class="clip" data-start="0" data-duration="${clipLen}" data-track-index="2"
      viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 2 L3 19 L7.6 14.8 L10.6 21.6 L13.2 20.4 L10.2 13.7 L16.4 13.7 Z"
        fill="#f5e9df" stroke="#120e15" stroke-width="1.4" stroke-linejoin="round"/>
    </svg>
  </div>
  <script>
    const clicks = ${data};
    const tl = gsap.timeline({ paused: true });
    const tip = { x: 3 / 24 * ${cursorH}, y: 2 / 24 * ${cursorH} }; // arrow tip inside the SVG box
    let from = { x: 1960, y: 760 }; // enters from off-screen right
    clicks.forEach((c, i) => {
      const cx = c.x - tip.x;
      const cy = c.y - tip.y;
      const travel = 0.9;
      const start = Math.max(0, c.at - travel);
      tl.set('#rh-cursor', { x: from.x - tip.x, y: from.y - tip.y, opacity: 1 }, start);
      tl.to('#rh-cursor', { x: cx, y: cy, duration: c.at - start, ease: 'power2.inOut' }, start);
      tl.set('#rh-ripple', { x: c.x, y: c.y, scale: 0.4, opacity: 0.9 }, c.at);
      tl.to('#rh-ripple', { scale: 1.3, opacity: 0, duration: 0.45, ease: 'power2.out' }, c.at);
      tl.to('#rh-cursor', { scale: 0.88, duration: 0.06, transformOrigin: '12.5% 8%' }, c.at);
      tl.to('#rh-cursor', { scale: 1, duration: 0.12 }, c.at + 0.06);
      tl.to('#rh-cursor', { opacity: 0, duration: 0.3 }, c.at + 1.2);
      from = { x: c.x, y: c.y };
    });
    window.__timelines['rehearsal'] = tl;
  </script>
</template>
`;

mkdirSync(`${root}compositions`, { recursive: true });
writeFileSync(`${root}compositions/rehearsal.html`, html);
console.log(`rehearsal.html: ${clicks.length} click(s) at`, clicks.map((c) => `${c.at.toFixed(2)}s ${c.label}`).join('; '));
