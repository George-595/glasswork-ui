import { describe, expectTypeOf, it } from 'vitest';
import type { Infer } from '../src/schema.ts';
import type {
  ActionContract,
  ActionInput,
  ActionOutput,
  Forms,
} from './fixtures/contract.fixture.gen.ts';
import type { actions } from './fixtures/contract-actions.ts';
import type { FORMS } from './fixtures/contract-forms.ts';

/* `tsc -p .` checks these: what the emitter writes equals `Infer`, form by form. */
describe('emitted types equal Infer', () => {
  it('for every schema form', () => {
    type Same<K extends keyof typeof FORMS> = (typeof FORMS)[K];
    expectTypeOf<Forms['string']>().toEqualTypeOf<Infer<Same<'string'>>>();
    expectTypeOf<Forms['stringEnum']>().toEqualTypeOf<Infer<Same<'stringEnum'>>>();
    expectTypeOf<Forms['integer']>().toEqualTypeOf<Infer<Same<'integer'>>>();
    expectTypeOf<Forms['number']>().toEqualTypeOf<Infer<Same<'number'>>>();
    expectTypeOf<Forms['numberEnum']>().toEqualTypeOf<Infer<Same<'numberEnum'>>>();
    expectTypeOf<Forms['boolean']>().toEqualTypeOf<Infer<Same<'boolean'>>>();
    expectTypeOf<Forms['trueConst']>().toEqualTypeOf<Infer<Same<'trueConst'>>>();
    expectTypeOf<Forms['nothing']>().toEqualTypeOf<Infer<Same<'nothing'>>>();
    expectTypeOf<Forms['date']>().toEqualTypeOf<Infer<Same<'date'>>>();
    expectTypeOf<Forms['instant']>().toEqualTypeOf<Infer<Same<'instant'>>>();
    expectTypeOf<Forms['strings']>().toEqualTypeOf<Infer<Same<'strings'>>>();
    expectTypeOf<Forms['unionList']>().toEqualTypeOf<Infer<Same<'unionList'>>>();
    expectTypeOf<Forms['nullable']>().toEqualTypeOf<Infer<Same<'nullable'>>>();
    expectTypeOf<Forms['nested']>().toEqualTypeOf<Infer<Same<'nested'>>>();
    expectTypeOf<Forms['open']>().toEqualTypeOf<Infer<Same<'open'>>>();
    expectTypeOf<Forms['union']>().toEqualTypeOf<Infer<Same<'union'>>>();
    expectTypeOf<Forms['oneOf']>().toEqualTypeOf<Infer<Same<'oneOf'>>>();
  });

  it('for the fixture actions: the input as Infer has it, the reply with ok: true', () => {
    type Out<N extends string> = Extract<(typeof actions)[number], { name: N }>;
    expectTypeOf<ActionInput<'rename_note'>>().toEqualTypeOf<{ id: string; title: string }>();
    expectTypeOf<ActionInput<'list_notes'>>().toEqualTypeOf<{
      tag?: string[];
      limit?: number;
      archived?: boolean;
    }>();
    expectTypeOf<ActionOutput<'count_notes'>>().toMatchTypeOf<{ ok: true; result: number }>();
    expectTypeOf<ActionOutput<'get_note'>>().toEqualTypeOf<{
      id: string;
      title: string;
      at: string;
      tags?: string[];
      ok: true;
    }>();
    expectTypeOf<ActionContract['purge_vault']['output']>().toEqualTypeOf<{
      ok: true;
      result: number;
    }>();
    expectTypeOf<ActionOutput<'rename_note'>>().toMatchTypeOf<{ ok: true; note: unknown }>();
    void (undefined as unknown as Out<'get_note'>);
  });
});
