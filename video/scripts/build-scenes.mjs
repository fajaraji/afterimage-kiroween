// Spec 10 task 9: builds compositions/{hook,erase,scan,aws-reads,restore}.html and index.html
// from script.json, assets/run-data.js, assets/audio-manifest.json and the case A click log.
// Every time, ID and count on screen is read from run-data.js, never typed here.
// Run from the repository root: node video/scripts/build-scenes.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { RESTORE_STAMP_VOICE_AT, VOICE_LEAD, leadOf } from './placement.mjs';

const videoDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(videoDir, p), 'utf8');
const script = JSON.parse(read('script.json'));
const manifest = JSON.parse(read('assets/audio-manifest.json'));
const sandbox = { window: {} };
vm.runInNewContext(read('assets/run-data.js'), sandbox);
const RUN = JSON.parse(JSON.stringify(sandbox.window.RUN));
const P = RUN.placeholders;
const A = RUN.caseA;
const beat = (id) => script.beats.find((b) => b.id === id);
const dur = (id) => beat(id).end - beat(id).start;
const voiceSec = (id) => manifest.clips.find((c) => c.file === `assets/voice/${id}.wav`).durationSec;

// ---- Timing anchors from the case A click log (seconds in the footage) ----
const log = RUN.clicks.caseA;
const clickAt = (label) => log.clicks.find((c) => c.label === label);
const sec = (ms) => ms / 1000;
const eraseClick = clickAt('Erase primary record');
const scanClick = clickAt('Scan all locations');
const restoreClick = clickAt('Restore from backup');
const [eraseCmd, scanCmd, restoreCmd] = log.commands;
const lag = (click, cmd) => sec(cmd.responseEnd - click.t); // click to response end
const r3 = (n) => Math.round(n * 1000) / 1000;

const FOOT = 'assets/footage/caseA-30fps-intra.mp4';

// Scene-local plan (seconds from the scene start).
const plan = {
  hook: { mediaStart: 40, zoomIn: 4.6, zoomOut: 11.4 },
  erase: { clickAt: 8.4 },
  scan: { clickAt: 0.8 },
  restore: { clickAt: 3.7, stampVoiceAt: RESTORE_STAMP_VOICE_AT },
};
plan.erase.mediaStart = r3(sec(eraseClick.t) - plan.erase.clickAt);
plan.erase.responseAt = r3(plan.erase.clickAt + lag(eraseClick, eraseCmd));
plan.scan.mediaStart = r3(sec(scanClick.t) - plan.scan.clickAt);
plan.scan.responseAt = r3(plan.scan.clickAt + lag(scanClick, scanCmd));
plan.restore.mediaStart = r3(sec(restoreClick.t) - plan.restore.clickAt);
plan.restore.responseAt = r3(plan.restore.clickAt + lag(restoreClick, restoreCmd));
plan.awsMediaStart = 45;

// ---- Shared markup ----
const fontFaces = `
    @font-face { font-family: "Germania One"; src: url("assets/fonts/germania-one-latin-400-normal.woff2") format("woff2"); font-weight: 400; }
    @font-face { font-family: "DM Sans"; src: url("assets/fonts/dm-sans-latin-400-normal.woff2") format("woff2"); font-weight: 400; }
    @font-face { font-family: "DM Sans"; src: url("assets/fonts/dm-sans-latin-600-normal.woff2") format("woff2"); font-weight: 600; }`;
const baseCss = `${fontFaces}
    #root { position: absolute; inset: 0; background: #120e15; overflow: hidden; font-family: "DM Sans", sans-serif; }
    .foot { position: absolute; inset: 0; width: 1920px; height: 1080px; object-fit: cover; }
    .slot { position: absolute; left: 860px; top: 112px; width: 640px; color: #f5e9df; font-weight: 600; font-size: 36px; line-height: 1.3; font-variant-numeric: tabular-nums; }
    .slot .ln { opacity: 0; }
    .slot .acc { color: #f7a466; }`;

const cursorH = Math.round(1080 * 0.06); // 4-7% of the frame height
const cursorCss = `
    #cur { position: absolute; left: 0; top: 0; width: ${cursorH}px; height: ${cursorH}px; opacity: 0; }
    #rip { position: absolute; left: 0; top: 0; width: 96px; height: 96px; margin: -48px 0 0 -48px; border-radius: 50%; border: 4px solid #f5e9df; opacity: 0; }`;
