import type { ApiErrorBody as ServerErrorBody } from '@glassyard/server/http';
import { describe, expectTypeOf, it } from 'vitest';
import type { ApiErrorBody as ClientErrorBody } from '../shared/api.ts';

/* The error envelope is declared twice on purpose: @glassyard/server cannot import app code, and the
   client cannot import the server package. This test (checked by `tsc -p tsconfig.server.json`)
   fails the build the moment the two drift apart. */
describe('error envelope', () => {
  it('is the same type in @glassyard/server and shared/api', () => {
    expectTypeOf<ServerErrorBody>().toEqualTypeOf<ClientErrorBody>();
  });
});
