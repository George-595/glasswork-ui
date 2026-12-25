import { describe, expect, it } from 'vitest';
import type { DbClient } from '../db/types.ts';
import {
  clientDocUrl,
  createClients,
  hostAllowed,
  isLoopbackRedirect,
  parseClientDoc,
  redirectOk,
} from './clients.ts';

const URL_OK = 'https://client.example/oauth/client.json';
const res = (body: unknown, extra: object = {}) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
  redirected: false,
  ...extra,
});
const doc = {
  client_id: URL_OK,
  client_name: 'Test client',
  redirect_uris: ['http://127.0.0.1/cb'],
};

describe('client ids', () => {
  it('takes an https URL with a path, and nothing that would normalise or hide a host', () => {
    expect(clientDocUrl(URL_OK)?.href).toBe(URL_OK);
    for (const bad of [
      'http://client.example/c.json',
      'https://client.example/',
      'https://client.example',
      'https://client.example:8443/c.json',
      'https://user@client.example/c.json',
      'https://client.example/c.json#x',
      'https://CLIENT.example/c.json',
      'not a url',
      `https://client.example/${'a'.repeat(600)}`,
    ]) {
      expect([bad, clientDocUrl(bad)]).toEqual([bad, null]);
    }
  });

  it('restricts the host only when the app lists some: exactly, and subdomains only for a `*.` entry', () => {
    expect(hostAllowed('a.client.example', ['client.example'])).toBe(false);
    expect(hostAllowed('a.client.example', ['*.client.example'])).toBe(true);
    expect(hostAllowed('b.a.client.example', ['*.client.example'])).toBe(true);
    expect(hostAllowed('client.example', ['*.client.example'])).toBe(false);
    expect(hostAllowed('evilclient.example', ['*.client.example'])).toBe(false);
    expect(hostAllowed('client.example', ['client.example'])).toBe(true);
    expect(hostAllowed('evilclient.example', ['client.example'])).toBe(false);
    expect(clientDocUrl(URL_OK, { clientHosts: ['other.example'] })).toBeNull();
    expect(clientDocUrl(URL_OK, { clientHosts: ['client.example'] })).not.toBeNull();
    expect(clientDocUrl(URL_OK, { clientHosts: [] })).not.toBeNull();
  });

  it('accepts a local http id only when the test option is on', () => {
    const local = 'http://127.0.0.1:5555/client.json';
    expect(clientDocUrl(local)).toBeNull();
    expect(clientDocUrl(local, { allowHttpClientIds: true })?.href).toBe(local);
  });
});

describe('pre-registered clients', () => {
  const clients = createClients({
    db: {} as DbClient, // never reached: these ids are answered before any query
    now: () => new Date('2026-12-20T00:00:00Z'),
    fetchDoc: async () => null,
    rules: {},
    preRegistered: { mine: { name: 'Mine' } },
    newId: () => 'id',
  });

  it('knows the ids the app lists', async () => {
    expect(await clients.resolve('mine')).toEqual({
      clientId: 'mine',
      clientName: 'Mine',
      redirectUris: null,
    });
  });

  it('refuses the names every object inherits', async () => {
    for (const id of ['constructor', 'toString', '__proto__', 'hasOwnProperty'])
      expect([id, await clients.resolve(id)]).toEqual([id, null]);
  });
});

describe('client documents', () => {
  it('reads a good one', () => {
    expect(parseClientDoc(URL_OK, res(doc))).toEqual({
      clientName: 'Test client',
      redirectUris: ['http://127.0.0.1/cb'],
    });
    expect(
      parseClientDoc(URL_OK, res(doc, { contentType: 'application/json; charset=utf-8' })),
    ).not.toBeNull();
  });

  it('refuses a document that lies, redirects, is the wrong type, too long or malformed', () => {
    expect(parseClientDoc(URL_OK, null)).toBeNull();
    expect(parseClientDoc(URL_OK, res(doc, { status: 404 }))).toBeNull();
    expect(parseClientDoc(URL_OK, res(doc, { redirected: true }))).toBeNull();
    expect(parseClientDoc(URL_OK, res(doc, { contentType: 'text/html' }))).toBeNull();
    expect(
      parseClientDoc(URL_OK, res({ ...doc, client_id: 'https://other.example/x' })),
    ).toBeNull();
    expect(parseClientDoc(URL_OK, res({ ...doc, client_name: '' }))).toBeNull();
    expect(parseClientDoc(URL_OK, res({ ...doc, client_name: 'x'.repeat(121) }))).toBeNull();
    expect(parseClientDoc(URL_OK, res({ ...doc, redirect_uris: 'x' }))).toBeNull();
    expect(parseClientDoc(URL_OK, res({ ...doc, redirect_uris: [1] }))).toBeNull();
    expect(parseClientDoc(URL_OK, res({ ...doc, pad: 'x'.repeat(17_000) }))).toBeNull();
    expect(parseClientDoc(URL_OK, { ...res(doc), body: '{nope' })).toBeNull();
    expect(parseClientDoc(URL_OK, { ...res(doc), body: '[]' })).toBeNull();
  });
});

describe('redirects: deny by default, loopback excepted', () => {
  const listed = (uris: string[] | null) => ({
    clientId: 'c',
    clientName: 'C',
    redirectUris: uris,
  });

  it('knows a loopback callback', () => {
    expect(isLoopbackRedirect('http://127.0.0.1:5555/cb')).toBe(true);
    expect(isLoopbackRedirect('http://localhost:1/cb')).toBe(true);
    expect(isLoopbackRedirect('http://[::1]:1/cb')).toBe(true);
    expect(isLoopbackRedirect('https://127.0.0.1/cb')).toBe(false);
    expect(isLoopbackRedirect('http://127.0.0.1.evil.example/cb')).toBe(false);
    expect(isLoopbackRedirect('http://user@127.0.0.1/cb')).toBe(false);
  });

  it('allows a loopback callback on any port when the document lists that path', () => {
    const c = listed(['http://127.0.0.1/cb']);
    expect(redirectOk(c, 'http://127.0.0.1:49152/cb', [])).toBe(true);
    expect(redirectOk(c, 'http://127.0.0.1:49152/other', [])).toBe(false);
    expect(redirectOk(c, 'http://localhost:49152/cb', [])).toBe(false);
  });

  it('allows an https redirect only on a listed host, and only when the document lists it', () => {
    const c = listed(['https://app.example/cb']);
    expect(redirectOk(c, 'https://app.example/cb', [])).toBe(false);
    expect(redirectOk(c, 'https://app.example/cb', ['app.example'])).toBe(true);
    expect(redirectOk(c, 'https://app.example/cb2', ['app.example'])).toBe(false);
    expect(redirectOk(listed(null), 'https://app.example/x', ['app.example'])).toBe(true);
    expect(redirectOk(listed(null), 'https://other.example/x', ['app.example'])).toBe(false);
    expect(redirectOk(listed(null), 'http://app.example/x', ['app.example'])).toBe(false);
  });

  it('refuses a fragment, user info, a custom scheme and a very long URL', () => {
    const c = listed(null);
    for (const bad of [
      'https://app.example/cb#x',
      'https://u@app.example/cb',
      'myapp://cb',
      'javascript:alert(1)',
      `https://app.example/${'a'.repeat(600)}`,
      'nonsense',
    ]) {
      expect([bad, redirectOk(c, bad, ['app.example'])]).toEqual([bad, false]);
    }
  });
});
