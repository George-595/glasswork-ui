import type { IncomingMessage, ServerResponse } from 'node:http';
import { createShield } from '@glassyard/server/http';
import { describe, expect, it } from 'vitest';
import { isAgentDoor } from './app.ts';

/* MCP clients name themselves as AI agents (Claude-User and the like), which the production
   shield turns away from non-public paths. The agent door and its OAuth documents are exempt;
   everything else stays shielded. */
describe('the shield and the agent door', () => {
  const shield = createShield({
    owner: 'the owner of this site',
    site: 'app.example.test',
    contact: 'https://example.test',
    trustProxy: false,
    isExempt: (path) => path === '/api/health' || isAgentDoor(path),
  });
  const handled = (path: string, method = 'GET') => {
    const req = {
      method,
      headers: { 'user-agent': 'Claude-User' },
      socket: { remoteAddress: '203.0.113.9' },
    } as unknown as IncomingMessage;
    const res = { setHeader() {}, writeHead() {}, end() {} } as unknown as ServerResponse;
    return shield(req, res, new URL(path, 'http://localhost'));
  };

  it('lets an agent client reach the MCP door, sign-in and metadata documents', () => {
    for (const p of [
      '/api/mcp',
      '/oauth/authorize',
      '/oauth/token',
      '/oauth/revoke',
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/api/mcp',
    ]) {
      expect({
        p,
        handled: handled(p, p === '/oauth/token' || p === '/oauth/revoke' ? 'POST' : 'GET'),
      }).toEqual({
        p,
        handled: false,
      });
    }
  });

  it('still turns it away from everything else', () => {
    for (const p of [
      '/api/notifications',
      '/api/mcpx',
      '/oauthx',
      '/oauth/other',
      '/.well-known/other',
      '/.well-known/oauth-protected-resource/elsewhere',
    ]) {
      expect({ p, handled: handled(p) }).toEqual({ p, handled: true });
    }
  });
});
