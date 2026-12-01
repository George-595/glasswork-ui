import type { AgentMessage, AgentToolPart } from '~/core/api';
import {
  AgentVisualView,
  ApprovalCard,
  ChatMessage,
  Notice,
  Stack,
  Text,
  Thinking,
  ToolChip,
} from '~/core/ui';
import { type AgentChat, isVisualTool, textOf } from './useAgentChat';

function ToolPart({ chat, part: p }: { chat: AgentChat; part: AgentToolPart }) {
  if (p.status === 'denied') return null;
  return (
    <Stack gap={2}>
      <ToolChip name={p.title} status={p.status} summary={p.summary} />
      {p.visual && (
        <AgentVisualView
          visual={p.visual}
          {...(p.input && isVisualTool(p.name)
            ? {
                onPin: () => void chat.pin(p),
                pinned: chat.pins[p.callId] === 'pinned',
                pinning: chat.pins[p.callId] === 'pinning',
              }
            : {})}
        />
      )}
    </Stack>
  );
}

function ReplyParts({ chat, message: m }: { chat: AgentChat; message: AgentMessage }) {
  return (
    <Stack gap={2}>
      {m.parts.map((p, j) => {
        if (p.type === 'text')
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: text parts have no id and never reorder
            <Text key={`t${j}`} preserveLines>
              {p.text}
            </Text>
          );
        if (p.type === 'approval')
          return (
            <ApprovalCard
              key={p.callId}
              title={p.title}
              details={p.details}
              destructive={p.destructive}
              decision={p.decision}
              onApprove={() => void chat.decide(m.id, p.callId, true)}
              onDeny={() => void chat.decide(m.id, p.callId, false)}
            />
          );
        return <ToolPart key={p.callId} chat={chat} part={p} />;
      })}
    </Stack>
  );
}

function Reply({
  chat,
  message: m,
  streaming,
  thinking,
}: {
  chat: AgentChat;
  message: AgentMessage;
  streaming: boolean;
  thinking: boolean;
}) {
  return (
    <Stack gap={1}>
      <ChatMessage
        from="assistant"
        name="Assistant"
        timestamp={m.at}
        streaming={streaming}
        copyText={textOf(m)}
      >
        {thinking ? <Thinking active>Thinking</Thinking> : <ReplyParts chat={chat} message={m} />}
      </ChatMessage>
      {m.stopped && <ChatMessage from="system">Stopped</ChatMessage>}
    </Stack>
  );
}

/* AgentThread — the messages of one chat (useAgentChat), drawn with the kit's AI primitives: the
   person's messages, and each reply as text, a ToolChip per action with its visual under it
   (pinnable to Views), and an ApprovalCard when an action waits. "Thinking" shows until the
   first event of a reply. Goes inside an AssistantLayout. */
export function AgentThread({ chat }: { chat: AgentChat }) {
  const { messages, busy } = chat;
  const last = messages.at(-1);
  const waiting = busy && last?.from === 'assistant' && last.parts.length === 0;
  return (
    <>
      {messages.map((m, i) => {
        if (m.from === 'user')
          return (
            <ChatMessage key={m.id} from="user" name="You" timestamp={m.at}>
              {textOf(m)}
            </ChatMessage>
          );
        const streaming = busy && i === messages.length - 1;
        return (
          <Reply
            key={m.id}
            chat={chat}
            message={m}
            streaming={streaming}
            thinking={waiting && streaming}
          />
        );
      })}
    </>
  );
}

/* The line above the composer when a run failed: how to set a model key, or what went wrong. */
export function AgentNotice({ chat, extra }: { chat: AgentChat; extra?: string }) {
  const { failure } = chat;
  if (failure?.kind === 'disabled') {
    return (
      <Notice tone="info" title="The assistant is off here">
        <Text size="small">
          {failure.message}
          {extra ? ` ${extra}` : ''}
        </Text>
      </Notice>
    );
  }
  if (failure?.kind === 'not-configured') {
    return (
      <Notice tone="warning" title="The assistant is not set up yet">
        <Text size="small">
          The server has no model key. Set ANTHROPIC_API_KEY (or GEMINI_API_KEY and
          LLM_PROVIDER=gemini) in base-app/.env, then restart the server.{extra ? ` ${extra}` : ''}
        </Text>
      </Notice>
    );
  }
  if (failure) {
    return (
      <Notice tone="danger" title="The assistant could not answer">
        <Text size="small">{failure.message}</Text>
      </Notice>
    );
  }
  return null;
}
