import type { ApprovalText } from '../actions/define.ts';
import type { LlmProvider, LlmToolCall } from '../llm/types.ts';
import type { AppVisual } from '../register.ts';

/* The assistant's storage and wire types. The app keeps the tables; it implements
   `AssistantStore` over them. Everything else here is what the loop stores in a message's
   `content` and what the page is sent. */

/** The wire shapes the page reads (`AgentMessage` and friends in an app's shared types). */
export type AssistantToolStatus = 'running' | 'done' | 'failed' | 'denied';
export interface AssistantToolPart {
  type: 'tool';
  callId: string;
  name: string;
  /** The action's human name ("Search transactions"). */
  title: string;
  status: AssistantToolStatus;
  summary?: string;
  visual?: AppVisual;
  /** For a visual tool: its input, which "Pin to Views" saves as the view's spec. */
  input?: Record<string, unknown>;
}
export interface AssistantApprovalPart {
  type: 'approval';
  callId: string;
  name: string;
  title: string;
  description?: string;
  details: { term: string; detail: string }[];
  destructive: boolean;
  decision?: 'approved' | 'denied';
}
export type AssistantPart =
  | { type: 'text'; text: string }
  | AssistantToolPart
  | AssistantApprovalPart;
export interface AssistantMessage {
  id: string;
  from: 'user' | 'assistant';
  at: string;
  parts: AssistantPart[];
  model?: string;
  /** The person pressed Stop while this reply was arriving. */
  stopped?: boolean;
}
export interface AssistantConversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** An action is waiting for the person's approval. */
  pending: boolean;
}

/** What the person is looking at, sent with a message so "this one" means something. */
export interface AssistantContext {
  path: string;
  title?: string;
  selection?: { kind: string; id: string; label?: string };
}

export interface AssistantRunInput {
  /** Omit to start a new conversation. */
  conversationId?: string;
  message?: string;
  /** The answer to a pending approval (instead of, or before, a message). */
  decision?: { callId: string; approve: boolean };
  context?: AssistantContext;
  provider?: LlmProvider;
}

export interface AssistantSink {
  send(
    event: 'conversation' | 'delta' | 'tool' | 'approval' | 'done',
    data: unknown,
  ): Promise<void>;
}

/* The rows. `content` and `pending` are JSON text the loop writes and reads; the store never
   looks inside. */
export interface ConversationRecord {
  id: string;
  userId: string;
  title: string;
  /** JSON of the run waiting for an approval, or null. */
  pending: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface MessageRecord {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  /** JSON blocks. */
  content: string;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  createdAt: string;
}

/** The calls the loop makes. Every query is scoped by the owner, so another person's
    conversation id finds nothing. */
export interface AssistantStore {
  insertConversation(c: { id: string; userId: string; title: string; at: Date }): Promise<void>;
  findConversation(userId: string, id: string): Promise<ConversationRecord | null>;
  /** A person's conversations, most recently active first. */
  listConversations(userId: string, limit: number): Promise<ConversationRecord[]>;
  /** False when the conversation is not the person's. */
  renameConversation(userId: string, id: string, title: string, at: Date): Promise<boolean>;
  /** Records activity (and the pending state, null to clear it). */
  touchConversation(id: string, pending: string | null, at: Date): Promise<void>;
  /** False when the conversation is not the person's. Takes its messages with it. */
  deleteConversation(userId: string, id: string): Promise<boolean>;
  insertMessage(m: {
    id: string;
    conversationId: string;
    role: 'user' | 'assistant';
    content: string;
    model?: string | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
    at: Date;
  }): Promise<void>;
  /** Every message of a conversation, oldest first. */
  listMessages(conversationId: string): Promise<MessageRecord[]>;
  deleteMessage(id: string): Promise<void>;
  /** Clears `pending` only if it still holds exactly `expected`; true for the one caller that
      wins (a double click or a second tab gets false and must not run the action again). */
  claimPending(id: string, expected: string, at: Date): Promise<boolean>;
  /** Puts a claimed approval back, in one statement: only if nothing is pending now and the
      conversation still has exactly `messages` messages (nothing was said since). Optional, so a
      store written before it still works: the loop then checks and writes in two steps. */
  restorePending?(id: string, pending: string, messages: number, at: Date): Promise<boolean>;
}

/* What is stored in a message's `content`: the neutral blocks the providers take, a result's
   `display` (what the page showed), and a `stopped` marker. Display and markers are stripped
   before the history goes to the model. */
export interface ToolDisplay {
  status: 'done' | 'failed' | 'denied';
  summary?: string;
  visual?: AppVisual;
  approval?: ApprovalText & { destructive: boolean; decision: 'approved' | 'denied' };
}
export type StoredBlock =
  | { type: 'text'; text: string }
  | {
      type: 'tool_use';
      id: string;
      name: string;
      input: Record<string, unknown>;
      signature?: string;
    }
  | {
      type: 'tool_result';
      toolUseId: string;
      name: string;
      content: string;
      isError?: boolean;
      display?: ToolDisplay;
    }
  | { type: 'stopped' };

/* A run that stopped for an approval: the turn's calls, the results so far, and which call
   waits. Kept in the conversation's `pending` until the person decides (or moves on). */
export interface Pending {
  calls: LlmToolCall[];
  results: StoredBlock[];
  index: number;
  approval: ApprovalText & { destructive: boolean };
}