const cursorMarkup = (d, track) => `
    <div id="rip" class="clip" data-start="0" data-duration="${d}" data-track-index="${track}"></div>
    <svg id="cur" class="clip" data-start="0" data-duration="${d}" data-track-index="${track + 1}" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 2 L3 19 L7.6 14.8 L10.6 21.6 L13.2 20.4 L10.2 13.7 L16.4 13.7 Z" fill="#f5e9df" stroke="#120e15" stroke-width="1.4" stroke-linejoin="round"/>
    </svg>`;
// The cursor enters from off-screen, lands on the logged click at `at`, and the ripple starts on that same frame.
const cursorScript = (clicks) => `
    const tip = { x: 3 / 24 * ${cursorH}, y: 2 / 24 * ${cursorH} };
    let from = { x: 1990, y: 780 };
    const list = ${JSON.stringify(clicks)};
    list.forEach((c, i) => {
      const prev = i ? list[i - 1].at + 0.15 : 0;
      const start = Math.max(prev, c.at - 1.0);
      const travel = c.at - start;
      if (travel < 0.25) {
        tl.set('#cur', { x: c.x - tip.x, y: c.y - tip.y, opacity: 1 }, start);
      } else {
        tl.set('#cur', { x: from.x - tip.x, y: from.y - tip.y, opacity: 1 }, start);
        tl.to('#cur', { x: c.x - tip.x, y: c.y - tip.y, duration: travel, ease: 'power2.inOut' }, start);
      }
      tl.set('#rip', { x: c.x, y: c.y, scale: 0.4, opacity: 0.9 }, c.at);
      tl.to('#rip', { scale: 1.3, opacity: 0, duration: 0.45, ease: 'power2.out' }, c.at);
      tl.to('#cur', { scale: 0.88, duration: 0.06, transformOrigin: '12.5% 8%' }, c.at);
      tl.to('#cur', { scale: 1, duration: 0.12 }, c.at + 0.06);
      if (!list[i + 1] || list[i + 1].at - c.at > 1.8) tl.to('#cur', { opacity: 0, duration: 0.3 }, c.at + 1.2);
      from = { x: c.x, y: c.y };
    });`;

let slotN = 0;
// One line group in the empty header band of the app. Lines land and hold; nothing moves while it is read.
const slot = (start, end, lines, track = 5) => {
  slotN += 1;
  const id = `s${slotN}`;
  return {
    id,
    html: `
    <div id="${id}" class="clip slot" data-start="${start}" data-duration="${r3(end - start)}" data-track-index="${track + slotN}">
${lines.map((l, i) => `      <div class="ln" id="${id}-${i}">${l}</div>`).join('\n')}
    </div>`,
    js: `tl.to('#${id}-0', { opacity: 1, duration: 0.25, ease: 'power2.out' }, ${start});${lines.length > 1 ? `\n    tl.to('#${id}-1', { opacity: 1, duration: 0.25, ease: 'power2.out' }, ${r3(start + 0.35)});` : ''}`,
  };
};

const wrap = (id, css, body, js) => `<template>
  <style>${baseCss}${css}
  </style>
  <div id="root" data-composition-id="${id}" data-width="1920" data-height="1080">${body}
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    ${js}
    window.__timelines['${id}'] = tl;
  </script>
</template>
`;

const footage = (d, mediaStart, extra = '') =>
  `<video id="foot" class="clip foot" data-start="0" data-duration="${d}" data-media-start="${mediaStart}" data-track-index="0" ${extra} src="${FOOT}" muted playsinline></video>`;

// ---- Scenes ----
const scenes = {};

// 1. hook
{
  const d = dur('hook');
  const s1 = slot(0.3, 3.0, ['Can you prove every copy is gone?']);
  const s2 = slot(3.1, 6.6, ['Afterimage', 'Fictional customer · Real AWS reads']);
  const p = plan.hook;
  scenes.hook = wrap('hook', '', `
    <div id="cam">${footage(d, p.mediaStart)}</div>${s1.html}${s2.html}`,
  `tl.set('#cam', { transformOrigin: '760px 640px' }, 0);
    ${s1.js}
    ${s2.js}
    tl.to('#${s1.id}-0', { opacity: 0, duration: 0.2 }, 2.8);
    tl.to('#${s2.id}-0, #${s2.id}-1', { opacity: 0, duration: 0.2 }, 6.4);
    tl.to('#cam', { scale: 1.6, duration: 0.5, ease: 'power2.inOut' }, ${p.zoomIn});
    tl.to('#cam', { scale: 1, duration: 0.5, ease: 'power2.inOut' }, ${p.zoomOut});`);
}

