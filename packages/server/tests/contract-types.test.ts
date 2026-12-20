import { describe, expect, it } from 'vitest';
import {
  buildOpenApi,
  contractRoutes,
  contractTypes,
  schemaTypeScript,
} from '../src/contract/index.ts';
import { actions, routes, security } from './fixtures/contract-actions.ts';
import { FORMS } from './fixtures/contract-forms.ts';

/* Writes the generated file the type test (contract-types.type.test.ts) compiles: the types of
   the fixture document, then one line per schema form. */
const doc = buildOpenApi({ title: 'Fixture', actions, routes, security });

describe('the TypeScript emitter', () => {
  it('writes the fixture types and every form', async () => {
    const forms = Object.entries(FORMS).map(
      ([name, schema]) => `  ${JSON.stringify(name)}: ${schemaTypeScript(schema)};`,
    );
    const text = `${contractTypes(doc)}\nexport interface Forms {\n${forms.join('\n')}\n}\n`;
    await expect(text).toMatchFileSnapshot('./fixtures/contract.fixture.gen.ts');
  });

  it('writes the route table', async () => {
    const text = contractRoutes(doc);
    expect(text).toContain(
      'upload_avatar: { method: "PUT", path: "/api/account/avatar", body: "raw", file: "file" },',
    );
    expect(text).toContain(
      'get_file: { method: "GET", path: "/api/files/:id", body: "query", returns: "file" }',
    );
    expect(text).toContain(
      'count_notes: { method: "POST", path: "/api/actions/count_notes", body: "input" }',
    );
    await expect(text).toMatchFileSnapshot('./fixtures/routes.fixture.gen.ts');
  });

  it('types a raw file as Blob, a file reply as Blob and no output as open', () => {
    const text = contractTypes(doc);
    expect(text).toContain('upload_avatar: { input: { file: Blob }');
    expect(text).toContain('get_file: { input: { id: string }; output: Blob }');
    expect(text).toContain(
      'ping_note: { input: { id: string }; output: { ok: true; [key: string]: unknown } }',
    );
    // through the generic door the reply is the door's: result is what run returned
    expect(text).toContain(
      'count_notes: { input: { tag?: string }; output: { ok: true; result: number; summary?: string;',
    );
  });
});
