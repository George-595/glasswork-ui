import { describe, expectTypeOf, it } from 'vitest';
import type { dateTime, Infer } from './schema.ts';

/* Type tests: `tsc -p .` checks these; the `it` bodies only keep Vitest from skipping the file. */
describe('Infer of the new forms', () => {
  it('null, anyOf, const, dateTime and oneOf', () => {
    expectTypeOf<Infer<{ readonly type: 'null' }>>().toEqualTypeOf<null>();
    expectTypeOf<
      Infer<{ readonly anyOf: readonly [{ readonly type: 'string' }, { readonly type: 'null' }] }>
    >().toEqualTypeOf<string | null>();
    expectTypeOf<
      Infer<{
        readonly anyOf: readonly [
          { readonly type: 'integer' },
          { readonly type: 'string'; readonly enum: readonly ['a', 'b'] },
        ];
      }>
    >().toEqualTypeOf<number | 'a' | 'b'>();
    expectTypeOf<Infer<{ readonly type: 'boolean'; readonly const: true }>>().toEqualTypeOf<true>();
    expectTypeOf<Infer<{ readonly type: 'boolean' }>>().toEqualTypeOf<boolean>();
    expectTypeOf<Infer<ReturnType<typeof dateTime>>>().toEqualTypeOf<string>();

    const obj = {
      type: 'object',
      properties: {
        id: { type: 'string' },
        at: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] },
        ok: { type: 'boolean', const: true },
        a: { type: 'string' },
        b: { type: 'integer' },
      },
      required: ['id', 'at'],
      oneOf: [
        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
        { type: 'object', properties: { b: { type: 'integer' } }, required: ['b'] },
      ],
    } as const;
    expectTypeOf<Infer<typeof obj>>().toEqualTypeOf<{
      id: string;
      at: string | null;
      ok?: true;
      a?: string;
      b?: number;
    }>();
  });

  it('the wide Schema type does not recurse without end', () => {
    expectTypeOf<Infer<import('./schema.ts').Schema>>().not.toBeNever();
  });
});