// 2. erase
{
  const d = dur('erase');
  const p = plan.erase;
  const s1 = slot(r3(p.responseAt + 0.2), d, ['Erased. Not yet proven.']);
  scenes.erase = wrap('erase', `${cursorCss}
    #cam { position: absolute; inset: 0; }`, `
    <div id="cam">${footage(d, p.mediaStart)}</div>${cursorMarkup(d, 3)}${s1.html}`,
  `tl.set('#cam', { transformOrigin: '1500px 0px' }, 0);
    tl.to('#cam', { scale: 1.6, duration: 0.5, ease: 'power2.inOut' }, 0.3);
    tl.to('#cam', { scale: 1, duration: 0.5, ease: 'power2.inOut' }, 4.6);
    ${cursorScript([{ at: p.clickAt, x: eraseClick.x, y: eraseClick.y }])}
    ${s1.js}`);
}
// 3. scan
{
  const d = dur('scan');
  const p = plan.scan;
  const s1 = slot(2.4, 6.0, ['Primary read: absent', `Primary ${P.primaryClearAt} UTC`]);
  const s2 = slot(6.2, d, ['Backup read: <span class="acc">present</span>', `Backup ${P.backupFoundAt} UTC`]);
  scenes.scan = wrap('scan', cursorCss, `
    ${footage(d, p.mediaStart)}${cursorMarkup(d, 3)}${s1.html}${s2.html}`,
  `${cursorScript([{ at: p.clickAt, x: scanClick.x, y: scanClick.y }])}
    ${s1.js}
    ${s2.js}
    tl.to('#${s1.id}-0, #${s1.id}-1', { opacity: 0, duration: 0.2 }, 5.8);`);
}

// 4. aws-reads
{
  const d = dur('aws-reads');
  const aws = A.aws;
  const s = {
    cmd1: 1.2, out1: 4.05, cmd2: 6.9, out2: 8.2, title: 11.0, cus: 11.25,
  };
  scenes['aws-reads'] = wrap('aws-reads', `
    #cam { position: absolute; inset: 0; }
    #panel { position: absolute; inset: 0; }
    #pin { position: absolute; inset: 0; background: #160f19; opacity: 0; color: #f5e9df; font-variant-numeric: tabular-nums; }
    .lab { position: absolute; left: 192px; top: 124px; font-size: 30px; font-weight: 600; letter-spacing: 0.2px; }
    .blk { position: absolute; left: 192px; width: 1536px; border: 2px solid #483541; padding: 18px 28px; font-size: 30px; line-height: 44px; opacity: 0; }
    #b1 { top: 190px; }
    #b2 { top: 410px; }
    .cmd { font-weight: 600; }
    .meta { color: #cbb8ad; }
    .out { opacity: 0; }
    .ttl { position: absolute; left: 192px; top: 760px; width: 1300px; font-family: "Germania One", serif; font-size: 72px; line-height: 80px; letter-spacing: -0.8px; opacity: 0; }
    #cus { color: #f5e9df; }`, `
    <div id="cam">${footage(d, plan.awsMediaStart)}</div>
    <div id="panel" class="clip" data-start="0.7" data-duration="${r3(d - 0.7)}" data-track-index="2"><div id="pin">
      <div class="lab">AWS CLI · same case · IDs masked</div>
      <div id="b1" class="blk">
        <div class="cmd">$ aws dynamodb get-item --consistent-read</div>
        <div class="meta">Customers table · ${aws.primaryBefore.atUtc} UTC</div>
        <div id="o1" class="out">No Item in the response</div>
      </div>
      <div id="b2" class="blk">
        <div class="cmd">$ aws s3api get-object --version-id ${aws.snapshotVersion.versionId8}</div>
        <div class="meta">Snapshot version ${aws.snapshotVersion.versionId8} · ${aws.snapshotVersion.atUtc} UTC</div>
        <div id="o2" class="out">
          <div>"snapshotId": "${RUN.caseA.snapshotId}"</div>
          <div>"subjectId": "<span id="cus">${aws.snapshotVersion.subjectId}</span>"</div>
          <div>"tag": "${aws.snapshotVersion.tag}"</div>
        </div>
      </div>
      <div id="ttl" class="ttl">This backup still holds Evelyn's record</div>
    </div></div>`,
  `tl.set('#cam', { transformOrigin: '980px 744px' }, 0);
    tl.to('#cam', { scale: 3.2, duration: 0.9, ease: 'power2.in' }, 0);
    tl.to('#pin', { opacity: 1, duration: 0.35, ease: 'power2.out' }, 0.7);
    tl.to('#b1', { opacity: 1, duration: 0.25 }, ${s.cmd1});
    tl.to('#o1', { opacity: 1, duration: 0.25 }, ${s.out1});
    tl.to('#b2', { opacity: 1, duration: 0.25 }, ${s.cmd2});
    tl.to('#o2', { opacity: 1, duration: 0.25 }, ${s.out2});
    tl.to('#ttl', { opacity: 1, duration: 0.3, ease: 'power2.out' }, ${s.title});
    tl.to('#cus', { color: '#f7a466', duration: 0.2 }, ${s.cus});`);
}

