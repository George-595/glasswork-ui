#!/usr/bin/env node
// check-kit-versions — a kit release moves every version line together, or the check fails.
//
// The packages ship as one release, so these must all name the same version:
//   packages/ui, packages/colors and packages/server "version", packages/ui's dependency on
//   @apps/colors, base-app's pins on all three, and the same lines in package-lock.json.
// Found by the agent-text ablation (6 Dec 2026): 6 of 18 agent-made releases left one of these
// behind (the ui -> colors dependency, or base-app pins without the lockfile), and nothing caught it.
//
//   node scripts/check-kit-versions.mjs [root]
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/** Every version line a release must move, as [where, value]. */
export function versionLines(root) {
  const ui = readJson(join(root, 'packages/ui/package.json'));
  const colors = readJson(join(root, 'packages/colors/package.json'));
  const server = readJson(join(root, 'packages/server/package.json'));
  const app = readJson(join(root, 'base-app/package.json'));
  const lock = readJson(join(root, 'package-lock.json')).packages ?? {};
  return [
    ['packages/colors version', colors.version],
    ['packages/ui version', ui.version],
    ['packages/server version', server.version],
    ['packages/ui -> @apps/colors', ui.dependencies?.['@apps/colors']],
    ['base-app -> @apps/ui', app.dependencies?.['@apps/ui']],
    ['base-app -> @apps/colors', app.dependencies?.['@apps/colors']],
    ['base-app -> @apps/server', app.dependencies?.['@apps/server']],
    ['package-lock packages/colors', lock['packages/colors']?.version],
    ['package-lock packages/ui', lock['packages/ui']?.version],
    ['package-lock packages/server', lock['packages/server']?.version],
    [
      'package-lock packages/ui -> @apps/colors',
      lock['packages/ui']?.dependencies?.['@apps/colors'],
    ],
    ['package-lock base-app -> @apps/ui', lock['base-app']?.dependencies?.['@apps/ui']],
    ['package-lock base-app -> @apps/colors', lock['base-app']?.dependencies?.['@apps/colors']],
    ['package-lock base-app -> @apps/server', lock['base-app']?.dependencies?.['@apps/server']],
  ];
}

/** The lines that disagree with packages/ui's version. */
export function mismatches(lines) {
  const want = lines.find(([k]) => k === 'packages/ui version')?.[1];
  return lines
    .filter(([, v]) => typeof want !== 'string' || v !== want)
    .map(([k, v]) => `${k} is ${v ?? 'missing'}, want ${want}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  const bad = mismatches(versionLines(root));
  if (bad.length) {
    console.error('kit-versions: FAILED. A kit release raises every line together:');
    for (const b of bad) console.error(`  ${b}`);
    console.error('Fix the lines, then `npm install` so package-lock.json agrees.');
    process.exit(1);
  }
  console.log('kit-versions: every version line agrees');
}
