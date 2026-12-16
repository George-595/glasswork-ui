/* The two metadata documents (RFC 9728 protected resource, RFC 8414 authorization server) built
   from the app's own origin, and the `WWW-Authenticate` challenge. No `registration_endpoint`:
   dynamic client registration is deprecated in MCP 2026-07-28; clients use Client ID Metadata
   Documents. */

export const DEFAULT_SCOPE = 'agent';

export interface AgentOAuthUrls {
  issuer: string;
  /** The MCP URL, and the audience of every token. */
  resource: string;
  authorize: string;
  token: string;
  revoke: string;
  /** Where the person is sent to approve (a path in the app). */
  consent: string;
  /** The RFC 9728 document for the MCP path: what the door's 401 points at. */
  protectedResourceMetadata: string;
  authorizationServerMetadata: string;
}

export function agentOAuthUrls(
  origin: string,
  mcpPath: string,
  consentPath: string,
): AgentOAuthUrls {
  return {
    issuer: origin,
    resource: `${origin}${mcpPath}`,
    authorize: `${origin}/oauth/authorize`,
    token: `${origin}/oauth/token`,
    revoke: `${origin}/oauth/revoke`,
    consent: consentPath,
    protectedResourceMetadata: `${origin}/.well-known/oauth-protected-resource${mcpPath}`,
    authorizationServerMetadata: `${origin}/.well-known/oauth-authorization-server`,
  };
}

export function protectedResourceMetadata(u: AgentOAuthUrls, scope: string, resourceName: string) {
  return {
    resource: u.resource,
    authorization_servers: [u.issuer],
    scopes_supported: [scope],
    bearer_methods_supported: ['header'],
    resource_name: resourceName,
  };
}

export function authorizationServerMetadata(u: AgentOAuthUrls, scope: string) {
  return {
    issuer: u.issuer,
    authorization_endpoint: u.authorize,
    token_endpoint: u.token,
    revocation_endpoint: u.revoke,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    scopes_supported: [scope],
  };
}

/** The `WWW-Authenticate` value of a 401; `invalidToken` when a token was sent (RFC 6750). */
export function bearerChallenge(u: AgentOAuthUrls, scope: string, invalidToken: boolean): string {
  const base = `Bearer resource_metadata="${u.protectedResourceMetadata}", scope="${scope}"`;
  return invalidToken ? `${base}, error="invalid_token"` : base;
}