// 5. restore
{
  const d = dur('restore');
  const p = plan.restore;
  const s1 = slot(r3(p.responseAt + 0.2), 8.2, ['Snapshot imported']);
  const s2 = slot(p.stampVoiceAt, d, ['New read found Evelyn again', `Return confirmed ${P.primaryReturnAt} UTC`]);
  scenes.restore = wrap('restore', cursorCss, `
    ${footage(d, p.mediaStart)}${cursorMarkup(d, 3)}${s1.html}${s2.html}`,
  `${cursorScript([{ at: p.clickAt, x: restoreClick.x, y: restoreClick.y }])}
    ${s1.js}
    ${s2.js}`);
}

// ---- Task 10: beats 6 to 9 ----
const FOOT_B = 'assets/footage/caseB-30fps-intra.mp4';
let segN = 0;
// A piece of footage shown over [start, end) of the scene. `atLocal` is the scene time of a logged click,
// `atMedia` its time in the footage (ms in the click log, so seconds here), so the click lands on its frame.
const seg = (src, start, end, atLocal, atMedia, track) => {
  segN += 1;
  const mediaStart = r3(atMedia - (atLocal - start));
  return `<video id="seg${segN}" class="clip foot" data-start="${start}" data-duration="${r3(end - start)}" data-media-start="${mediaStart}" data-track-index="${track}" src="${src}" muted playsinline></video>`;
};
const logB = RUN.clicks.caseB;
const clicksB = logB.clicks;
const bClick = (label, nth = 0) => clicksB.filter((c) => c.label === label)[nth];
const [bEraseCmd, bScanCmd, bRestoreCmd] = logB.commands;
const bLag = (click, cmd) => sec(cmd.responseEnd - click.t);
const caseBTag = RUN.caseB.aws.primaryAfter;

const parchmentCss = `
    #tagp { position: absolute; left: 1344px; top: 300px; width: 384px; padding: 26px 28px; background: #f1e6d4; color: #33292d; opacity: 0; font-variant-numeric: tabular-nums; }
    #tagp .h { font-weight: 600; font-size: 32px; line-height: 40px; }
    #tagp .k { font-size: 28px; line-height: 36px; margin-top: 18px; }
    #tagp .v { font-weight: 600; font-size: 30px; line-height: 38px; overflow-wrap: anywhere; }
    #tagp .eq { font-size: 28px; line-height: 36px; margin-top: 14px; font-weight: 600; }`;

// 6. certificate: opens from the "View certificate" click; the S3 tag beside the DynamoDB tag; the analytics recheck.
{
  const id = 'certificate';
  const d = dur(id);
  const tag = A.aws.primaryAfter.tag;
  const snapTag = A.aws.snapshotVersion.tag;
  const cert = clickAt('View certificate');
  const inv = clickAt('Investigation');
  const pick = clickAt('Analytics replica, Recheck needed. View evidence');
  const recheck = clickAt('Recheck this location');
  const recheckCmd = log.commands[3];
  const recheckAt = 14.2;
  const s1 = slot(r3(recheckAt + lag(recheck, recheckCmd) + 0.3), d, ['The replica copied her back']);
  scenes[id] = wrap(id, `${cursorCss}${parchmentCss}
    #cam { position: absolute; inset: 0; }`, `
    <div id="cam">
      ${seg(FOOT, 0, 11.2, 0.8, sec(cert.t), 0)}
      ${seg(FOOT, 11.2, 12.6, 12.2, sec(inv.t), 1)}
      ${seg(FOOT, 12.6, 13.9, 13.08, sec(pick.t), 2)}
      ${seg(FOOT, 13.9, d, recheckAt, sec(recheck.t), 3)}
    </div>${cursorMarkup(d, 10)}
    <div id="tagp" class="clip" data-start="8.9" data-duration="2.3" data-track-index="4">
      <div class="h">Same case. Same record tag.</div>
      <div class="k">Record tag</div>
      <div class="v">${tag}</div>
      <div class="k">S3 snapshot</div>
      <div class="v">${snapTag}</div>
      <div class="k">DynamoDB item</div>
      <div class="v">${tag}</div>
    </div>${s1.html}`,
  `tl.set('#cam', { transformOrigin: '960px 900px' }, 0);
    tl.to('#cam', { scale: 1.5, y: -300, duration: 0.5, ease: 'power2.inOut' }, 5.3);
    tl.to('#cam', { scale: 1, y: 0, duration: 0.5, ease: 'power2.inOut' }, 8.3);
    tl.to('#tagp', { opacity: 1, duration: 0.3, ease: 'power2.out' }, 8.9);
    tl.to('#tagp', { opacity: 0, duration: 0.2 }, 11.0);
    ${cursorScript([
      { at: 0.8, x: cert.x, y: cert.y },
      { at: 12.2, x: inv.x, y: inv.y },
      { at: 13.08, x: pick.x, y: pick.y },
      { at: recheckAt, x: recheck.x, y: recheck.y },
    ])}
    ${s1.js}`);
}

