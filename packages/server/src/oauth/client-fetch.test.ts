import { describe, expect, it } from 'vitest';
import { createClientDocFetcher, isPublicAddress, type PinnedRequest } from './client-fetch.ts';

/* the metadata document is fetched only from a public address, pinned. */

const OK = { status: 200, contentType: 'application/json', body: '{}', redirected: false };
const URL_OK = 'https://client.example/oauth/client.json';

describe('the client document fetch', () => {
  it('knows which addresses are public: never private, loopback, link-local, CGNAT, reserved or the IPv6 forms of them', () => {
    const refused = [
      '0.0.0.0',
      '10.1.2.3',
      '127.0.0.1',
      '127.9.9.9',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '100.64.0.1',
      '100.127.255.255',
      '192.0.0.1',
      '192.0.2.5',
      '198.18.0.1',
      '198.51.100.9',
      '203.0.113.9',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fe80::1%en0',
      'febf::1',
      'fec0::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      '::ffff:7f00:1',
      '::ffff:a9fe:a9fe',
      '::127.0.0.1',
      '64:ff9b::7f00:1',
      '2001:db8::1',
      '2001::1',
      '2002:7f00:1::1',
      'not an address',
      '',
      '1.2.3',
    ];
    for (const ip of refused) expect([ip, isPublicAddress(ip)]).toEqual([ip, false]);
    const allowed = [
      '8.8.8.8',
      '1.1.1.1',
      '172.15.255.255',
      '172.32.0.1',
      '100.63.255.255',
      '100.128.0.1',
      '192.169.0.1',
      '198.20.0.1',
      '223.255.255.255',
      '2606:4700:4700::1111',
      '2a00:1450:4009:81f::200e',
      '::ffff:8.8.8.8',
    ];
    for (const ip of allowed) expect([ip, isPublicAddress(ip)]).toEqual([ip, true]);
  });

  it('resolves the host once, refuses when any address is private, and connects to the address it checked, naming the host', async () => {
    const calls: PinnedRequest[] = [];
    const resolved: string[] = [];
    const fetcher = createClientDocFetcher({
      resolve: async (host) => {
        resolved.push(host);
        return ['93.184.216.34'];
      },
      connect: async (o) => {
        calls.push(o);
        return OK;
      },
    });
    expect(await fetcher(URL_OK)).toEqual(OK);
    expect(resolved).toEqual(['client.example']);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      address: '93.184.216.34',
      host: 'client.example',
      path: '/oauth/client.json',
    });

    for (const bad of [
      ['10.0.0.5'],
      ['127.0.0.1'],
      ['169.254.169.254'],
      ['93.184.216.34', '192.168.0.9'], // one private answer among public ones is enough to refuse
      ['::1'],
      ['fd00::1'],
      ['::ffff:10.0.0.1'],
      [],
    ]) {
      const refusing = createClientDocFetcher({
        resolve: async () => bad,
        connect: async (o) => {
          calls.push(o);
          return OK;
        },
      });
      expect([bad, await refusing(URL_OK)]).toEqual([bad, null]);
    }
    expect(calls).toHaveLength(1); // nothing connected for any refused one
  });

  it('bounds the lookup, the connection and the read together by one budget', async () => {
    let connected = 0;
    const hung = createClientDocFetcher({
      timeoutMs: 40,
      resolve: () => new Promise<string[]>(() => {}), // a lookup that never answers
      connect: async () => {
        connected++;
        return OK;
      },
    });
    const t0 = Date.now();
    expect(await hung(URL_OK)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(connected).toBe(0);
    // a slow lookup leaves the connection only what is left of the budget
    const seen: number[] = [];
    const slow = createClientDocFetcher({
      timeoutMs: 400,
      resolve: async () => {
        await new Promise((r) => setTimeout(r, 150));
        return ['93.184.216.34'];
      },
      connect: async (o) => {
        seen.push(o.timeoutMs);
        return OK;
      },
    });
    expect(await slow(URL_OK)).toEqual(OK);
    expect(seen[0]).toBeLessThan(300);
  });

  it('refuses http, an address given as the host, a resolver that fails, and a connection that throws', async () => {
    let connected = 0;
    const connect = async () => {
      connected++;
      return OK;
    };
    const f = createClientDocFetcher({ resolve: async () => ['93.184.216.34'], connect });
    expect(await f('http://client.example/oauth/client.json')).toBeNull();
    expect(await f('https://127.0.0.1/oauth/client.json')).toBeNull();
    expect(await f('https://[::1]/oauth/client.json')).toBeNull();
    expect(await f('not a url')).toBeNull();
    const failing = createClientDocFetcher({
      resolve: async () => {
        throw new Error('ENOTFOUND');
      },
      connect,
    });
    expect(await failing(URL_OK)).toBeNull();
    const throwing = createClientDocFetcher({
      resolve: async () => ['93.184.216.34'],
      connect: async () => {
        throw new Error('boom');
      },
    });
    expect(await throwing(URL_OK)).toBeNull();
    expect(connected).toBe(0);
  });
});
