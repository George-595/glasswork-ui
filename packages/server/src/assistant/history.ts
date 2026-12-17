import type { LlmBlock, LlmMessage } from '../llm/types.ts';
import type {
  AssistantMessage,
  AssistantToolPart,
  MessageRecord,
  Pending,
  StoredBlock,
} from './types.ts';

export const DEFAULT_LIMITS = {
  maxSteps: 10,
  maxHistoryMessages: 80,
  maxHistoryChars: 400_000,
  maxTokensPerStep: 8_000,
  titleChars: 60,
} as const;
export type AssistantLimits = { [K in keyof typeof DEFAULT_LIMITS]?: number };

export const parseBlocks = (json: string): StoredBlock[] => {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? (v as StoredBlock[]) : [];
  } catch {
    return [];
  }
};
export const parsePending = (json: string | null): Pending | null => {
  if (!json) return null;
  try {
    return JSON.parse(json) as Pending;
  } catch {
    return null;
  }
};

export function titleFrom(text: string, chars: number = DEFAULT_LIMITS.titleChars): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > chars ? `${line.slice(0, chars - 1).trimEnd()}…` : line || 'New chat';
}

const size = (m: { content: LlmBlock[] }) => JSON.stringify(m.content).length;

/* The stored messages as the providers want them: display and markers stripped, a tool call
   that never got a result (a run that crashed) answered with a short note so the history stays
   valid, consecutive messages of one role merged, and the oldest turns dropped to fit. */
export function toLlmHistory(
  records: readonly { role: 'user' | 'assistant'; blocks: StoredBlock[] }[],
  limits: { maxHistoryMessages: number; maxHistoryChars: number } = DEFAULT_LIMITS,
): LlmMessage[] {
  const out: { role: 'user' | 'assistant'; content: LlmBlock[] }[] = [];
  const push = (role: 'user' | 'assistant', blocks: LlmBlock[]) => {
    if (blocks.length === 0) return;
    const last = out.at(-1);
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  };
  for (const [i, rec] of records.entries()) {
    const blocks: LlmBlock[] = [];
    for (const b of rec.blocks) {
      if (b.type === 'text' && b.text !== '') blocks.push({ type: 'text', text: b.text });
      else if (b.type === 'tool_use')
        blocks.push({
          type: 'tool_use',
          id: b.id,
          name: b.name,
          input: b.input,
          ...(b.signature ? { signature: b.signature } : {}),
        });
      else if (b.type === 'tool_result')
        blocks.push({
          type: 'tool_result',
          toolUseId: b.toolUseId,
          name: b.name,
          content: b.content,
          ...(b.isError ? { isError: true } : {}),
        });
    }
    if (rec.role === 'assistant') {
      push('assistant', blocks);
      // every call needs its result in the next user message
      const calls = rec.blocks.filter((b) => b.type === 'tool_use');
      if (calls.length > 0) {
        const next = records[i + 1];
        const answered = new Set(
          next?.role === 'user'
            ? next.blocks.filter((b) => b.type === 'tool_result').map((b) => b.toolUseId)
            : [],
        );
        const missing: LlmBlock[] = calls
          .filter((c) => !answered.has(c.id))
          .map((c) => ({
            type: 'tool_result',
            toolUseId: c.id,
            name: c.name,
            content: 'This call did not finish.',
            isError: true,
          }));
        push('user', missing);
      }
    } else {
      // results first: the Messages API wants tool_result blocks before any text
      blocks.sort((a, b) => Number(b.type === 'tool_result') - Number(a.type === 'tool_result'));
      push('user', blocks);
    }
  }
  // fit: drop whole turns from the front, restarting at a plain user message
  let total = out.reduce((n, m) => n + size(m), 0);
  let start = 0;
  while (
    start < out.length &&
    (out.length - start > limits.maxHistoryMessages || total > limits.maxHistoryChars)
  ) {
    total -= size(out[start] as { content: LlmBlock[] });
    start++;
    while (start < out.length) {
      const m = out[start] as { role: string; content: LlmBlock[] };
      if (m.role === 'user' && !m.content.some((b) => b.type === 'tool_result')) break;
      total -= size(m);
      start++;
    }
  }
  return out.slice(start);
}

/* The page's view of a chat: the person's messages, and each assistant turn (its text, tool
   chips with their visuals, approval cards) as one message, however many model calls and
   tool results it took. `isVisual` says which tools hand their input to the page. */
export function toDisplay(
  records: readonly MessageRecord[],
  pending: Pending | null,
  titleOf: (name: string) => string,
  isVisual: (name: string) => boolean = () => false,
): AssistantMessage[] {
  const out: AssistantMessage[] = [];
  const results = new Map<string, StoredBlock & { type: 'tool_result' }>();
  for (const r of records) {
    for (const b of parseBlocks(r.content))
      if (b.type === 'tool_result') results.set(b.toolUseId, b);
  }
  if (pending)
    for (const b of pending.results) if (b.type === 'tool_result') results.set(b.toolUseId, b);
  const waiting = pending ? pending.calls[pending.index] : undefined;

  let turn: AssistantMessage | null = null;
  for (const r of records) {
    const blocks = parseBlocks(r.content);
    if (r.role === 'user') {
      const text = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
      if (text === '') continue; // only tool results: part of the assistant's turn
      turn = null;
      out.push({ id: r.id, from: 'user', at: r.createdAt, parts: [{ type: 'text', text }] });
      continue;
    }
    if (!turn) {
      turn = { id: r.id, from: 'assistant', at: r.createdAt, parts: [] };
      out.push(turn);
    }
    if (r.model) turn.model = r.model;
    for (const b of blocks) {
      if (b.type === 'text' && b.text !== '') {
        const last = turn.parts.at(-1);
        if (last?.type === 'text') last.text += `\n\n${b.text}`;
        else turn.parts.push({ type: 'text', text: b.text });
      } else if (b.type === 'stopped') {
        turn.stopped = true;
      } else if (b.type === 'tool_use') {
        const res = results.get(b.id);
        const d = res?.display;
        if (d?.approval) {
          turn.parts.push({
            type: 'approval',
            callId: b.id,
            name: b.name,
            title: d.approval.title,
            details: d.approval.details,
            destructive: d.approval.destructive,
            decision: d.approval.decision,
          });
        } else if (waiting && waiting.id === b.id && pending) {
          turn.parts.push({
            type: 'approval',
            callId: b.id,
            name: b.name,
            title: pending.approval.title,
            details: pending.approval.details,
            destructive: pending.approval.destructive,
          });
          continue;
        }
        if (d?.status === 'denied') continue;
        const part: AssistantToolPart = {
          type: 'tool',
          callId: b.id,
          name: b.name,
          title: titleOf(b.name),
          status: d ? d.status : res ? 'done' : 'failed',
        };
        if (d?.summary) part.summary = d.summary;
        if (d?.visual) part.visual = d.visual;
        if (d?.visual && isVisual(b.name)) part.input = b.input;
        if (!res && pending && pending.calls.some((c) => c.id === b.id)) continue; // queued behind the approval
        turn.parts.push(part);
      }
    }
  }
  return out;
}
