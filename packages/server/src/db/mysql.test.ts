import { describe, expect, it } from 'vitest';
import { allowsKeyRetrieval } from './mysql.ts';

describe("asking a MySQL server for its public key without TLS (mysql2 3.27's default is no)", () => {
  const local = 'mysql://u:p@localhost:3306/db';

  it('is allowed on this machine, where nobody is in between', () => {
    expect(allowsKeyRetrieval(local, '3.27.0')).toBe(true);
    expect(allowsKeyRetrieval('mysql://u:p@127.0.0.1/db', '4.0.0')).toBe(true);
    expect(allowsKeyRetrieval('mysql://u:p@[::1]:3306/db', '3.30.1')).toBe(true);
  });

  it('is never allowed for another machine', () => {
    for (const host of ['db.example.com', '10.0.0.4', 'localhost.example.com', 'mysql'])
      expect(allowsKeyRetrieval(`mysql://u:p@${host}/db`, '3.27.0')).toBe(false);
  });

  it('leaves the choice in the address alone, and an older mysql2 that never asks', () => {
    expect(allowsKeyRetrieval(`${local}?allowPublicKeyRetrieval=false`, '3.27.0')).toBe(false);
    expect(allowsKeyRetrieval(local, '3.24.6')).toBe(false);
  });
});
