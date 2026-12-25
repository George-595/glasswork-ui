#!/usr/bin/env node
// release-notes — every version says what changed, in words a stranger can use.
//
//   node scripts/release-notes.mjs           # the check (npm run check, and every npm build)
//   node scripts/release-notes.mjs --print   # this version's notes, for its GitHub release
//
// CHANGELOG.md is the one place notes are written. The check fails when the version in the packages
// has no section at the top, when that section says nothing, or when the public notes name
// something only the author knows: another app, a person, a pull request, a job's code.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Names that mean nothing to a stranger, or are none of their business. */
export const PRIVATE =
  /\bGeorge\b(?! Allan|-595)|\/(?:home|Users)\/\w+|Furniture ?Friends|Home ?OS|home-os|Chevy|george-?595\.dev|glass(?:yard|work)-templates/;

const INSIDE = [
  [PRIVATE, 'a private name'],
  [/(?:^|[\s(])#[1-9]\d{0,4}\b|\/pull\/\d+|\b(?:PR|GH)[ -]#?\d+/, 'a pull request number'],
  [/\([GJKMPSTW]\d{1,2}\)|\bjob [A-Z]\d/i, "a job's code"],
  [/\bapps? of ours\b|\b(?:our|my) own apps?\b|\bour apps\b/i, "the author's own apps"],
  [/(?<![:\w.+-])[\w.+-]+@(?![\w.-]*example\.)[\w-]+\.[a-z]{2,}/i, 'an email address'],
  [/\b(?:claude\.ai\/code|session_\w{16,}|cmsg_\w{16,})/, 'a link into a private workspace'],
];

/** The notes of one version: the text under its heading. */
export function notesFor(changelog, version) {
  const parts = changelog.split(/^## /m).slice(1);
  const found = parts.find((part) => part.split('\n', 1)[0].trim() === version);
  return found?.slice(found.indexOf('\n')).trim();
}

export function problems(changelog, version) {
  const out = [];
  const [, newest] = /^## (\S+)/m.exec(changelog) ?? [];
  const notes = notesFor(changelog, version);
  if (notes === undefined) out.push(`no section for ${version}: add "## ${version}" at the top`);
  else if (notes.length < 40) out.push(`the section for ${version} says almost nothing`);
  else if (newest !== version)
    out.push(`${version} is not the first section (${newest} is): newest goes first`);
  changelog.split('\n').forEach((line, i) => {
    for (const [pattern, what] of INSIDE)
      if (pattern.test(line)) out.push(`line ${i + 1} has ${what}: ${line.trim()}`);
  });
  return out;
}

function current() {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'packages/ui/package.json'), 'utf8'));
  return { version, changelog: readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8') };
}

/** Stops whatever is releasing when the notes are not ready. */
export function requireNotes() {
  const { version, changelog } = current();
  const found = problems(changelog, version);
  if (!found.length) return;
  console.error(`release-notes: CHANGELOG.md is not ready for ${version}.`);
  for (const line of found) console.error(`  ${line}`);
  console.error('Write it for someone who installs the package and knows nothing about this repo.');
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  requireNotes();
  const { version, changelog } = current();
  console.log(
    process.argv.includes('--print')
      ? notesFor(changelog, version)
      : `release-notes: ${version} is described, and nothing private is in the public notes.`,
  );
}
