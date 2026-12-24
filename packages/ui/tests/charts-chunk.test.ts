/* Every app bundles src/charts/ with the chart library as one file, about 76 kB gzip, fetched only
   by a page that draws a chart. A static import of anything in that folder from another folder puts
   the whole file on every page that uses the importer (1.0.72 did: Home grew by 95 kB in Furniture
   Friends). So other folders reach it with a dynamic import, and a piece that is not a chart
   lives elsewhere. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const STATIC = /^(?:import|export)\s(?!type\b)[^;]*?\sfrom\s+'(?:\.\.?\/)+charts\/[^']+'/gm;

it('no folder outside charts/ imports it statically', () => {
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
    (f) => /\.tsx?$/.test(f) && !f.startsWith('charts/') && f !== 'index.ts',
  );
  expect(files.length).toBeGreaterThan(200);
  const found = files.flatMap((f) =>
    [...readFileSync(join(SRC, f), 'utf8').matchAll(STATIC)].map((m) => `${f}: ${m[0]}`),
  );
  expect(found).toEqual([]);
});
