import { describe, expect, it } from 'vitest';
import { DbConfigError } from './errors.ts';
import { loadDriver } from './load-driver.ts';

const failing =
  (message: string, code = 'ERR_MODULE_NOT_FOUND') =>
  () =>
    Promise.reject(Object.assign(new Error(message), { code }));

describe('loadDriver', () => {
  it('hands back what was loaded', async () => {
    expect(await loadDriver('Postgres', 'pg', async () => 'driver')).toBe('driver');
  });

  it('names the command to run when the package is not installed', async () => {
    const err = await loadDriver(
      'Postgres',
      'pg',
      failing("Cannot find package 'pg' imported from /app/node_modules/x.js"),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DbConfigError);
    expect((err as Error).message).toBe(
      'Postgres needs the "pg" package, which is not installed. Run: npm install pg',
    );
  });

  it('leaves any other failure as it is', async () => {
    const deeper = failing("Cannot find package 'pg-types' imported from /app/node_modules/pg");
    await expect(loadDriver('Postgres', 'pg', deeper)).rejects.toThrow('pg-types');
    await expect(loadDriver('MySQL', 'mysql2', failing('boom', 'E'))).rejects.toThrow('boom');
  });
});
