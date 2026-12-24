import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import type { SsrSource } from './ssr.ts';
import { preloadAfterFirstReply } from './ssr-source.ts';

let server: Server;
afterEach(() => new Promise((resolve) => server.close(resolve)));

async function start(load: SsrSource['load']): Promise<string> {
  server = createServer((_req, res) => void setTimeout(() => res.end('ok'), 20));
  preloadAfterFirstReply(server, { load });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

it('loads the server render once, after the first reply and not before it', async () => {
  const load = vi.fn<SsrSource['load']>(() => new Promise(() => undefined));
  const url = await start(load);
  expect(load).not.toHaveBeenCalled();
  const first = fetch(url);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(load).not.toHaveBeenCalled();
  await (await first).text();
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  await (await fetch(url)).text();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(load).toHaveBeenCalledTimes(1);
});

it('a render that does not load is left for the first page to report', async () => {
  const load = vi.fn<SsrSource['load']>(() => Promise.reject(new Error('missing')));
  const url = await start(load);
  await (await fetch(url)).text();
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  expect((await fetch(url)).status).toBe(200);
});