// 7. kiro: opens from the headstone's "Verified clear"; real repository text on one card at a time.
{
  const id = 'kiro';
  const d = dur(id);
  const K = RUN.kiro;
  const rule2 = K.guardrailsRule2.text.replace(/^2\.\s*/, '').split(' without ')[0] + '…';
  const cards = [
    { path: K.guardrailsRule2.file, sub: 'Steering · rule 2', quote: rule2, from: 2.2, to: 11.6 },
    { path: K.verify1.file, sub: K.verify1.id, quote: P.verify1Excerpt, test: K.testName.text, from: 11.6, to: 16.3 },
    { path: K.hook.file, sub: 'Hook', quote: P.hookTrigger, from: 16.3, to: 20.3 },
    { path: K.approval.file, sub: 'Build log', quote: P.approvalLine, from: 20.3, to: d },
  ];
  // The first card grows out of the label's position in the footage ("Verified clear" under the primary headstone).
  const label = { x: 550, y: 678 };
  const cardCss = cards.map((c, i) => `#k${i} { position: absolute; left: 260px; top: 260px; width: 1400px; padding: 52px 60px; background: #1e1721; border: 2px solid #483541; opacity: 0; }`).join('\n    ');
  const cardHtml = cards.map((c, i) => `
    <div id="k${i}" class="clip" data-start="${c.from}" data-duration="${r3(c.to - c.from)}" data-track-index="${3 + i}">
      <div class="p">${c.path}</div>
      <div class="sub">${c.sub}</div>
      <div class="q">${c.quote}</div>${c.test ? `<div class="sub">Test: ${c.test}</div>` : ''}
    </div>`).join('');
  scenes[id] = wrap(id, `
    #cam { position: absolute; inset: 0; }
    #kbg { position: absolute; inset: 0; background: #120e15; opacity: 0; }
    .p { font-weight: 600; font-size: 40px; line-height: 48px; color: #f5e9df; overflow-wrap: anywhere; }
    .sub { font-size: 30px; line-height: 40px; color: #cbb8ad; margin-top: 6px; }
    .q { font-size: 50px; line-height: 68px; color: #f5e9df; margin-top: 30px; font-weight: 600; }
    ${cardCss}`, `
    <div id="cam">${footage(2.6, 27.4)}</div>
    <div id="kbg" class="clip" data-start="2.2" data-duration="${r3(d - 2.2)}" data-track-index="2"></div>${cardHtml}`,
  `tl.set('#cam', { transformOrigin: '${label.x}px ${label.y}px' }, 0);
    tl.to('#cam', { scale: 2.4, duration: 0.5, ease: 'power2.inOut' }, 0.3);
    tl.to('#kbg', { opacity: 1, duration: 0.4, ease: 'power2.out' }, 2.2);
    tl.set('#k0', { transformOrigin: '${label.x - 260}px ${label.y - 260}px' }, 0);
    tl.fromTo('#k0', { scale: 0.12, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.6, ease: 'power2.out' }, 2.2);
    ${cards.slice(1).map((c, i) => `tl.to('#k${i + 1}', { opacity: 1, duration: 0.3, ease: 'power2.out' }, ${c.from});`).join('\n    ')}
    ${cards.slice(0, -1).map((c, i) => `tl.to('#k${i}', { opacity: 0, duration: 0.3 }, ${r3(c.to - 0.3)});`).join('\n    ')}`);
}

