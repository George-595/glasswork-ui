// rule-guard — the parts every check-rules shares: a shrink-only baseline and the rule-reach
// checks. Ships in the kit (@apps/ui/checks/rule-guard) since 1.0.58, so every app imports one
// copy instead of mirroring the file (George, 20 Dec 2026, after Warp's factory components).
//
// Why (George, 17 Dec 2026, from a state-of-the-art audit he compared us with):
//   - A new rule can go on today even when old code breaks it: the breaks it finds are listed in
//     scripts/check-rules.baseline.json, and that list may only shrink (Betterer, Notion). A new
//     break is fixed, never listed.
//   - A rule that reaches no files looks switched on and guards nothing. Every check-rules rule and
//     every oxlint override must match at least one file, or the check fails.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, matchesGlob, relative, sep } from 'node:path';

/** Files under root/dir (repo-relative, '/' separated), skipping node_modules, dist and dot folders. */
export function* walk(root, dir) {
  let names;
  try {
    names = readdirSync(join(root, dir));
  } catch {
    return;
  }
  for (const n of names) {
    if (n === 'node_modules' || n === 'dist' || n.startsWith('.')) continue;
    const rel = dir ? `${dir}/${n}` : n;
    if (statSync(join(root, rel)).isDirectory()) yield* walk(root, rel);
    else yield rel.split(sep).join('/');
  }
}

// ---------------------------------------------------------------------------------------------
// Baseline: { "<rule id>": { "<file>": <allowed count> } }. Counted per file, not per line, so
// moving code inside a file does not churn it.

const BASELINE = 'scripts/check-rules.baseline.json';

export function readBaseline(root) {
  const path = join(root, BASELINE);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
}

function countsOf(found) {
  const counts = {};
  for (const f of found) {
    counts[f.rule] ??= {};
    counts[f.rule][f.file] = (counts[f.rule][f.file] ?? 0) + 1;
  }
  return counts;
}

/**
 * Splits findings into `fresh` (more than the baseline allows: these fail) and `stale` (the
 * baseline allows more than is left: these fail too, until `--shrink` records the lower count,
 * so a fixed break cannot quietly come back).
 */
export function applyBaseline(found, baseline) {
  const counts = countsOf(found);
  const fresh = found.filter((f) => counts[f.rule][f.file] > (baseline[f.rule]?.[f.file] ?? 0));
  const stale = [];
  for (const [rule, files] of Object.entries(baseline)) {
    for (const [file, allowed] of Object.entries(files)) {
      const now = counts[rule]?.[file] ?? 0;
      if (now < allowed) stale.push({ rule, file, allowed, now });
    }
  }
  return { fresh, stale };
}

/** The baseline with every count lowered to what is left. Never raises a count or adds an entry. */
export function shrunk(found, baseline) {
  const counts = countsOf(found);
  const out = {};
  for (const [rule, files] of Object.entries(baseline)) {
    for (const [file, allowed] of Object.entries(files)) {
      const now = Math.min(allowed, counts[rule]?.[file] ?? 0);
      if (now === 0) continue;
      out[rule] ??= {};
      out[rule][file] = now;
    }
  }
  return out;
}

export function writeBaseline(root, baseline) {
  const sorted = {};
  for (const rule of Object.keys(baseline).sort()) {
    sorted[rule] = {};
    for (const file of Object.keys(baseline[rule]).sort())
      sorted[rule][file] = baseline[rule][file];
  }
  writeFileSync(join(root, BASELINE), `${JSON.stringify(sorted, null, 2)}\n`);
}

/**
 * Entries that grew against the committed copy (git HEAD): a new rule id, a new file or a higher
 * count. Shrink-only means these fail. Returns [] when git or a committed copy is missing (the
 * first commit of the file is its starting point).
 */
/** The committed baseline to compare against: where this branch left main
 *  (`git merge-base origin/main HEAD`), so a raise committed on the branch still fails; HEAD when
 *  there is no origin/main. While the file is new on the branch it has no committed copy there,
 *  and what the branch lands is the starting point. */
