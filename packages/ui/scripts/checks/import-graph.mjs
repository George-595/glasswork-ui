// import-graph — a static import walker with no dependency. Ships in the kit
// (@apps/ui/checks/import-graph) so a repo's boundary checks share one tested tokenizer instead of
// copying it. The module checker (check-modules.mjs) is built on it.
//
//   scanSource(source)               every import and re-export of one file, with its line and names
//   resolveImport(root, from, spec)  where a specifier points
//   buildGraph(root, globs, opts)    { files, edges, externals, unresolved, opaque } for a tree
//
// What counts as an edge: `import 'x'`, `import … from 'x'`, `export … from 'x'`, `import('x')`,
// `require('x')` and the calls of a `createRequire(…)` function. Type-only imports and re-exports
// are edges too, marked `typeOnly` (a module fence counts them; a run-time check filters them out). Only
// `import type` and `export type` are erased by Node's type stripping; `import { type A }` still loads the module,
// so it is `inlineTypeOnly` and a run-time filter keeps it.
// `typeof import('x')` and `import('x').Thing` are types written in place, so they are `typeOnly`.
// Comments, strings, template literals and regular expression literals never produce edges.
//
// Not followed, on purpose: `import.meta.glob(...)` (Vite only), `module.require(...)`,
// `new URL('./x', import.meta.url)` and path joins. They are not imports.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';

const SOURCE = /\.(ts|tsx|mts|cts|jsx|mjs|cjs|js)$/;
const EXTS = ['.ts', '.tsx', '.mts', '.cts', '.jsx', '.mjs', '.cjs', '.js'];

/** The characters that end a run of plain code in the tokenizer: / ' " ` { } */
const PLAIN_STOP = new Set([47, 39, 34, 96, 123, 125]);

/** Every specifier of a named-import or named-export list is `type X`: the statement is erased. */
const allTypes = (list) => {
  const names = list
    .replace(/[{}]/g, '')
    .split(',')
    .map((n) => n.trim())
    .filter((n) => n !== '');
  return names.length > 0 && names.every((n) => /^type\s/.test(n));
};

/** Whether a `/` after `out` (the code so far) starts a regular expression and not a division: after one of
    `( , = : [ ! & | ? { } ;` or an operator (`=>`, `+ - * % < ~ ^`), at the start of a line, or after a keyword that takes an expression (`return`, `typeof`, `else`, `do`, `void`, `case`, `yield`, `await`, `in`, `of`, `new`, `delete`). A minimal rule, not a
    parser: after the `)` that closes an `if`, `while`, `for` or `with` head (`if (x) /re/.test(y)`), and after a `)` whose
    `(` cannot be found. Any other `)` is a division (`(a + b) / c`). */
function regexAllowed(out, tail) {
  // `tail` is the last 64 characters of `out`: reading `out[i]` of a long concatenated string is slow
  let i = tail.length - 1;
  while (i >= 0 && (tail[i] === ' ' || tail[i] === '\t' || tail[i] === '\r')) i--;
  if (i < 0 || tail[i] === '\n') return true;
  if ('(,=:[!&|?{};'.includes(tail[i])) return true;
  // `=>`, and the operators that take an operand on their right (`+ - * % < ~ ^`). A `++` or `--` before the
  // slash is a postfix operator, so it divides; a `<` right against the slash is a JSX closing tag.
  if (tail[i] === '>') return tail[i - 1] === '=';
  if (tail[i] === '+' || tail[i] === '-') return tail[i - 1] !== tail[i];
  if ('*%~^'.includes(tail[i])) return true;
  if (tail[i] === '<') return i !== tail.length - 1;
  if (tail[i] === ')') {
    // walk back to the matching `(` and read the word before it
    const at = out.length - (tail.length - i);
    let depth = 0;
    let j = at;
    for (; j >= 0; j--) {
      if (out[j] === ')') depth++;
      else if (out[j] === '(' && --depth === 0) break;
    }
    if (j < 0) return true; // unbalanced: the conservative reading, a regex (a false positive at worst)
    return /(?:^|[^\w$.])(?:if|while|for|with)\s*$/.test(out.slice(Math.max(0, j - 12), j));
  }
  // a keyword that is followed by an expression, as a whole word (not `undo`, not the property `x.delete`)
  return /(?:^|[^\w$.])(?:return|typeof|else|do|void|case|yield|await|in|of|new|delete)$/.test(
    tail.slice(Math.max(0, i - 10), i + 1),
  );
}