// 8. control: opens on the "Reset case" dialog of case B; the verifier's read is blocked on purpose.
{
  const id = 'control';
  const d = dur(id);
  const dlg = bClick('Reset case', 1);
  const erase = bClick('Erase primary record');
  const scan = bClick('Scan all locations');
  const restore = bClick('Restore from backup');
  const cert = bClick('View certificate');
  const eraseAt = 2.7;
  const scanAt = 5.2;
  const restoreAt = 7.2;
  const certAt = 14.4;
  const s1 = slot(0.4, 4.6, ['Control run · separate case']);
  const s2 = slot(4.8, 10.5, ['Verifier read blocked on purpose']);
  const s3 = slot(15.2, d, ['No confirmed return']);
  scenes[id] = wrap(id, `${cursorCss}
    #pin { position: absolute; inset: 0; background: #160f19; opacity: 0; color: #f5e9df; font-variant-numeric: tabular-nums; }
    .lab { position: absolute; left: 192px; top: 124px; font-size: 30px; font-weight: 600; }
    .blk { position: absolute; left: 192px; top: 200px; width: 1536px; border: 2px solid #483541; padding: 18px 28px; font-size: 30px; line-height: 44px; }
    .cmd { font-weight: 600; }
    .meta { color: #cbb8ad; }
    .out { opacity: 0; }
    .ttl { position: absolute; left: 192px; top: 600px; width: 1400px; font-family: "Germania One", serif; font-size: 72px; line-height: 80px; letter-spacing: -0.8px; opacity: 0; }`, `
    ${seg(FOOT_B, 0, 2.4, 1.23, sec(dlg.t), 0)}
    ${seg(FOOT_B, 2.4, 4.7, eraseAt, sec(erase.t), 1)}
    ${seg(FOOT_B, 4.7, 6.6, scanAt, sec(scan.t), 2)}
    ${seg(FOOT_B, 6.6, 10.6, restoreAt, sec(restore.t), 3)}
    ${seg(FOOT_B, 13.6, d, certAt, sec(cert.t), 4)}
    <div id="pin" class="clip" data-start="10.6" data-duration="3.0" data-track-index="6">
      <div class="lab">AWS CLI · separate case · IDs masked</div>
      <div class="blk">
        <div class="cmd">$ aws dynamodb get-item --consistent-read</div>
        <div class="meta">Customers table · ${caseBTag.atUtc} UTC · Owner read, block removed</div>
        <div id="co" class="out">
          <div>"Item": found</div>
          <div>"restoredFrom": "${caseBTag.restoredFrom.snapshotId}"</div>
        </div>
      </div>
      <div id="cttl" class="ttl">Import succeeded. Verification failed.</div>
    </div>${cursorMarkup(d, 10)}${s1.html}${s2.html}${s3.html}`,
  `${cursorScript([
      { at: 1.23, x: dlg.x, y: dlg.y },
      { at: eraseAt, x: erase.x, y: erase.y },
      { at: scanAt, x: scan.x, y: scan.y },
      { at: restoreAt, x: restore.x, y: restore.y },
      { at: certAt, x: cert.x, y: cert.y },
    ])}
    ${s1.js}
    ${s2.js}
    ${s3.js}
    tl.to('#${s1.id}-0', { opacity: 0, duration: 0.2 }, 4.4);
    tl.to('#${s2.id}-0', { opacity: 0, duration: 0.2 }, 10.3);
    tl.to('#pin', { opacity: 1, duration: 0.3, ease: 'power2.out' }, 10.6);
    tl.to('#co', { opacity: 1, duration: 0.25 }, 11.4);
    tl.to('#cttl', { opacity: 1, duration: 0.3, ease: 'power2.out' }, 12.0);`);
  plan.control = { eraseResponseAt: r3(eraseAt + bLag(erase, bEraseCmd)), scanResponseAt: r3(scanAt + bLag(scan, bScanCmd)), restoreResponseAt: r3(restoreAt + bLag(restore, bRestoreCmd)) };
}

