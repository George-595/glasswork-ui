import { dateTime } from '../../src/schema.ts';

/* Every schema form, as a literal, so a type test can compare what the emitter writes with what
   `Infer` gives. */
export const FORMS = {
  string: { type: 'string' },
  stringEnum: { type: 'string', enum: ['a', 'b'] },
  integer: { type: 'integer', minimum: 1 },
  number: { type: 'number' },
  numberEnum: { type: 'integer', enum: [1, 2, 3] },
  boolean: { type: 'boolean' },
  trueConst: { type: 'boolean', const: true },
  nothing: { type: 'null' },
  date: { type: 'string', format: 'date' },
  instant: dateTime(),
  strings: { type: 'array', items: { type: 'string' } },
  unionList: {
    type: 'array',
    items: { anyOf: [{ type: 'string' }, { type: 'integer' }] },
  },
  nullable: { anyOf: [{ type: 'string' }, { type: 'null' }] },
  nested: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      count: { type: 'integer' },
      tags: { type: 'array', items: { type: 'string', enum: ['x', 'y'] } },
      meta: {
        type: 'object',
        properties: { at: dateTime(), by: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
        required: ['at'],
      },
      'odd-key': { type: 'boolean' },
    },
    required: ['id', 'meta'],
  },
  open: { type: 'object' },
  union: {
    anyOf: [
      { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
      { type: 'object', properties: { b: { type: 'integer' } }, required: ['b'] },
    ],
  },
  oneOf: {
    type: 'object',
    properties: { a: { type: 'string' }, b: { type: 'integer' } },
    oneOf: [
      { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
      { type: 'object', properties: { b: { type: 'integer' } }, required: ['b'] },
    ],
  },
} as const;
