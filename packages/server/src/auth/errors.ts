/* What the auth services refuse with. They know nothing of HTTP: an app maps `kind` to a status.
   An app with its own error class passes `createError`, and every refusal below is built with it. */
export type AuthErrorKind =
  | 'invalid'
  | 'not_found'
  | 'invalid_credentials'
  | 'forbidden'
  | 'rate_limited';

export class AuthError extends Error {
  readonly kind: AuthErrorKind;
  /** Machine-readable code for the client, e.g. 'invalid_token'. */
  readonly code: string;
  /** Which input field is wrong, when there is one. */
  readonly field: string | undefined;

  constructor(kind: AuthErrorKind, code: string, message: string, field?: string) {
    super(message);
    this.name = 'AuthError';
    this.kind = kind;
    this.code = code;
    this.field = field;
  }
}

/** Builds the error an auth service throws. Default: an `AuthError`. */
export type CreateAuthError = (
  kind: AuthErrorKind,
  code: string,
  message: string,
  field?: string,
) => Error;

export const defaultCreateError: CreateAuthError = (kind, code, message, field) =>
  new AuthError(kind, code, message, field);
