import { parseSse } from '~/core/utils';
import type {
  AgentApprovalPart,
  AgentEventConversation,
  AgentEventDone,
  AgentRunBody,
  AgentToolPart,
  LlmCompleteBody,
  LlmStreamDone,
  LlmStreamError,
} from '../../../shared/api';
import { ApiError, apiPostStream } from './client';

/* The two streaming calls (the assistant and the model's reply), kept out of `endpoints.ts` so
   the first load does not carry the SSE reading: `api.agentStream` and `api.llmStream` import
   this on first use. */

/** POSTs `body` and hands each event to `onEvent`, resolving with the closing `done` event. An
    `error` event, a dropped connection and a stream that ends without `done` are ApiErrors. */
async function readEvents<D>(
  path: `/${string}`,
  body: unknown,
  signal: AbortSignal | undefined,
  onEvent: (name: string, data: Record<string, unknown>) => void,
): Promise<D> {
  const stream = await apiPostStream(path, body, signal ? { signal } : undefined);
  let done: D | undefined;
  try {
    for await (const event of parseSse(stream)) {
      const data = parseData(event.data);
      if (event.event === 'done') {
        done = data as D;
      } else if (event.event === 'error') {
        const failure = data as Partial<LlmStreamError>;
        throw new ApiError(
          502,
          typeof failure.code === 'string' ? failure.code : 'stream_error',
          typeof failure.message === 'string' ? failure.message : 'The reply failed.',
        );
      } else {
        onEvent(event.event, data);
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

export interface AgentStreamHandlers {
  onConversation?: (c: AgentEventConversation) => void;
  onDelta?: (text: string) => void;
  onTool?: (part: AgentToolPart) => void;
  onApproval?: (part: AgentApprovalPart) => void;
  signal?: AbortSignal;
}

export function streamAgent(
  body: AgentRunBody,
  handlers: AgentStreamHandlers,
): Promise<AgentEventDone> {
  return readEvents<AgentEventDone>('/agent/stream', body, handlers.signal, (name, data) => {
    if (name === 'conversation') {
      handlers.onConversation?.(data as unknown as AgentEventConversation);
    } else if (name === 'delta') {
      if (typeof data.text === 'string' && data.text !== '') handlers.onDelta?.(data.text);
    } else if (name === 'tool') {
      handlers.onTool?.(data as unknown as AgentToolPart);
    } else if (name === 'approval') {
      handlers.onApproval?.(data as unknown as AgentApprovalPart);
    }
  });
}

export interface LlmStreamHandlers {
  onDelta: (text: string) => void;
  signal?: AbortSignal;
}

export function streamLlm(
  body: LlmCompleteBody,
  { onDelta, signal }: LlmStreamHandlers,
): Promise<LlmStreamDone> {
  return readEvents<LlmStreamDone>('/llm/stream', body, signal, (name, data) => {
    if (name === 'delta' && typeof data.text === 'string' && data.text !== '') onDelta(data.text);
  });
}

function parseData(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
