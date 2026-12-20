// glasswork-checks.json: what one repo adds to the kit's checks, beside its package.json (or one
// folder up, so an app folder inside a repo finds the repo's file). Everything is optional:
//
//   {
//     "colours": { "allow": [{ "path": "(^|/)public/profile/[^/]+\\.svg$", "why": "finished artwork" }] },
//     "pages": { "pageDirs": ["core/home"] }
//   }
//
// colours.allow   files the colour check skips, each with its reason (a regex on the repo path)
// pages.pageDirs  folders under the app's src checked as pages, beside pages/ and app/
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const CONFIG = 'glasswork-checks.json';

export function readConfig(root) {
  const file = [join(root, CONFIG), join(root, '..', CONFIG)].find((f) => existsSync(f));
  const raw = file ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const allow = (raw.colours?.allow ?? []).map((a) => {
    if (typeof a?.path !== 'string' || !a.why)
      throw new Error(`${CONFIG}: every colours.allow entry needs a path and a why`);
    return { path: new RegExp(a.path), why: a.why };
  });
  const pageDirs = raw.pages?.pageDirs ?? [];
  if (!Array.isArray(pageDirs) || pageDirs.some((d) => typeof d !== 'string'))
    throw new Error(`${CONFIG}: pages.pageDirs must be a list of folders`);
  return { colours: { allow }, pages: { pageDirs }, file };
}
