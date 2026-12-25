// glassyard-checks.json: what one repo adds to the kit's checks. It sits in the folder the check
// runs from, or in the repo root one folder up when the check runs inside an app folder (that
// parent is used only when it is a workspace root: a package.json with "workspaces"). Optional:
//
//   {
//     "colours": { "allow": [{ "path": "(^|/)public/profile/[^/]+\\.svg$", "why": "finished artwork" }] },
//     "pages": { "pageDirs": ["core/home"] }
//   }
//
// colours.allow   files the colour check skips, each with its reason. The regex is tried on the
//                 path from the config file's folder and on the path from the folder the check
//                 runs in, so one entry works from the repo root and from the app folder.
// pages.pageDirs  folders under the app's src checked as pages, beside pages/ and app/
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

export const CONFIG = 'glassyard-checks.json';

const isWorkspaceRoot = (dir) => {
  try {
    return Boolean(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).workspaces);
  } catch {
    return false;
  }
};

export function findConfig(root) {
  if (existsSync(join(root, CONFIG))) return join(root, CONFIG);
  const parent = join(root, '..');
  return isWorkspaceRoot(parent) && existsSync(join(parent, CONFIG))
    ? join(parent, CONFIG)
    : undefined;
}

export function readConfig(root) {
  const file = findConfig(root);
  const fail = (why) => {
    throw new Error(`${file ?? CONFIG}: ${why}`);
  };
  let raw = {};
  if (file) {
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      fail(`not valid JSON (${err.message})`);
    }
  }
  const base = file ? dirname(file) : root;
  const allow = (raw.colours?.allow ?? []).map((a) => {
    if (typeof a?.path !== 'string' || !a.why)
      fail('every colours.allow entry needs a path and a why');
    let re;
    try {
      re = new RegExp(a.path);
    } catch (err) {
      fail(`colours.allow path ${JSON.stringify(a.path)} is not a valid regex (${err.message})`);
    }
    // rel is relative to the folder the check runs in; also try it from the config's folder
    const test = (rel) =>
      re.test(rel) || re.test(relative(base, join(root, rel)).split(sep).join('/'));
    return { path: { test }, why: a.why };
  });
  const pageDirs = raw.pages?.pageDirs ?? [];
  if (!Array.isArray(pageDirs) || pageDirs.some((d) => typeof d !== 'string'))
    fail('pages.pageDirs must be a list of folders');
  return { colours: { allow }, pages: { pageDirs }, file };
}