/**
 * The tokenizer. Comments removed (newlines kept, so line numbers hold), strings and template literals left
 * whole: a comment marker inside a string cannot hide the code after it. A regular expression literal is left
 * whole too (`regexAllowed` says where one can start), so a regex holding a slash and a star, or a double slash,
 * before an import cannot open a comment that hides it.
 *
 * Returns the code and every outermost string or template literal (`{ text, line }`, the line of its first
 * character, template `${}` text included), which the table check reads SQL from.
 */
export function tokenize(src) {
  let out = '';
  const literals = [];
  const ranges = []; // [start, end) in `out` of string text, regex literals, template text outside `${}` (where no import can be)
  const n = src.length;
  let lines = 0; // newlines in `out` so far
  let tail = '';
  const add = (s) => {
    out += s;
    tail = s.length >= 64 ? s.slice(-64) : (tail + s).slice(-64);
    for (let k = s.indexOf('\n'); k !== -1; k = s.indexOf('\n', k + 1)) lines++;
  };
  let litDepth = 0;
  /** Code from `i`; with `inExpr`, stops after the `}` that closes a template's `${`. Returns the next index. */
  function code(start, inExpr) {
    let i = start;
    let depth = 0;
    while (i < n) {
      const c = src[i];
      const d = src[i + 1];
      if (c === '/' && d === '/') {
        while (i < n && src[i] !== '\n') i++;
      } else if (c === '/' && d === '*') {
        const e = src.indexOf('*/', i + 2);
        const end = e === -1 ? n : e + 2;
        add(src.slice(i, end).replace(/[^\n]/g, ' '));
        i = end;
      } else if (c === '/' && regexAllowed(out, tail)) {
        // a regular expression literal: escapes, and a character class where `/` does not end it; flags follow
        let j = i + 1;
        let inClass = false;
        while (j < n && src[j] !== '\n') {
          if (src[j] === '\\') j += 2;
          else if (src[j] === '[') {
            inClass = true;
            j++;
          } else if (src[j] === ']') {
            inClass = false;
            j++;
          } else if (src[j] === '/' && !inClass) break;
          else j++;
        }
        if (src[j] === '/') {
          j++;
          while (j < n && /[a-z]/i.test(src[j])) j++;
          const startOut = out.length;
          add(src.slice(i, j));
          ranges.push([startOut, out.length]);
          i = j;
        } else {
          // not a regular expression after all (an unterminated line): read it as the division it is
          add(c);
          i++;
        }
      } else if (c === "'" || c === '"') {
        let j = i + 1;
        while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
        const startOut = out.length;
        const startLine = lines;
        add(src.slice(i, j + 1));
        ranges.push([startOut, out.length]);
        if (litDepth === 0) literals.push({ text: src.slice(i, j + 1), line: startLine + 1 });
        i = j + 1;
      } else if (c === '`') {
        const startOut = out.length;
        const startSrc = i;
        const startLine = lines;
        const slot = litDepth === 0 ? literals.length : -1;
        if (slot >= 0) literals.push({ text: '', line: startLine + 1 });
        litDepth++;
        add(c);
        i++;
        let seg = startOut;
        while (i < n && src[i] !== '`') {
          if (src[i] === '\\') {
            add(src.slice(i, i + 2));
            i += 2;
          } else if (src[i] === '$' && src[i + 1] === '{') {
            add('${');
            ranges.push([seg, out.length]);
            i = code(i + 2, true);
            seg = out.length;
          } else add(src[i++]);
        }
        add('`');
        ranges.push([seg, out.length]);
        i++;
        litDepth--;
        if (slot >= 0) literals[slot].text = src.slice(startSrc, i);
      } else if (c === '{') {
        depth++;
        add(c);
        i++;
      } else if (c === '}') {
        add(c);
        i++;
        if (inExpr && depth === 0) return i;
        depth--;
      } else {
        // a run of plain characters, appended at once
        let j = i + 1;
        while (j < n && !PLAIN_STOP.has(src.charCodeAt(j))) j++;
        add(src.slice(i, j));
        i = j;
      }
    }
    return i;
  }
  code(0, false);
  ranges.sort((a, b) => a[0] - b[0]);
  return { code: out, literals, ranges };
}

