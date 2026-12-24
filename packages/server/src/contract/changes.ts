import { assembleInput, fromDocSchema, type OpenApiDocument, successOf } from './openapi.ts';

/* What changed between the committed document and the one just built (docs/CONTRACT.md 4).
   Breaking changes are allowed (one deploy ships both sides) but never silent. Operations are
   matched by `operationId`. */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface ContractChanges {
  breaking: string[];
  additive: string[];
}

type Side = 'input' | 'output';

const branchesOf = (s: Obj): Obj[] => (Array.isArray(s.anyOf) ? (s.anyOf as Obj[]) : [s]);
const kindOf = (s: Obj): string => (typeof s.type === 'string' ? s.type : 'union');

function diffSchema(
  a: Obj,
  b: Obj,
  where: string,
  side: Side,
  out: ContractChanges,
  label: string,
): void {
  const say = (kind: 'breaking' | 'additive', text: string) => out[kind].push(`${label}: ${text}`);
  if (Array.isArray(a.anyOf) || Array.isArray(b.anyOf)) {
    const oldB = branchesOf(a);
    const newB = branchesOf(b);
    const used = new Set<number>();
    for (const nb of newB) {
      const i = oldB.findIndex((ob, idx) => !used.has(idx) && kindOf(ob) === kindOf(nb));
      if (i >= 0) {
        used.add(i);
        diffSchema(oldB[i] as Obj, nb, where, side, out, label);
      } else if (side === 'output') {
        say(
          'breaking',
          kindOf(nb) === 'null'
            ? `${where} is now nullable`
            : `${where} can now also be ${kindOf(nb)}`,
        );
      } else say('additive', `${where} also accepts ${kindOf(nb)}`);
    }
    oldB.forEach((ob, i) => {
      if (used.has(i)) return;
      if (side === 'input') say('breaking', `${where} no longer accepts ${kindOf(ob)}`);
      else say('additive', `${where} can no longer be ${kindOf(ob)}`);
    });
    return;
  }
  if (a.type !== b.type) {
    say('breaking', `${where} changed type from ${String(a.type)} to ${String(b.type)}`);
    return;
  }
  const oldE = Array.isArray(a.enum) ? (a.enum as unknown[]) : null;
  const newE = Array.isArray(b.enum) ? (b.enum as unknown[]) : null;
  const list = (values: unknown[]) => values.map((v) => JSON.stringify(v)).join(', ');
  if (oldE && newE) {
    for (const v of oldE) {
      if (!newE.includes(v)) say('breaking', `${where}: enum value ${JSON.stringify(v)} removed`);
    }
    for (const v of newE) {
      if (!oldE.includes(v)) say('additive', `${where}: enum value ${JSON.stringify(v)} added`);
    }
  } else if (newE) {
    if (side === 'input') say('breaking', `${where} now only accepts ${list(newE)}`);
    else say('additive', `${where} is now always one of ${list(newE)}`);
  } else if (oldE) {
    say('additive', `${where} is no longer limited to ${list(oldE)}`);
  }
  if (a.type === 'array' && isObj(a.items) && isObj(b.items)) {
    diffSchema(a.items, b.items, `${where}[]`, side, out, label);
  }
  if (a.type === 'object') {
    const ap = isObj(a.properties) ? a.properties : {};
    const bp = isObj(b.properties) ? b.properties : {};
    const ar = new Set((a.required as string[] | undefined) ?? []);
    const br = new Set((b.required as string[] | undefined) ?? []);
    const at = (n: string) => (where === '' ? n : `${where}.${n}`);
    for (const n of Object.keys(ap)) {
      if (!(n in bp)) {
        if (side === 'output') say('breaking', `output property ${at(n)} removed`);
        else if (a.additionalProperties === false || b.additionalProperties === false) {
          say('breaking', `input property ${at(n)} removed (unknown fields are refused)`);
        } else say('additive', `input property ${at(n)} removed (now ignored)`);
        continue;
      }
      diffSchema(ap[n] as Obj, bp[n] as Obj, at(n), side, out, label);
      if (side === 'output' && ar.has(n) && !br.has(n)) {
        say('breaking', `output property ${at(n)} is now optional`);
      }
      if (side === 'input' && !ar.has(n) && br.has(n)) {
        say('breaking', `input property ${at(n)} is now required`);
      }
      if (side === 'input' && ar.has(n) && !br.has(n))
        say('additive', `input property ${at(n)} is now optional`);
      if (side === 'output' && !ar.has(n) && br.has(n))
        say('additive', `output property ${at(n)} is now always present`);
    }
    for (const n of Object.keys(bp)) {
      if (n in ap) continue;
      if (side === 'input' && br.has(n)) say('breaking', `new required input ${at(n)}`);
      else say('additive', `new ${side} property ${at(n)}`);
    }
  }
}

function operations(doc: OpenApiDocument): Map<string, { path: string; method: string; op: Obj }> {
  const out = new Map<string, { path: string; method: string; op: Obj }>();
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item)) {
      out.set(String(op.operationId), { path, method, op });
    }
  }
  return out;
}

function inputSchema(op: Obj): Obj {
  const got = assembleInput(op);
  return fromDocSchema({
    type: 'object',
    properties: got.properties,
    required: got.required,
    ...(got.closed ? { additionalProperties: false } : {}),
    ...(got.file ? { 'x-file': got.file.field } : {}),
  });
}

function outputSchema(op: Obj): Obj {
  const success = successOf(op);
  const content = success && isObj(success.response.content) ? success.response.content : {};
  const entry = content['application/json'];
  return isObj(entry) && isObj(entry.schema) ? fromDocSchema(entry.schema) : { type: 'null' };
}

/** What differs between two documents, as lines for a pull request. */
export function contractChanges(
  committed: OpenApiDocument,
  built: OpenApiDocument,
): ContractChanges {
  const out: ContractChanges = { breaking: [], additive: [] };
  const was = operations(committed);
  const now = operations(built);
  for (const [id, old] of was) {
    const next = now.get(id);
    if (!next) {
      out.breaking.push(`${id}: operation removed (${old.method.toUpperCase()} ${old.path})`);
      continue;
    }
    if (old.method !== next.method || old.path !== next.path) {
      out.breaking.push(
        `${id}: moved from ${old.method.toUpperCase()} ${old.path} to ${next.method.toUpperCase()} ${next.path}`,
      );
    }
    diffSchema(inputSchema(old.op), inputSchema(next.op), '', 'input', out, id);
    diffSchema(outputSchema(old.op), outputSchema(next.op), '', 'output', out, id);
  }
  for (const [id, next] of now) {
    if (!was.has(id))
      out.additive.push(`${id}: new operation (${next.method.toUpperCase()} ${next.path})`);
  }
  return out;
}

/** The lines of `contractChanges`, ready to print or paste. */
export function describeChanges(c: ContractChanges): string {
  const lines = [
    ...c.breaking.map((l) => `BREAKING  ${l}`),
    ...c.additive.map((l) => `additive  ${l}`),
  ];
  return lines.length === 0 ? 'No change to the contract.' : lines.join('\n');
}
