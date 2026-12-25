// check-rules: the old ENGINEERING.md rules that a search can prove, as one check.
// Each rule says what it guards and why, so the message is the documentation.
// Usage: node scripts/check-rules.mjs [root]   (exits 1 on any finding)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli, walk } from '@glassyard/ui/checks/rule-guard';

const CODE = /\.(ts|tsx|mjs|js)$/;
const STYLE = /\.(css|ts|tsx)$/;

/** Remove comments and keep line numbers, so a rule never fires on its own explanation. */
export function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

/** A SQL statement opening a string or a line of a template literal (keywords are upper case by convention). */
export const SQL = new RegExp(
  [
    '(^|[`\'"(])\\s*(',
    'SELECT\\s|INSERT\\s+(OR\\s+(IGNORE|REPLACE)\\s+)?INTO\\b|REPLACE\\s+INTO\\b',
    '|UPDATE\\s+([A-Za-z_"`.]+|\\$\\{[^}]+\\})(\\s+SET\\b|\\s*$)|DELETE\\s+FROM\\s+[\\w"`$]',
    '|CREATE\\s+(UNIQUE\\s+)?(TABLE|INDEX)\\b|ALTER\\s+TABLE\\b|DROP\\s+(TABLE|INDEX)\\b',
    '|PRAGMA\\s+\\w|VACUUM\\b|(BEGIN(\\s+IMMEDIATE)?|COMMIT|ROLLBACK)\\s*[`\'";]',
    '|WITH\\s+[a-z_]+\\s+AS\\s*\\(',
    '|select\\s+(\\*|[\\w.]+(\\s*,\\s*[\\w.]+)*)\\s+from\\s+\\w|insert\\s+into\\s+\\w|delete\\s+from\\s+\\w|update\\s+\\w+\\s+set\\s',
    ')',
  ].join(''),
);
/** Where SQL may live. */
export const DATA_LAYER =
  /\/(repositories|infra\/db|db|migrations)\/|(^|\/)(migrations|sql|([a-z]+-)?store|([a-z]+-)?repository|([a-z]+-)?repositories)\.(ts|mjs|js)$|^packages\/server\/src\/platform\//;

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
    dirs: ['base-app/server/repositories', 'base-app/server/services', 'packages/server/src'],
    files: CODE,
    test: (line) => /\bRETURNING\b/.test(line),
  },
  {
    id: 'sql-in-data-layer',
    why: "SQL lives in the data layer only (repositories/, db/, migrations, *store.ts, *repository.ts, the package's platform/ repositories): move this query into a repository method and call that",
    dirs: ['base-app/server', 'packages/server/src'],
    skip: (f) => DATA_LAYER.test(f) || f.startsWith('base-app/server/cli/'),
    files: /\.(ts|mjs|js)$/,
    test: (line) => SQL.test(line),
  },
  {
    id: 'no-deleted-doc-citations',
    why: 'ENGINEERING.md was deleted on 6 Dec 2026 (it is in git history): say the rule in the sentence instead of citing it',
    dirs: ['packages'],
    comments: true,
    files: /\.(ts|tsx|mjs|js|css|md)$/,
    test: (line) => /\bENGINEERING(\.md)?\b/.test(line),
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
    id: 'exits-are-transitions',
    why: 'a keyframe exit starts from its first frame, so a panel closed while opening jumps fully open first: use transition-* with data-starting-style / data-ending-style values (see sheet.tsx)',
    dirs: ['packages/ui/src', 'base-app/src'],
    files: CODE,
    // a toast is not reopened, and its swipe-out follows the finger
    skip: (f) => f === 'packages/ui/src/components/toast.tsx',
    test: (line) => /data-(ending-style|closed):(\S+:)?animate-(?!none)/.test(line),
  },
  {
    id: 'fixtures-are-seeded',
    why: 'fixtures are seeded and anchored to FAKE_NOW: no Date.now() or Math.random()',
    dirs: ['base-app/fixtures'],
    files: CODE,
    test: (line) => /\bDate\.now\(|\bMath\.random\(/.test(line),
  },
  {
    id: 'actions-through-the-typed-client',
    why: 'every action is called through the typed client (`api.*` in src/core/api/endpoints.ts, or `actions.call`), so its path, method, input and reply come from the one contract: no apiGet/apiPost/apiPut/apiPatch/apiDelete to an action path outside src/core/api/',
    dirs: ['base-app/src'],
    skip: (f) => f.startsWith('base-app/src/core/api/'),
    files: CODE,
    test: (line) => /\bapi(Get|Post|Put|Patch|Delete|PutFile|PostStream)\b/.test(line),
  },
  {
    id: 'shared-is-types-only',
    why: 'base-app/shared is imported by client and server: types only, no values',
    dirs: ['base-app/shared'],
    files: /\.ts$/,
    test: (line) => /^\s*export\s+(const|let|var|function|class|default|enum)\b/.test(line),
  },
];

const isTest = (f) => /\.test\.|\/tests?\/|\/test-[^/]*$/.test(f);

/** Whether a rule looks at this file at all (the rule-reach check uses it too). */
export const eligible = (rule, file) =>
  rule.files.test(file) && !isTest(file) && !rule.skip?.(file);

/** Every rule finding under root, as { file, line, rule, why }. */
export function findAll(root) {
  const out = [];
  for (const rule of RULES) {
    for (const dir of rule.dirs) {
      for (const file of walk(root, dir)) {
        if (!eligible(rule, file)) continue;
        const src = readFileSync(join(root, file), 'utf8');
        const lines = (rule.comments ? src : stripComments(src)).split('\n');
        lines.forEach((line, i) => {
          if (rule.test(line, lines[i - 1] ?? ''))
            out.push({ file, line: i + 1, rule: rule.id, why: rule.why });
        });
      }
    }
  }
  return out;
}

/** Every rule finding under root, as "file:line rule-id: why" (the baseline is not applied). */
export const findings = (root) =>
  findAll(root).map((f) => `${f.file}:${f.line} ${f.rule}: ${f.why}`);

/** The oxlint configs whose overrides must each reach a file. */
export const OXLINT_CONFIGS = ['.oxlintrc.json', 'base-app/.oxlintrc.json'];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root =
    process.argv.find((a, i) => i > 1 && !a.startsWith('--')) ??
    join(fileURLToPath(import.meta.url), '..', '..');
  runCli({ root, rules: RULES, found: findAll(root), eligible, oxlintConfigs: OXLINT_CONFIGS });
}