/** The source with comments removed (see `tokenize`). */
export const stripComments = (src) => tokenize(src).code;

/** One call's argument text: a literal string or a template with no `${}` is a specifier; anything else is not. */
function classifyArg(arg) {
  const q = /^(['"])([^'"\\]*)\1\s*(?:,[\s\S]*)?$/.exec(arg);
  if (q) return { spec: q[2] };
  const t = /^`([^`$\\]*)`\s*(?:,[\s\S]*)?$/.exec(arg);
  if (t) return { spec: t[1] };
  return { dynamic: arg };
}
const CALL_ARGS = '\\((?:[^()]|\\([^()]*\\))*\\)';

/** The names a clause brings in or out: `{ a as b, type c }` gives a and c; a default import gives `default`;
    a namespace or `export *` gives `*`. */
function namesOf(clause) {
  const out = [];
  const c = clause.trim();
  if (c === '') return out;
  const brace = /\{([^}]*)\}/.exec(c);
  const rest = brace ? c.replace(brace[0], ',') : c;
  for (const part of rest.split(',')) {
    const p = part.trim();
    if (p === '') continue;
    if (p.startsWith('*')) out.push('*');
    else out.push('default');
  }
  if (brace)
    for (const part of brace[1].split(',')) {
      const p = part
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)[0]
        .trim();
      if (p !== '') out.push(p);
    }
  return out;
}

/** A function from an index in `code` to its 1-based line (a binary search over the newline offsets). */
const lineIndex = (code) => {
  const nl = [];
  for (let i = code.indexOf('\n'); i !== -1; i = code.indexOf('\n', i + 1)) nl.push(i);
  return (index) => {
    let lo = 0;
    let hi = nl.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (nl[mid] < index) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
};

/**
 * What one source file loads, as written. Returns `{ edges, opaque }`:
 *   edges   `{ spec, typeOnly, inlineTypeOnly, dynamic, reexport, names, line }`, in source order. `dynamic` is true for
 *           `import()`, `require()` and `createRequire` calls; `reexport` for `export … from`; `names` are the
 *           imported or re-exported names (`default`, `*`, or the names written).
 *   opaque  calls whose argument is not a literal (or an interpolation-free template), which the walk cannot follow:
 *           `{ call: "import(p)", line }`.
 */
export function scanFile(source) {
  const { code, ranges } = tokenize(source);
  const lineAt = lineIndex(code);
  const inText = (index) => {
    let lo = 0;
    let hi = ranges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [a, b] = ranges[mid];
      if (index <= a) hi = mid - 1;
      else if (index >= b) lo = mid + 1;
      else return true;
    }
    return false;
  };
  const edges = [];
  const opaque = [];
  // a type written in place, erased at run time: `typeof import('./b')`, `import('./b').Thing`
  const isType = (what, index, end) =>
    what === 'import' &&
    (/\btypeof\s+$/.test(code.slice(Math.max(0, index - 16), index)) ||
      /^\s*\.\s*[A-Z]/.test(code.slice(end, end + 16)));
  const call = (arg, what, index, end = index) => {
    if (inText(index)) return;
    const r = classifyArg(arg.trim());
    const line = lineAt(index);
    if (r.spec !== undefined)
      edges.push({
        spec: r.spec,
        typeOnly: isType(what, index, end),
        inlineTypeOnly: false,
        dynamic: true,
        reexport: false,
        names: ['*'],
        line,
      });
    else opaque.push({ call: `${what}(${arg.trim()})`, line });
  };
  const all = (re, word) => (code.includes(word) ? code.matchAll(re) : []);
  for (const m of all(/\bimport\s*(['"])([^'"\n]+)\1/g, 'import')) {
    if (inText(m.index)) continue;
    edges.push({
      spec: m[2],
      typeOnly: false,
      inlineTypeOnly: false,
      dynamic: false,
      reexport: false,
      names: [],
      line: lineAt(m.index),
      at: m.index,
    });
  }
  for (const m of all(
    /\b(import|export)\s+(type\s+)?([\w$*{}\s,]*?)\s*\bfrom\s*(['"])([^'"\n]+)\4/g,
    'from',
  )) {
    if (inText(m.index)) continue;
    let clause = m[3].trim();
    let kw = Boolean(m[2]);
    // `import type from 'x'` is a default import that happens to be called `type`
    if (kw && clause === '') {
      kw = false;
      clause = 'type';
    }
    // `import type` / `export type` is erased. `import { type A }` is not: Node's type stripping keeps the
    // statement, so the module still loads (`inlineTypeOnly`: every specifier is `type`).
    let inlineTypeOnly = false;
    if (!kw) {
      if (m[1] === 'export') inlineTypeOnly = clause.startsWith('{') && allTypes(clause);
      else {
        const brace = /^[^{]*(\{[^}]*\})$/.exec(clause);
        inlineTypeOnly =
          (clause.startsWith('{') && allTypes(clause)) ||
          Boolean(brace && !/^[\w$]+\s*,/.test(clause) && allTypes(brace[1]));
      }
    }
    edges.push({
      spec: m[5],
      typeOnly: kw,
      inlineTypeOnly,
      dynamic: false,
      reexport: m[1] === 'export',
      names: namesOf(clause),
      line: lineAt(m.index),
      at: m.index,
    });
  }
  for (const m of all(/(?<![.\w$])import\s*\(\s*([^)]*?)\s*\)/g, 'import'))
    call(m[1], 'import', m.index, m.index + m[0].length);
  for (const m of all(/(?<![.\w$])require\s*\(\s*([^)]*?)\s*\)/g, 'require'))
    call(m[1], 'require', m.index);
  for (const m of all(
    new RegExp(`createRequire\\s*${CALL_ARGS}\\s*\\(\\s*([^)]*?)\\s*\\)`, 'g'),
    'createRequire',
  ))
    call(m[1], 'createRequire()', m.index);
  for (const m of all(/([\w$]+)\s*=\s*createRequire\s*\(/g, 'createRequire')) {
    const name = m[1].replace(/\$/g, '\\$');
    for (const c of code.matchAll(new RegExp(`(?<![.\\w$])${name}\\s*\\(\\s*([^)]*?)\\s*\\)`, 'g')))
      call(c[1], m[1], c.index);
  }
  edges.sort((a, b) => a.line - b.line || (a.at ?? 0) - (b.at ?? 0));
  return { edges: edges.map(({ at: _at, ...e }) => e), opaque };
}

/** Every edge of a source text: `{ spec, typeOnly, dynamic, reexport, names, line }[]` (see `scanFile`). */
export const scanSource = (source) => scanFile(source).edges;

/** The specifiers only, `import type` / `export type` edges left out (what the file loads at run time:
    `import { type A }` still loads its module). */
export const importsOf = (source) =>
  scanSource(source)
    .filter((e) => !e.typeOnly)
    .map((e) => e.spec);

// ---------------------------------------------------------------------------------------------
// Globs

/** `a/{b,c}/d` to `a/b/d`, `a/c/d` (nested braces too). */
export function expandBraces(pattern) {
  const open = pattern.indexOf('{');
  if (open === -1) return [pattern];
  let depth = 0;
  let close = -1;
  for (let i = open; i < pattern.length; i++) {
    if (pattern[i] === '{') depth++;
    else if (pattern[i] === '}' && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close === -1) return [pattern];
  const parts = [];
  let d = 0;
  let from = open + 1;
  for (let i = open + 1; i < close; i++) {
    if (pattern[i] === '{') d++;
    else if (pattern[i] === '}') d--;
    else if (pattern[i] === ',' && d === 0) {
      parts.push(pattern.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(pattern.slice(from, close));
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  return parts.flatMap((p) => expandBraces(`${head}${p}${tail}`));
}

/** One brace-free pattern to a regex: `**` crosses folders, `*` does not. */
export function globRegex(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (c === '*') re += '[^/]*';
    else if (c === '[' && pattern.indexOf(']', i + 2) !== -1) {
      const close = pattern.indexOf(']', i + 2);
      re += `[${pattern
        .slice(i + 1, close)
        .replace(/^!/, '^')
        .replace(/\\/g, '\\\\')}]`;
      i = close;
    } else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** A glob (braces allowed) to a test function over repo-relative posix paths. */
export function globMatcher(glob) {
  const res = expandBraces(glob).map(globRegex);
  return (path) => res.some((re) => re.test(path));
}

/** Every file under `root` (posix, relative), skipping node_modules, dist and dot folders. */
export function listFiles(root, dir = '') {
  const out = [];
  const visit = (rel) => {
    let entries;
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) visit(r);
      else if (e.isFile()) out.push(r);
    }
  };
  visit(dir);
  return out.sort();
}

/** Repo-relative (posix) files matching a glob (braces allowed). */
export function expandGlob(root, glob, files = listFiles(root)) {
  const match = globMatcher(glob);
  return files.filter(match);
}

// ---------------------------------------------------------------------------------------------
// Resolution

const isFile = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
const toRel = (root, abs) => relative(root, abs).split(sep).join('/');

/** A path to a repo-relative file: `{ rel, source }`, or null when nothing is there.
    `./x.js` may name `./x.ts` (the ESM style); `.mjs` to `.mts`, `.cjs` to `.cts`, `.jsx` to `.tsx`. */
function resolveFile(root, base) {
  const clean = base.replace(/[?#].*$/, '');
  const candidates = [clean];
  const swap = { '.js': ['.ts', '.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'], '.jsx': ['.tsx'] };
  for (const [from, tos] of Object.entries(swap))
    if (clean.endsWith(from))
      for (const to of tos) candidates.push(clean.slice(0, -from.length) + to);
  for (const ext of EXTS) candidates.push(clean + ext);
  for (const ext of EXTS) candidates.push(join(clean, `index${ext}`));
  for (const c of candidates) if (isFile(c)) return { rel: toRel(root, c), source: SOURCE.test(c) };
  return null;
}

/**
 * Where a specifier points. `from` is the importing file, relative to `root`. `aliases` maps a specifier prefix
 * to a folder relative to `root` (`{ '~/': 'src/' }`).
 *   { kind: 'file', file }   a source file (relative to root)
 *   { kind: 'asset' }        a file that holds no code (a stylesheet, JSON, an image)
 *   { kind: 'builtin' }      a Node built-in
 *   { kind: 'external' }     a package
 *   { kind: 'unresolved' }   a relative or alias specifier with nothing behind it
 */
export function resolveImport(root, from, spec, aliases = {}) {
  let base;
  if (spec.startsWith('.')) base = resolve(root, dirname(from), spec);
  else {
    const prefix = Object.keys(aliases).find((a) => spec.startsWith(a));
    if (prefix !== undefined) base = resolve(root, aliases[prefix], spec.slice(prefix.length));
    else if (spec.startsWith('node:') || builtinModules.includes(spec.split('/')[0]))
      return { kind: 'builtin' };
    else return { kind: 'external' };
  }
  const r = resolveFile(root, base);
  if (r === null) return { kind: 'unresolved' };
  return r.source ? { kind: 'file', file: r.rel } : { kind: 'asset' };
}

/**
 * The import graph of the files matching `globs` (relative to `root`).
 *   files       the matched files, sorted
 *   edges       `{ from, to, spec, typeOnly, dynamic, reexport, names, line }` between those files
 *   externals   `{ from, spec, typeOnly, line }` for packages (not Node built-ins)
 *   unresolved  `{ from, spec, line }` relative or alias specifiers with no file behind them
 *   opaque      `{ from, call, line }` calls the walk cannot follow
 * An edge to a source file outside `globs` is dropped.
 */
export function buildGraph(root, globs, { aliases = {}, files: listed } = {}) {
  const all = listed ?? listFiles(root);
  const matchers = globs.map(globMatcher);
  const files = all.filter((f) => SOURCE.test(f) && matchers.some((m) => m(f))).sort();
  const set = new Set(files);
  const edges = [];
  const externals = [];
  const unresolved = [];
  const opaque = [];
  for (const from of files) {
    let scan;
    try {
      scan = scanFile(readFileSync(join(root, from), 'utf8'));
    } catch {
      continue;
    }
    for (const o of scan.opaque) opaque.push({ from, ...o });
    for (const e of scan.edges) {
      const r = resolveImport(root, from, e.spec, aliases);
      if (r.kind === 'file') {
        if (set.has(r.file)) edges.push({ from, to: r.file, ...e });
      } else if (r.kind === 'external')
        externals.push({ from, spec: e.spec, typeOnly: e.typeOnly, line: e.line });
      else if (r.kind === 'unresolved') unresolved.push({ from, spec: e.spec, line: e.line });
    }
  }
  return { files, edges, externals, unresolved, opaque };
}

/** posix join that keeps a leading `./` out. */
export const joinPosix = (...parts) =>
  posix.normalize(parts.filter((p) => p !== '').join('/')).replace(/^\.\//, '');

export { existsSync };
