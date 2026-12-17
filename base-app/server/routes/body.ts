import type { IncomingMessage } from 'node:http';
import { HttpError, readJsonBody } from '@apps/server/http';

/* Reading request bodies for the account and sign-in routes. */

/** A JSON object body (anything else is a 400), within `limitBytes`. */
export async function readObjectBody(
  req: IncomingMessage,
  limitBytes: number,
): Promise<Record<string, unknown>> {
  const raw = await readJsonBody(req, limitBytes);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new HttpError(400, 'invalid_body', 'Send a JSON object.');
  }
  return raw as Record<string, unknown>;
}

/** A string field no longer than `max`; a 400 naming the field otherwise. */
export function stringField(body: Record<string, unknown>, key: string, max: number): string {
  const value = body[key];
  if (typeof value !== 'string') {
    throw new HttpError(400, 'invalid_body', `Send "${key}" as a string.`);
  }
  if (value.length > max) throw new HttpError(400, 'invalid_body', `"${key}" is too long.`);
  return value;
}
