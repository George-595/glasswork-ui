/* A tracer's FinishedSpan is storable as a SampleSpan, so `recent.take()` feeds `capture` as is. */
import { expectTypeOf, it } from 'vitest';
import type { FinishedSpan } from '../trace/types.ts';
import type { SampleSpan } from './types.ts';

it('FinishedSpan is assignable to SampleSpan', () => {
  expectTypeOf<FinishedSpan>().toExtend<SampleSpan>();
  expectTypeOf<FinishedSpan[]>().toExtend<readonly SampleSpan[]>();
});
