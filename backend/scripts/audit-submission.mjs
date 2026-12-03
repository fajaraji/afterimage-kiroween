// Kiroween Costume Contest submission audit (spec 05 task 4, REPORT-5 and REPORT-6).
// Run from backend/: `npm run audit:submission`.
//
// Statuses:
//   PASS     the script checked it locally and it holds.
//   FAIL     the script checked it locally and it does not hold.
//   UNKNOWN  the script cannot check it locally (hosted URLs, repo visibility, the video).
//            A person must confirm it. UNKNOWN is never a pass.
// The script reads files and runs read-only git commands. It makes no network or AWS call.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const backend = resolve(import.meta.dirname, '..');
// The Kiroween rules keep .kiro/ and LICENSE at the repository root, one level above backend/.
const repo = resolve(backend, '..');
const at = (p) => resolve(repo, p);
const read = (p) => (existsSync(at(p)) ? readFileSync(at(p), 'utf8') : '');
const list = (p) => (existsSync(at(p)) ? readdirSync(at(p)) : []);
const git = (...args) => {
  try {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
};

const results = [];
const check = (req, name, status, detail = '') => results.push({ req, name, status, detail });
const passOrFail = (ok) => (ok ? 'PASS' : 'FAIL');

// What Kiro artifacts actually exist in the root .kiro/.
const specs = list('.kiro/specs').filter((d) => statSync(at(`.kiro/specs/${d}`)).isDirectory());
const steering = list('.kiro/steering').filter((f) => f.endsWith('.md')).map((f) => basename(f, '.md'));
const hooks = list('.kiro/hooks').filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json'));

// ---------- REPORT-5: repository contents ----------

const license = read('LICENSE');
const osi = /^(MIT License|Apache License|BSD \d-Clause|Mozilla Public License|GNU (Affero |Lesser )?General Public License|ISC License)/m;
check('REPORT-5', 'Open source LICENSE at repository root', passOrFail(osi.test(license)),
  license ? license.split('\n')[0].trim() : 'LICENSE not found');

const incomplete = specs.filter((d) => !['requirements.md', 'design.md', 'tasks.md'].every((f) => existsSync(at(`.kiro/specs/${d}/${f}`))));
check('REPORT-5', 'Root .kiro/ has specs, steering and hooks', passOrFail(specs.length > 0 && steering.length > 0 && hooks.length > 0 && incomplete.length === 0),
  `specs: ${specs.join(', ') || 'none'}; steering: ${steering.length}; hooks: ${hooks.join(', ') || 'none'}` +
    (incomplete.length ? `; specs missing requirements/design/tasks: ${incomplete.join(', ')}` : ''));

const tracked = git('ls-files', '.kiro');
if (tracked === null) {
  check('REPORT-5', 'Root .kiro/ is committed to git', 'UNKNOWN', 'git is not available');
} else {
  const ignoredKiro = git('check-ignore', '.kiro', '.kiro/specs', '.kiro/steering', '.kiro/hooks');
  const untracked = (git('ls-files', '--others', '--exclude-standard', '.kiro') ?? '').split('\n').filter(Boolean);
  const problems = [];
  if (ignoredKiro && ignoredKiro.trim()) problems.push(`ignored by .gitignore: ${ignoredKiro.trim().split('\n').join(', ')}`);
  if (untracked.length) problems.push(`not yet committed: ${untracked.join(', ')}`);
  check('REPORT-5', 'Root .kiro/ is committed to git and not ignored', passOrFail(problems.length === 0 && tracked.trim().length > 0),
    problems.join('; ') || `${tracked.trim().split('\n').length} tracked files`);
}

check('REPORT-5', 'README at repository root and in backend/', passOrFail(existsSync(at('README.md')) && existsSync(at('backend/README.md'))));

// Honest Kiro write-up: a dedicated document, or a "Kiro" section in the root README.
const writeupFiles = ['backend/docs/KIRO-USAGE.md', 'docs/KIRO-USAGE.md', 'KIRO-USAGE.md'];
const writeupFile = writeupFiles.find((f) => existsSync(at(f)));
const readmeSection = read('README.md').split(/^(?=##+ )/m).find((s) => /^##+ [^\n]*\bKiro\b/.test(s)) ?? '';
const writeup = writeupFile ? read(writeupFile) : readmeSection;
if (!writeup) {
  check('REPORT-5', 'Kiro write-up of the specs, steering and hooks actually used', 'FAIL',
    `none found (looked for ${writeupFiles.join(', ')} and a "Kiro" heading in README.md)`);
} else {
  const unnamed = [...specs, ...steering, ...hooks].filter((n) => !writeup.includes(n));
  const named = [...writeup.matchAll(/\.kiro\/(specs|steering|hooks)\/([\w.-]+)/g)];
  const missing = named.filter(([, dir, n]) => !existsSync(at(`.kiro/${dir}/${n}`)) && !existsSync(at(`.kiro/${dir}/${n}.md`)) && !existsSync(at(`.kiro/${dir}/${n}.json`)));
  const problems = [];
  if (unnamed.length) problems.push(`does not name: ${unnamed.join(', ')}`);
  if (missing.length) problems.push(`names artifacts that do not exist: ${missing.map((m) => m[0]).join(', ')}`);
  check('REPORT-5', 'Kiro write-up names each spec, steering file and hook present, and nothing absent', passOrFail(problems.length === 0),
    `${writeupFile ?? 'README.md section'}${problems.length ? `: ${problems.join('; ')}` : ''}`);
}

const buildLog = read('backend/docs/BUILD_LOG.md');
const entries = (buildLog.match(/^### /gm) ?? []).length;
check('REPORT-5', 'BUILD_LOG.md has recorded Kiro session entries', passOrFail(entries > 0), `${entries} "###" entries`);
const template = /\|\s*TODO\s*\|\s*TODO\s*\|/.test(buildLog) || /This is a template, not proof/.test(buildLog);
check('REPORT-5', 'BUILD_LOG.md has no leftover template row or template disclaimer', passOrFail(!template),
  template ? 'the "| TODO | TODO |" row or "This is a template" line is still present' : '');

const evidence = list('backend/docs/evidence').filter((f) => f.endsWith('.json'));
check('REPORT-5', 'Sanitized evidence file for the recorded run (backend/docs/evidence/*.json)', passOrFail(evidence.length > 0),
  evidence.join(', ') || 'none (spec 05 task 3)');

// Costume Contest is the only category (ADR-0007). A Frankenstein mention is allowed only where it
// states the plan was removed or superseded. backend/CHANGELOG.md is dated history and is skipped.
const scanned = (git('ls-files', '--cached', '--others', '--exclude-standard') ?? '').split('\n')
  .filter((f) => /^(\.kiro\/|backend\/|docs\/|app\/|components\/|lib\/|README\.md$)/.test(f))
  .filter((f) => /\.(md|json|mjs|ts|tsx|txt|ya?ml)$/.test(f))
  .filter((f) => !/package-lock\.json$|node_modules\//.test(f))
  .filter((f) => f !== 'backend/CHANGELOG.md' && f !== 'backend/scripts/audit-submission.mjs');
const leftovers = [];
for (const f of scanned) {
  read(f).split('\n').forEach((line, i) => {
    if (/frankenstein/i.test(line) && !/\b(removed|superseded|earlier|must not|no longer)\b/i.test(line)) leftovers.push(`${f}:${i + 1}`);
  });
}
check('REPORT-5', 'No leftover Frankenstein category references (Costume Contest only)', passOrFail(leftovers.length === 0),
  leftovers.length ? `${leftovers.length} lines: ${leftovers.join(', ')}` : `${scanned.length} files scanned; backend/CHANGELOG.md skipped as history`);

const remote = (git('remote', 'get-url', 'origin') ?? '').trim();
check('REPORT-5', 'Repository is public on GitHub', 'UNKNOWN', `origin: ${remote || 'none'}; visibility needs a manual check`);

const videoLinks = [...new Set([read('README.md'), read('backend/docs/HACKATHON.md'), read('backend/docs/DEMO.md')]
  .join('\n').match(/https:\/\/(www\.)?(youtube\.com|youtu\.be)\/[^\s)>\]]+/g) ?? [])];
check('REPORT-5', 'Public demo video under 3:00 with the Connected label', 'UNKNOWN',
  `${videoLinks.length ? `link found: ${videoLinks.join(', ')}` : 'no video link in README.md, HACKATHON.md or DEMO.md'}; duration and content need a manual check`);

// ---------- REPORT-6: public build ----------

const gateway = read('lib/gateway.ts');
const workspace = read('components/Workspace.tsx');
const certificate = read('components/Evidence.tsx');
check('REPORT-6', 'Default build needs no private setup (Demo mode when no API base is set)',
  passOrFail(/export const demoMode = !base;/.test(gateway) && /process\.env\.NEXT_PUBLIC_AFTERIMAGE_API_BASE/.test(gateway)),
  'source check of lib/gateway.ts');
const label = /import \{[^}]*\bdemoMode\b[^}]*\} from '\.\.\/lib\/gateway'/.test(workspace) && /demoMode \? 'Demo' : 'Connected'/.test(workspace);
check('REPORT-6', 'Frontend shows the mode: "Demo" or "Connected" in the header, "Simulated evidence" on the certificate',
  passOrFail(label && /Simulated evidence/.test(certificate) && /Connected workspace/.test(certificate)),
  'source check of components/Workspace.tsx and components/Evidence.tsx, not a rendered page');

const paidClaim = /\b(requires?|needs?|must have)\b[^.\n]{0,40}\b(paid|subscription|credit card|api key|log ?in|sign[- ]?in|account)\b/i;
const readmeClaims = read('README.md').split('\n').map((l, i) => [l, i + 1]).filter(([l]) => paidClaim.test(l)).map(([, n]) => `README.md:${n}`);
check('REPORT-6', 'Root README does not tell judges they need payment, an account or a key', passOrFail(readmeClaims.length === 0),
  readmeClaims.join(', '));

const site = (read('README.md').match(/https:\/\/[a-z0-9]+\.cloudfront\.net[^\s)]*/) ?? [''])[0];
check('REPORT-6', 'Public build opens without paid access, in Connected mode', 'UNKNOWN',
  `${site ? `README links ${site}` : 'no public build link in README.md'}; reachability needs a manual check in a fresh browser`);
check('REPORT-6', 'Erase, scan and restore verified end to end against the deployed AWS stack', 'UNKNOWN',
  'not checkable locally; see backend/docs/BUILD_LOG.md for recorded runs');

// ---------- Report ----------

for (const { req, name, status, detail } of results) {
  console.log(`[${status.padEnd(7)}] ${req} ${name}${detail ? `\n           ${detail}` : ''}`);
}
const count = (s) => results.filter((r) => r.status === s).length;
console.log(`\n${count('PASS')} PASS, ${count('FAIL')} FAIL, ${count('UNKNOWN')} UNKNOWN.`);
console.log('PASS covers only what this script read locally. UNKNOWN items need a person to confirm them before submission.');
process.exitCode = count('FAIL') > 0 ? 1 : 0;
