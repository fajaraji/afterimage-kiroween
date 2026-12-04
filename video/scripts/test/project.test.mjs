// Task 1 checks: gitignore coverage, synced assets, and no TypeScript under video/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const videoDir = resolve(here, "..", "..");
const assetsDir = join(videoDir, "assets");

function isIgnored(relPath) {
  try {
    execFileSync("git", ["check-ignore", "-q", "--no-index", relPath], { cwd: videoDir, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("video/.gitignore covers footage, stills, voice, effects, copied assets, renders, cache and media", () => {
  const samples = [
    "assets/footage/take-01.mp4",
    "assets/stills/ledger.png",
    "assets/voice/line-01.wav",
    "assets/sfx/whoosh-1.wav",
    "assets/audio/chapel.mp3",
    "assets/fonts/germania-one-latin-400-normal.woff2",
    "assets/licenses/Freedoom.txt",
    "assets/icon.svg",
    "renders/final.mp4",
    ".hyperframes/artifacts/snapshots/a.png",
    ".media/cache.bin",
  ];
  const missing = samples.filter((p) => !isIgnored(p));
  assert.deepEqual(missing, []);
});

test("generated data and sources are not ignored", () => {
  for (const p of ["assets/run-data.js", "assets/audio-manifest.json", "scripts/sync-assets.mjs", "index.html", "CAPTURE.md"]) {
    assert.equal(isIgnored(p), false, `${p} must stay tracked`);
  }
});

test("sync-assets copies fonts, licenses, sounds and the icon", () => {
  execFileSync(process.execPath, [join(videoDir, "scripts", "sync-assets.mjs")], { stdio: "pipe" });
  const expected = [
    "fonts/dm-sans-latin-400-normal.woff2",
    "fonts/dm-sans-latin-500-normal.woff2",
    "fonts/dm-sans-latin-600-normal.woff2",
    "fonts/dm-sans-latin-700-normal.woff2",
    "fonts/germania-one-latin-400-normal.woff2",
    "licenses/DM-Sans.txt",
    "licenses/Germania-One.txt",
    "licenses/Freedoom.txt",
    "licenses/Cemetery-audio.txt",
    "audio/chapel.mp3",
    "audio/archive-drawer.mp3",
    "audio/index-read.mp3",
    "audio/vault-hinge.mp3",
    "audio/crypt-roar.mp3",
    "icon.svg",
  ];
  for (const rel of expected) {
    const file = join(assetsDir, rel);
    assert.ok(existsSync(file), `${rel} missing after sync`);
    assert.ok(statSync(file).size > 0, `${rel} is empty`);
  }
});

test("no .ts file exists under video/", () => {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".hyperframes") continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx|mts|cts)$/.test(name)) found.push(full);
    }
  };
  walk(videoDir);
  assert.deepEqual(found, []);
});
