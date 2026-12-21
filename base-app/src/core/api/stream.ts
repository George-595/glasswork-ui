import { parseSse } from '~/core/utils';
import type {
  AgentApprovalPart,
  AgentEventConversation,
  AgentEventDone,
  AgentRunBody,
  AgentToolPart,
  LlmCompleteBody,
  LlmStreamDelta,
  LlmStreamDone,
  LlmStreamError,
} from '../../../shared/api';
import { ApiError, apiPostStream } from './client';

/* The two streaming calls (the assistant and the model's reply), kept out of `endpoints.ts` so
   the first load does not carry the SSE reading: `api.agentStream` and `api.llmStream` import
   this on first use. */

export interface AgentStreamHandlers {
  onConversation?: (c: AgentEventConversation) => void;
  onDelta?: (text: string) => void;
  onTool?: (part: AgentToolPart) => void;
  onApproval?: (part: AgentApprovalPart) => void;
  signal?: AbortSignal;
}

export async function streamAgent(
  body: AgentRunBody,
  handlers: AgentStreamHandlers,
): Promise<AgentEventDone> {
  const { signal } = handlers;
  const stream = await apiPostStream('/agent/stream', body, signal ? { signal } : undefined);
  let done: AgentEventDone | undefined;
  try {
    for await (const event of parseSse(stream)) {
      const data = parseData(event.data);
      if (event.event === 'conversation') {
        handlers.onConversation?.(data as AgentEventConversation);
      } else if (event.event === 'delta') {
        const { text } = data as { text?: unknown };
        if (typeof text === 'string' && text !== '') handlers.onDelta?.(text);
      } else if (event.event === 'tool') {
        handlers.onTool?.(data as AgentToolPart);
      } else if (event.event === 'approval') {
        handlers.onApproval?.(data as AgentApprovalPart);
      } else if (event.event === 'done') {
        done = data as AgentEventDone;
      } else if (event.event === 'error') {
        const failure = data as Partial<LlmStreamError>;
        throw new ApiError(
          502,
          typeof failure.code === 'string' ? failure.code : 'stream_error',
          typeof failure.message === 'string' ? failure.message : 'The reply failed.',
        );
      }
    }
  } catch (err) {
    if (err instanceof ApiError || signal?.aborted) throw err;
    throw new ApiError(0, 'network', 'The connection dropped while the reply was arriving.');
  }
  if (!done) {
    throw new ApiError(0, 'stream_ended', 'The connection closed before the reply finished.');
  }
  return done;
}

export interface LlmStreamHandlers {
  onDelta: (text: string) => void;
  signal?: AbortSignal;
}

export async function streamLlm(
  body: LlmCompleteBody,
  handlers: LlmStreamHandlers,
): Promise<LlmStreamDone> {
  const { signal, onDelta } = handlers;
  const stream = await apiPostStream('/llm/stream', body, signal ? { signal } : undefined);
  let done: LlmStreamDone | undefined;
  try {
    for await (const event of parseSse(stream)) {
      const data = parseData(event.data);
      if (event.event === 'delta') {
        const { text } = data as Partial<LlmStreamDelta>;
        if (typeof text === 'string' && text !== '') onDelta(text);
      } else if (event.event === 'done') {
        done = data as LlmStreamDone;
      } else if (event.event === 'error') {
        const failure = data as Partial<LlmStreamError>;
        throw new ApiError(
          502,
          typeof failure.code === 'string' ? failure.code : 'stream_error',
          typeof failure.message === 'string' ? failure.message : 'The reply failed.',
        );
      }
    }
  } catch (err) {
    if (err instanceof ApiError || signal?.aborted) throw err;
    throw new ApiError(0, 'network', 'The connection dropped while the reply was arriving.');
  }
  if (!done) {
    throw new ApiError(0, 'stream_ended', 'The connection closed before the reply finished.');
  }
  return done;
}

function parseData(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
