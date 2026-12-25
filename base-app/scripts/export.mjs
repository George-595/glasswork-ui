// export — copy this app out of the workspace into a folder that builds on its own.
//
//   npm run export -- <dest>          # from base-app; <dest> must be new or empty
//
// <dest> gets this folder (minus node_modules, dist, .env and local databases),
// every package in packages/ (@glassyard/ui, @glassyard/colors, @glassyard/server) copied to
// <dest>/vendor/<name> (package.json's "workspaces": ["vendor/*"] makes them workspaces
// there, so the exact "@glassyard/*" pins resolve to them),
// a .dockerignore, and the Dockerfile rewritten for a build
// context of <dest> instead of apps/. Then, in <dest>:
//
//   npm install && npm run verify && npm run build
//
// The first install writes <dest>/package-lock.json under the 7-day quarantine
// in .npmrc; commit it. README.md ("Take it to another repo") has the steps.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const apps = join(app, '..');
const arg = process.argv[2];
if (!arg) {
  console.error('usage: npm run export -- <dest>');
  process.exit(2);
}
const dest = resolve(arg);
const fail = (msg) => {
  console.error(`export: ${msg}`);
  process.exit(2);
};
if (!existsSync(join(apps, 'packages/ui/package.json')) || !existsSync(join(apps, '.dockerignore')))
  fail(`${apps} is not the workspace root (no packages/ui); run export from base-app.`);
// Read from the folder, so a package added later is exported without anyone remembering to
const packages = readdirSync(join(apps, 'packages')).filter((name) =>
  existsSync(join(apps, 'packages', name, 'package.json')),
);
if (existsSync(dest)) {
  if (!statSync(dest).isDirectory()) fail(`${dest} is a file; pick a new folder.`);
  if (readdirSync(dest).length > 0) fail(`${dest} is not empty; pick a new folder.`);
}
// outside apps/, symlinks resolved: the nearest existing ancestor of dest is what counts
let probe = dest;
while (!existsSync(probe)) probe = dirname(probe);
const rel = relative(realpathSync(apps), join(realpathSync(probe), relative(probe, dest)));
if (rel === '' || !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)))
  fail(`${dest} is inside apps/; export to a folder outside it.`);

// package-lock.json too: the copy's first `npm install` writes its own
const SKIP = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.a11y',
  '.data',
  '.env',
  '.vercel',
  'package-lock.json',
]);
// Nobody's own data leaves with the code: uploads (data/), databases and their -wal and -shm files
const keep = (src) => {
  if (src === join(app, 'data')) return false;
  const name = basename(src);
  if (SKIP.has(name)) return false;
  if (name.startsWith('.env.') && name !== '.env.example') return false;
  return !/\.(sqlite3?|db)($|-)|\.tsbuildinfo$/.test(name);
};

// .dockerignore: apps/'s, which ignores the same things in the same context shape
const ignore = readFileSync(join(apps, '.dockerignore'), 'utf8')
  .replace(/^# Build context.*$/m, '# Build context for Dockerfile (the context is this folder).')
  .replace(/^portfolio\n/m, '');

// Dockerfile: the build context is the app's own folder, not apps/
let docker = readFileSync(join(app, 'Dockerfile'), 'utf8');
const swap = (from, to, times) => {
  const n = docker.split(from).length - 1;
  if (n !== times) {
    fail(
      `Dockerfile has ${n} of ${JSON.stringify(from)}, expected ${times}. Change the swap in scripts/export.mjs to match it.`,
    );
  }
  docker = docker.replaceAll(from, to);
};
swap(
  '# Build context is apps/ (the npm workspace root), so the lockfile, .npmrc and\n# the shared packages are all visible. From apps/:\n#   docker build -f base-app/Dockerfile -t base-app .\n#   docker run -p 8787:8787 --env-file base-app/.env base-app\n',
  '# Build context is this folder (exported from the glassyard base-app, with\n# the @glassyard/* packages in vendor/). Run `npm install` once first so package-lock.json\n# exists. From this folder:\n#   docker build -t base-app .\n#   docker run -p 8787:8787 --env-file .env base-app\n',
  1,
);
for (const name of packages)
  swap(
    `COPY packages/${name}/package.json packages/${name}/\n`,
    `COPY vendor/${name}/package.json vendor/${name}/\n`,
    2,
  );
swap('COPY base-app/package.json base-app/\n', '', 2);
swap('RUN npm run build -w @glassyard/base-app\n', 'RUN npm run build\n', 1);
swap('COPY --from=build /app/base-app/', 'COPY --from=build /app/', 5);
swap(' ./base-app/', ' ./', 5);
swap('WORKDIR /app/base-app\n', '', 1);
// the export keeps the shared packages in vendor/, and the app sits at /app, not /app/base-app
for (const name of ['colors', 'server'])
  swap(
    `COPY --from=build /app/packages/${name}/src ./packages/${name}/src\n`,
    `COPY --from=build /app/vendor/${name}/src ./vendor/${name}/src\n`,
    1,
  );
swap(
  'COPY --from=build /app/packages/ui/scripts/checks ./packages/ui/scripts/checks\n',
  'COPY --from=build /app/vendor/ui/scripts/checks ./vendor/ui/scripts/checks\n',
  1,
);
swap('RUN node ../node_modules/', 'RUN node node_modules/', 1);
swap('filtered by apps/.dockerignore', 'filtered by .dockerignore', 1);
swap('/app/base-app/data/uploads', '/app/data/uploads', 1);
// Everything above can fail, so nothing is written until here
mkdirSync(dest, { recursive: true });
cpSync(app, dest, { recursive: true, filter: keep });
for (const name of packages)
  cpSync(join(apps, 'packages', name), join(dest, 'vendor', name), {
    recursive: true,
    filter: keep,
  });
writeFileSync(join(dest, '.dockerignore'), ignore);
writeFileSync(join(dest, 'Dockerfile'), docker);

console.log(
  `Exported base-app to ${dest} (with the @glassyard/* packages in vendor/). Next, in ${dest}:`,
);
console.log('  npm install && npm run verify && npm run build');
