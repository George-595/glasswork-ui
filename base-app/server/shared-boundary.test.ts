/* shared/ is the wire contract and must stay type-only: no imports, and no
   runtime export (no const, function, class or enum) that would pull code
   across the client/server line. The one import allowed is a type import from the generated
   ./contract.gen.ts (api.ts aliases its action replies to `ActionOutput<…>`), which itself
   imports nothing. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = join(import.meta.dirname, '..', 'shared');
/** The only import a shared file may have: types, from the generated contract. */
const ALLOWED_IMPORT = /^\s*import\s+type\s+\{[^}]+\}\s+from\s+'\.\/contract\.gen\.ts';?[ \t]*$/gm;
const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

describe('shared/ is type-only', () => {
  it('has files to check', () => expect(files.length).toBeGreaterThan(0));
  for (const f of files) {
    const src = readFileSync(join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    it(`${f} imports nothing but types from ./contract.gen.ts`, () =>
      expect(src.replace(ALLOWED_IMPORT, '')).not.toMatch(/^\s*import\s/m));
    it(`${f} exports only types`, () => {
      expect(src).not.toMatch(/^\s*export\s+(const|let|var|function|class|enum|default|async)\b/m);
      expect(src).not.toMatch(/^\s*export\s*\{/m);
    });
  }
  it('contract.gen.ts imports nothing at all', () => {
    const src = readFileSync(join(dir, 'contract.gen.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/^\s*import\s/m);
  });
  it('refuses any other import', () => {
    const ok = "import type { ActionOutput } from './contract.gen.ts';\n";
    expect(ok.replace(ALLOWED_IMPORT, '').trim()).toBe('');
    for (const bad of [
      "import { ActionOutput } from './contract.gen.ts';\n",
      "import type { A } from './other.ts';\n",
      "import type { A } from '../server/x.ts';\n",
    ])
      expect(bad.replace(ALLOWED_IMPORT, '')).toMatch(/import/);
  });
});