// 9. end: the app icon is carried from the header of the certificate to the end card.
{
  const id = 'end';
  const d = dur(id);
  const icon = readFileSync(join(videoDir, 'assets', 'icon.svg'), 'utf8').replace(/<svg /, '<svg id="ico" ');
  const url = 'd3gqz5mr2cdh01.cloudfront.net';
  const repo = 'github.com/fajaraji/afterimage-kiroween';
  scenes[id] = wrap(id, `
    #bg { position: absolute; inset: 0; background: #120e15; opacity: 0; }
    #ico { position: absolute; left: 0; top: 0; width: 34px; height: 33px; }
    .wm { position: absolute; left: 0; width: 1920px; text-align: center; top: 440px; font-family: "Germania One", serif; font-size: 96px; line-height: 104px; letter-spacing: -0.8px; color: #f5e9df; opacity: 0; }
    .cl { position: absolute; left: 0; width: 1920px; text-align: center; top: 560px; font-family: "Germania One", serif; font-size: 72px; line-height: 80px; letter-spacing: -0.8px; color: #f5e9df; opacity: 0; }
    .ur { position: absolute; left: 0; width: 1920px; text-align: center; font-size: 34px; line-height: 44px; font-weight: 600; color: #f5e9df; opacity: 0; }
    #u1 { top: 760px; } #u2 { top: 810px; }
    #kb { top: 890px; color: #f7a466; }`, `
    ${seg(FOOT, 0, 4.2, 0, 126.0, 0)}
    <div id="bg" class="clip" data-start="2.6" data-duration="${r3(d - 2.6)}" data-track-index="1"></div>
    <div id="icon" class="clip" data-start="0" data-duration="${d}" data-track-index="2">${icon}</div>
    <div id="wm" class="wm clip" data-start="4.4" data-duration="${r3(d - 4.4)}" data-track-index="3">Afterimage</div>
    <div id="cl" class="cl clip" data-start="7.4" data-duration="${r3(d - 7.4)}" data-track-index="4">Proof is<br>the last verified read</div>
    <div id="u1" class="ur clip" data-start="8.6" data-duration="${r3(d - 8.6)}" data-track-index="5">${url}</div>
    <div id="u2" class="ur clip" data-start="8.6" data-duration="${r3(d - 8.6)}" data-track-index="6">${repo}</div>
    <div id="kb" class="ur clip" data-start="9.4" data-duration="${r3(d - 9.4)}" data-track-index="7">Built with Kiro · fictional data only</div>`,
  `tl.set('#ico', { x: 266, y: 15, transformOrigin: '0px 0px' }, 0);
    tl.to('#bg', { opacity: 1, duration: 0.6, ease: 'power2.inOut' }, 2.6);
    tl.to('#ico', { x: 880, y: 210, scale: 4.7, duration: 1.6, ease: 'power2.inOut' }, 2.6);
    tl.to('#wm', { opacity: 1, duration: 0.3, ease: 'power2.out' }, 4.4);
    tl.to('#cl', { opacity: 1, duration: 0.3, ease: 'power2.out' }, 7.4);
    tl.to('#u1, #u2', { opacity: 1, duration: 0.3, ease: 'power2.out' }, 8.6);
    tl.to('#kb', { opacity: 1, duration: 0.3, ease: 'power2.out' }, 9.4);`);
}

// ---- Audio plan (absolute seconds) ----
const abs = (id, t) => r3(beat(id).start + t);
const audio = [];
let audioN = 0;
const addAudio = (kind, src, start, duration, { mediaStart = 0, volume = 1, fadeIn = 0, fadeOut = 0, lane } = {}) => {
  audioN += 1;
  audio.push({ id: `${kind}-${audioN}`, kind, src, start: r3(start), duration: r3(duration), mediaStart: r3(mediaStart), volume, fadeIn, fadeOut, lane });
};
// Voice: lane 10. The restore voice is split around the apparition.
for (const id of ['hook', 'erase', 'scan', 'aws-reads', 'certificate', 'kiro', 'control', 'end']) addAudio('voice', `assets/voice/${id}.wav`, abs(id, leadOf(id)), voiceSec(id), { lane: 10 });
const restoreWords = manifest.clips.find((c) => c.file === 'assets/voice/restore.wav').words;
const afterOutage = restoreWords.find((w) => w.word === 'The').start; // first "The" starts the second part
const outageEnd = restoreWords.find((w) => w.word === 'outage.').end;
addAudio('voice', 'assets/voice/restore.wav', abs('restore', VOICE_LEAD), outageEnd + 0.1, { lane: 10 });
addAudio('voice', 'assets/voice/restore.wav', abs('restore', plan.restore.stampVoiceAt), voiceSec('restore') - afterOutage, { mediaStart: afterOutage, lane: 10 });