export function baselineRefs(root) {
  try {
    const base = execFileSync('git', ['merge-base', 'origin/main', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (base) return [base];
  } catch {
    // no origin/main (a fresh repo): HEAD
  }
  return ['HEAD'];
}

/** Entries the baseline allows above a committed copy (see baselineRefs). A ref without the
 *  file is skipped. */
export function grownSinceHead(root, baseline, refs = baselineRefs(root)) {
  const grown = [];
  const seen = new Set();
  for (const ref of refs) {
    let before;
    try {
      before = JSON.parse(
        execFileSync('git', ['show', `${ref}:${BASELINE}`], {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      );
    } catch {
      continue;
    }
    for (const [rule, files] of Object.entries(baseline)) {
      for (const [file, allowed] of Object.entries(files)) {
        const was = before[rule]?.[file] ?? 0;
        const key = `${rule}\0${file}`;
        if (allowed > was && !seen.has(key)) {
          seen.add(key);
          grown.push({ rule, file, was, allowed });
        }
      }
    }
  }
  return grown;
}

// ---------------------------------------------------------------------------------------------
// Rule reach

/** Rule ids whose dirs and file filters select no file at all. */
export function unreachedRules(root, rules, eligible) {
  return rules
    .filter((rule) => !rule.dirs.some((d) => some(walk(root, d), (f) => eligible(rule, f))))
    .map((r) => r.id);
}

function some(gen, pred) {
  for (const x of gen) if (pred(x)) return true;
  return false;
}

// .oxlintrc.json is JSON with // comments (none of ours sit inside a string) and maybe trailing commas.
const readJsonc = (path) =>
  JSON.parse(
    readFileSync(path, 'utf8')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,(\s*[}\]])/g, '$1'),
  );

/**
 * For each oxlint config (repo-relative path), the overrides whose `files` globs match no file
 * under the config's folder. ignorePatterns are honoured, so an override aimed only at ignored
 * files counts as unreached.
 */
export function unreachedOverrides(root, configs) {
  const out = [];
  for (const config of configs) {
    const path = join(root, config);
    if (!existsSync(path)) {
      out.push({ config, files: ['(config file missing)'] });
      continue;
    }
    const base = relative(root, join(path, '..')).split(sep).join('/');
    const c = readJsonc(path);
    const ignored = (f) =>
      (c.ignorePatterns ?? []).some((g) => matchesGlob(f, g) || matchesGlob(f, `${g}/**`));
    const files = [...walk(root, base)]
      .map((f) => (base ? f.slice(base.length + 1) : f))
      .filter((f) => !ignored(f));
    for (const o of c.overrides ?? []) {
      if (!o.files.some((g) => files.some((f) => matchesGlob(f, g))))
        out.push({ config, files: o.files });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The command line every check-rules shares.

/**
 * Runs the rules with the baseline and the reach checks; exits 1 on any failure.
 * `found` is a list of { file, line, rule, why }.
 */
export function runCli({
  root,
  rules,
  found,
  eligible,
  oxlintConfigs = [],
  argv = process.argv.slice(2),
}) {
  const { code, out } = guard({ root, rules, found, eligible, oxlintConfigs, argv });
  (code ? console.error : console.log)(out.join('\n'));
  if (code) process.exit(code);
}

/** runCli without the console and the exit, so tests can drive it: { code, out }. */
export function guard({ root, rules, found, eligible, oxlintConfigs = [], argv = [] }) {
  const baseline = readBaseline(root);
  if (argv.includes('--shrink')) {
    writeBaseline(root, shrunk(found, baseline));
    const { fresh } = applyBaseline(found, baseline);
    if (fresh.length)
      return {
        code: 1,
        out: [
          ...fresh.map((f) => `${f.file}:${f.line} ${f.rule}: ${f.why}`),
          `check-rules: ${BASELINE} shrunk, but ${fresh.length} new finding(s) are not in it and never will be: fix them`,
        ],
      };
    return { code: 0, out: [`check-rules: ${BASELINE} shrunk to what is left`] };
  }
  const problems = [];
  const { fresh, stale } = applyBaseline(found, baseline);
  for (const f of fresh) problems.push(`${f.file}:${f.line} ${f.rule}: ${f.why}`);
  for (const s of stale)
    problems.push(
      `${BASELINE}: ${s.rule} allows ${s.allowed} in ${s.file}, ${s.now} left. Good: run \`node scripts/check-rules.mjs --shrink\` to lock it in.`,
    );
  for (const g of grownSinceHead(root, baseline))
    problems.push(
      `${BASELINE}: ${g.rule} in ${g.file} grew from ${g.was} to ${g.allowed}. The baseline only shrinks: fix the new break instead of listing it.`,
    );
  for (const id of unreachedRules(root, rules, eligible))
    problems.push(
      `check-rules: rule ${id} reaches no files. Point its dirs at real code or delete it.`,
    );
  for (const o of unreachedOverrides(root, oxlintConfigs))
    problems.push(
      `${o.config}: the override for ${JSON.stringify(o.files)} matches no file, so its rules guard nothing. Fix the globs or delete it.`,
    );
  if (problems.length)
    return { code: 1, out: [...problems, `check-rules: ${problems.length} problem(s)`] };
  const listed = Object.values(baseline).reduce(
    (n, files) => n + Object.values(files).reduce((a, b) => a + b, 0),
    0,
  );
  return {
    code: 0,
    out: [
      `check-rules: ${rules.length} rules, ${oxlintConfigs.length} oxlint config(s) reached; no new findings${listed ? ` (${listed} listed in the baseline, shrinking)` : ''}`,
    ],
  };
}
