import { describe, expect, it } from 'vitest';
import {
  agentOAuthUrls,
  authorizationServerMetadata,
  bearerChallenge,
  protectedResourceMetadata,
} from './metadata.ts';

const u = agentOAuthUrls('https://app.example', '/api/mcp', '/connect/agent');

describe('metadata', () => {
  it('builds every URL from the origin and the MCP path', () => {
    expect(u.resource).toBe('https://app.example/api/mcp');
    expect(u.protectedResourceMetadata).toBe(
      'https://app.example/.well-known/oauth-protected-resource/api/mcp',
    );
    expect(u.authorize).toBe('https://app.example/oauth/authorize');
  });

  it('names PKCE S256 and public clients, and no registration endpoint', () => {
    const doc = authorizationServerMetadata(u, 'agent');
    expect(doc).toMatchObject({
      issuer: 'https://app.example',
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect(doc).not.toHaveProperty('registration_endpoint');
    expect(protectedResourceMetadata(u, 'agent', 'Notes')).toMatchObject({
      resource: 'https://app.example/api/mcp',
      authorization_servers: ['https://app.example'],
      resource_name: 'Notes',
    });
  });

  it('points the challenge at the resource metadata, and says when a token was bad', () => {
    expect(bearerChallenge(u, 'agent', false)).toBe(
      'Bearer resource_metadata="https://app.example/.well-known/oauth-protected-resource/api/mcp", scope="agent"',
    );
    expect(bearerChallenge(u, 'agent', true)).toMatch(/error="invalid_token"$/);
  });
});