// App sound at the logged response times (design.md "App sound"). The app pans scan reads; HyperFrames audio has no pan, so none here.
const sfxLane = (() => { let n = 0; return () => 12 + (n++ % 4); })();
addAudio('sfx', 'assets/audio/archive-drawer.mp3', abs('erase', plan.erase.responseAt), 1.55, { volume: 0.8, lane: sfxLane() });
[0, 0.25, 0.5, 0.75].forEach((o) => addAudio('sfx', 'assets/audio/index-read.mp3', abs('scan', plan.scan.responseAt + o), 0.65, { volume: 0.7, lane: sfxLane() }));
addAudio('sfx', 'assets/sfx/whoosh-a.wav', abs('aws-reads', 0), 1.2, { volume: 0.5, lane: sfxLane() });
addAudio('sfx', 'assets/sfx/key-ticks.wav', abs('aws-reads', 1.1), 2, { volume: 0.3, lane: sfxLane() });
addAudio('sfx', 'assets/sfx/key-ticks.wav', abs('aws-reads', 6.8), 2, { volume: 0.3, lane: sfxLane() });
addAudio('sfx', 'assets/sfx/whoosh-b.wav', abs('restore', -0.1), 1.2, { volume: 0.4, lane: sfxLane() });
const hingeAt = abs('restore', plan.restore.responseAt);
addAudio('sfx', 'assets/audio/vault-hinge.mp3', hingeAt, 1.58, { volume: 0.9, lane: sfxLane() });
addAudio('sfx', 'assets/audio/crypt-roar.mp3', r3(hingeAt + 1.78), 3.62, { volume: 1, lane: sfxLane() });

addAudio('sfx', 'assets/sfx/whoosh-b.wav', abs('kiro', -0.1), 1.2, { volume: 0.4, lane: sfxLane() });
addAudio('sfx', 'assets/sfx/whoosh-a.wav', abs('control', -0.1), 1.2, { volume: 0.4, lane: sfxLane() });
addAudio('sfx', 'assets/sfx/low-bell.wav', abs('end', 4.4), 4, { volume: 0.8, lane: sfxLane() }); // the one low bell, on the wordmark

// Bed: chapel.mp3 looped at 0.14. It ducks at the hinge, stays near silent through the apparition (+7.15 s), then recovers.
const BED = 22.56;
const BED_VOL = 0.14;
const total = Math.max(...script.beats.map((b) => b.end));
const bedSpans = [{ from: 0, to: hingeAt, fadeIn: 1, fadeOut: 0.24 }, { from: r3(hingeAt + 7.15), to: total, fadeIn: 1.2, fadeOut: 1 }];
let bedN = 0;
for (const span of bedSpans) {
  let t = span.from;
  while (t < span.to - 0.01) {
    const pos = r3(t % BED) >= r3(BED) - 0.005 ? 0 : t % BED;
    const len = Math.min(BED - pos, span.to - t);
    const first = t === span.from;
    const last = t + len >= span.to - 0.01;
    bedN += 1;
    addAudio('bed', 'assets/audio/chapel.mp3', t, len, { mediaStart: pos, volume: BED_VOL, fadeIn: first ? span.fadeIn : 0.05, fadeOut: last ? span.fadeOut : 0.05, lane: 11 });
    t = r3(t + len);
  }
}

const audioTags = audio
  .map((a) => `      <audio id="${a.id}" class="clip" src="${a.src}" data-start="${a.start}" data-duration="${a.duration}"${a.mediaStart ? ` data-media-start="${a.mediaStart}"` : ''} data-volume="${a.volume}"${a.fadeIn ? ` data-fade-in="${a.fadeIn}"` : ''}${a.fadeOut ? ` data-fade-out="${a.fadeOut}"` : ''} data-track-index="${a.lane}"></audio>`)
  .join('\n');

const hosts = script.beats.map((b) => b.id)
  .map((id) => `      <div id="${id}" class="clip" data-composition-id="${id}" data-composition-src="compositions/${id}.html" data-start="${beat(id).start}" data-duration="${dur(id)}" data-track-index="0" data-track-kind="graphics" data-width="1920" data-height="1080"></div>`)
  .join('\n');

const index = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1920, height=1080" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>${fontFaces}
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: #120e15; }
      #root { position: relative; width: 100%; height: 100%; background: #120e15; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${total}" data-width="1920" data-height="1080">
${hosts}
${audioTags}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
`;

mkdirSync(join(videoDir, 'compositions'), { recursive: true });
for (const [id, html] of Object.entries(scenes)) writeFileSync(join(videoDir, 'compositions', `${id}.html`), html);
writeFileSync(join(videoDir, 'index.html'), index);
console.log(`built ${Object.keys(scenes).length} scenes, ${audio.length} audio clips, total ${total}s`);
console.log('plan', JSON.stringify(plan));


