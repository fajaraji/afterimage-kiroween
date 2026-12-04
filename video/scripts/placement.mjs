// Spec 10 task 10: where each narration word lands in the full cut. Shared by build-scenes.mjs and make-srt.mjs.
// The voice starts VOICE_LEAD seconds into its beat. The restore line is split: the second part is
// placed so that "The import alone proves nothing" lands after the return stamp.
export const VOICE_LEAD = 0.3;
export const RESTORE_STAMP_VOICE_AT = 10.6;
// Beats 6 to 9 hold the voice back until the picture reaches the thing the words name.
export const VOICE_LEADS = { certificate: 3.0, kiro: 2.0, control: 2.9, end: 5.0 };
export const leadOf = (id) => VOICE_LEADS[id] ?? VOICE_LEAD;

const core = (w) => w.replace(/[^A-Za-z0-9'’-]/g, '').toLowerCase();
const trail = (w) => (/[.,:;!?]+$/.exec(w) || [''])[0];

// Maps the words of one narration line onto the voice tokens (the voice text was respelled with the
// pronunciation hints, so one script word can span several tokens).
export function alignBeat(beat, clip) {
  const words = beat.narration.split(/\s+/);
  const hints = (beat.pronunciation || []).map((h) => ({ n: h.word.split(/\s+/).map(core), say: h.say.split(/\s+/).length }));
  const out = [];
  let t = 0;
  for (let i = 0; i < words.length; ) {
    let span = 1;
    let tokens = 1;
    for (const h of hints) {
      if (h.n.every((c, k) => core(words[i + k] ?? '') === c) && t + h.say <= clip.words.length) {
        // Accept a hint only when the voice text really was respelled (the token differs from the script word).
        if (core(clip.words[t].word) !== core(words[i])) { span = h.n.length; tokens = h.say; break; }
      }
    }
    const first = clip.words[t];
    const last = clip.words[t + tokens - 1];
    if (!first || !last) throw new Error(`${beat.id}: voice has fewer tokens than the narration`);
    out.push({ text: words.slice(i, i + span).join(' '), start: first.start, end: last.end });
    t += tokens;
    i += span;
  }
  if (t !== clip.words.length) throw new Error(`${beat.id}: ${t} aligned tokens, voice has ${clip.words.length}`);
  return out;
}

// Absolute word times in the cut, for every beat that has a voice clip.
export function placeWords(script, manifest) {
  const placed = [];
  for (const beat of script.beats) {
    const clip = manifest.clips.find((c) => c.file === `assets/voice/${beat.id}.wav`);
    if (!clip) continue;
    const words = alignBeat(beat, clip);
    let afterOutage = -1;
    if (beat.id === 'restore') afterOutage = words.findIndex((w) => /outage/i.test(w.text)) + 1;
    words.forEach((w, i) => {
      const offset = beat.id === 'restore' && i >= afterOutage
        ? beat.start + RESTORE_STAMP_VOICE_AT - words[afterOutage].start
        : beat.start + leadOf(beat.id);
      placed.push({ beat: beat.id, text: w.text, start: Math.round((w.start + offset) * 1000) / 1000, end: Math.round((w.end + offset) * 1000) / 1000 });
    });
  }
  return placed;
}
export { trail };

