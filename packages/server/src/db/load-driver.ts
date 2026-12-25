import { DbConfigError } from './errors.ts';

/** Loads the package that talks to a database. An app installs only the one it uses, so a missing
    one is the first mistake a new app makes: say what to type instead of Node's own error. */
export async function loadDriver<T>(
  database: string,
  name: string,
  load: () => Promise<T>,
): Promise<T> {
  try {
    return await load();
  } catch (err) {
    const { code, message } = err as { code?: unknown; message?: unknown };
    const missing = code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND';
    // a package missing further down is a different fault, so the name has to match
    if (missing && String(message).includes(`'${name}'`))
      throw new DbConfigError(
        `${database} needs the "${name}" package, which is not installed. Run: npm install ${name}`,
      );
    throw err;
  }
}
