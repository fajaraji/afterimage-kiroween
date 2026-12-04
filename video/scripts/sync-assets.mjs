// Copies the app's fonts, licenses, sounds and icon into video/assets/ (gitignored).
// Read-only on the frontend files. Run from anywhere: node video/scripts/sync-assets.mjs
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const videoDir = resolve(here, "..");
const repoRoot = resolve(videoDir, "..");
const assets = join(videoDir, "assets");

const dmSans = join(repoRoot, "node_modules", "@fontsource", "dm-sans", "files");
const germania = join(repoRoot, "node_modules", "@fontsource", "germania-one", "files");

const jobs = [
  ...[400, 500, 600, 700].map((w) => [join(dmSans, `dm-sans-latin-${w}-normal.woff2`), "fonts"]),
  [join(germania, "germania-one-latin-400-normal.woff2"), "fonts"],
  ...["DM-Sans.txt", "Germania-One.txt", "Freedoom.txt", "Cemetery-audio.txt", "Lucide.txt"].map((f) => [
    join(repoRoot, "public", "licenses", f),
    "licenses",
  ]),
  ...["chapel", "archive-drawer", "index-read", "vault-hinge", "crypt-roar"].map((n) => [
    join(repoRoot, "public", "audio", `${n}.mp3`),
    "audio",
  ]),
  [join(repoRoot, "app", "icon.svg"), "."],
];

let failed = false;
for (const [src, sub] of jobs) {
  if (!existsSync(src)) {
    console.error(`missing source: ${src}`);
    failed = true;
    continue;
  }
  const dir = join(assets, sub);
  mkdirSync(dir, { recursive: true });
  copyFileSync(src, join(dir, src.split(/[\\/]/).pop()));
}
if (failed) {
  console.error("sync failed: run `npm.cmd install` at the repository root if fonts are missing.");
  process.exit(1);
}
console.log(`synced ${jobs.length} files into video/assets/`);
