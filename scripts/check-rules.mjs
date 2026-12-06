// check-rules: the old ENGINEERING.md rules that a search can prove, as one check.
// Each rule says what it guards and why, so the message is the documentation.
// Usage: node scripts/check-rules.mjs [root]   (exits 1 on any finding)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE = /\.(ts|tsx|mjs|js)$/;
const STYLE = /\.(css|ts|tsx)$/;

/** Remove comments and keep line numbers, so a rule never fires on its own explanation. */
export function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

export const RULES = [
  {
    id: 'lint-disable-reason',
    why: 'a lint exception says why (after "--" or in the comment line above it), or the design changes instead',
    dirs: ['packages', 'base-app/src', 'base-app/server', 'base-app/shared', 'base-app/lib'],
    files: CODE,
    comments: true,
    test: (line, prev) =>
      /(oxlint|eslint)-disable/.test(line) &&
      !/--\s*\S/.test(line) &&
      !/^\s*(\/\/|\/?\*)/.test(prev),
  },
  {
    id: 'sound-only-through-playSound',
    why: 'sound plays through the kit engine (packages/ui/src/sound): no Audio element, no second AudioContext',
    dirs: ['packages/ui/src', 'base-app/src'],
    skip: (f) => f.startsWith('packages/ui/src/sound/'),
    files: CODE,
    test: (line) => /new\s+Audio\s*\(|new\s+(webkit)?AudioContext\b/.test(line),
  },
  {
    id: 'env-read-once',
    why: 'process.env is read only in server/config/env.ts (and the CLI entry); everything else is passed values',
    dirs: ['base-app/server'],
    skip: (f) => f === 'base-app/server/config/env.ts' || f.startsWith('base-app/server/cli/'),
    files: CODE,
    test: (line) => /process\.env\b/.test(line),
  },
  {
    id: 'portable-ids',
    why: 'ids are UUIDv7 from newId() in VARCHAR(36): no SERIAL or AUTO_INCREMENT',
    dirs: ['base-app/server/infra/db/migrations'],
    files: CODE,
    test: (line) => /\b(SERIAL|AUTO_INCREMENT|AUTOINCREMENT)\b/i.test(line),
  },
  {
    id: 'no-is-has-columns',
    why: 'boolean columns are named for the state (archived, verified), never is_/has_',
    dirs: ['base-app/server/infra/db/migrations'],
    files: CODE,
    test: (line) => /\b(is|has)_[a-z_]+\b/.test(line),
  },
  {
    id: 'no-returning',
    why: 'MySQL has no RETURNING: write, then read back by id',
    dirs: ['base-app/server/repositories', 'base-app/server/services'],
    files: CODE,
    test: (line) => /\bRETURNING\b/.test(line),
  },
  {
    id: 'skin-is-css',
    why: 'pages never branch on the skin: skin differences are CSS variants in the kit',
    dirs: ['base-app/src/pages', 'base-app/src/app'],
    files: CODE,
    test: (line) => /\buseDocumentSkin\b/.test(line),
  },
  {
    id: 'type-tokens-are-shorthands',
    why: 'type tokens are font shorthands: use the text utility, never font-size: var(--t-*)',
    dirs: ['packages/ui/src', 'base-app/src'],
    files: STYLE,
    test: (line) => /font-size:\s*var\(--t-|text-\[var\(--t-/.test(line),
  },
  {
    id: 'fixtures-are-seeded',
    why: 'fixtures are seeded and anchored to FAKE_NOW: no Date.now() or Math.random()',
    dirs: ['base-app/fixtures'],
    files: CODE,
    test: (line) => /\bDate\.now\(|\bMath\.random\(/.test(line),
  },
  {
    id: 'shared-is-types-only',
    why: 'base-app/shared is imported by client and server: types only, no values',
    dirs: ['base-app/shared'],
    files: /\.ts$/,
    test: (line) => /^\s*export\s+(const|let|var|function|class|default|enum)\b/.test(line),
  },
];

function* walk(root, dir) {
  let names;
  try {
    names = readdirSync(join(root, dir));
  } catch {
    return;
  }
  for (const n of names) {
    if (n === 'node_modules' || n === 'dist' || n.startsWith('.')) continue;
    const rel = `${dir}/${n}`;
    if (statSync(join(root, rel)).isDirectory()) yield* walk(root, rel);
    else yield rel;
  }
}

const isTest = (f) => /\.test\.|\/tests?\/|\/test-[^/]*$/.test(f);

/** Every rule finding under root, as "file:line rule-id: why". */
export function findings(root) {
  const out = [];
  for (const rule of RULES) {
    for (const dir of rule.dirs) {
      for (const f of walk(root, dir)) {
        const file = f.split(sep).join('/');
        if (!rule.files.test(file) || isTest(file) || rule.skip?.(file)) continue;
        const src = readFileSync(join(root, file), 'utf8');
        const lines = (rule.comments ? src : stripComments(src)).split('\n');
        lines.forEach((line, i) => {
          if (rule.test(line, lines[i - 1] ?? ''))
            out.push(`${file}:${i + 1} ${rule.id}: ${rule.why}`);
        });
      }
    }
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? join(fileURLToPath(import.meta.url), '..', '..');
  const bad = findings(root);
  if (bad.length) {
    console.error(bad.join('\n'));
    console.error(`check-rules: ${bad.length} finding(s)`);
    process.exit(1);
  }
  console.log(`check-rules: ${RULES.length} rules, no findings`);
}
