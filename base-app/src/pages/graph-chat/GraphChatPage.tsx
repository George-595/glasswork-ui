import { useId, useMemo, useState } from 'react';
import {
  Accordion,
  AssistantLayout,
  Badge,
  Button,
  Card,
  CardTitle,
  ChatMessage,
  Cluster,
  Composer,
  Grid,
  Heading,
  HighlightedText,
  type MarkTone,
  NetworkGraph,
  Page,
  RecognisedTerms,
  Show,
  Stack,
  Text,
  type TextMark,
  ToolChip,
} from '~/core/ui';
import { Blocks } from './Blocks';
import { type Answer, answer } from './engine/answer';
import { type Entity, recognise } from './engine/entities';
import { edges, nodes } from './engine/larch-and-loaf';
import { KeywordPlanner } from './engine/planner';
import { MemoryGraphStore } from './engine/store';
import type { NodeType } from './engine/types';

/* A website assistant that answers only from a small knowledge graph (a made-up café), with no
   model and no API key: a keyword planner picks one typed graph query, the answer comes back as
   UI blocks, and every block is checked against the graph before it is drawn. The question is
   marked up as it is typed (HighlightedText, RecognisedTerms) and every answer ends in follow-ups
   that are proven answerable (FollowUps). "Behind the answer" shows the query and the records. */

const graph = new MemoryGraphStore(nodes, edges);
const planner = new KeywordPlanner(graph);
const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const CAFE = 'Larch & Loaf';

const STARTERS = [
  "Anything vegan that's nut-free?",
  'Flat white or oat latte, which is stronger?',
  'Book a table for 4 on Saturday',
  'Where can I park?',
  'Are you open now?',
] as const;

/* What each kind of thing in the graph looks like when it is recognised in a question. */
const TONE: Record<Entity['type'], MarkTone> = {
  item: 'entity',
  day: 'value',
  people: 'value',
  diet: 'positive',
  allergen: 'caution',
  business: 'entity',
  category: 'entity',
  slot: 'value',
  place: 'entity',
  faq: 'entity',
  event: 'entity',
};

const marks = (entities: readonly Entity[]): TextMark[] =>
  entities.map((e) => ({
    start: e.start,
    end: e.end,
    tone: TONE[e.type],
    title: `${e.type}: ${e.label}`,
  }));

const GROUPS: NodeType[] = [
  'business',
  'item',
  'category',
  'diet',
  'allergen',
  'day',
  'slot',
  'place',
  'faq',
];
const GROUP_NAMES = [
  'Café',
  'Menu item',
  'Category',
  'Diet',
  'Allergen',
  'Day',
  'Table time',
  'Place',
  'FAQ',
];

interface Message {
  id: number;
  from: 'user' | 'assistant';
  text?: string;
  answer?: Answer;
}

function Behind({ a, titled = true }: { a: Answer | undefined; titled?: boolean }) {
  const titleId = useId();
  const net = useMemo(() => {
    if (!a?.trace) return null;
    const used = a.trace.nodes
      .map((id) => graph.node(id))
      .filter((n) => n !== undefined)
      .map((n) => ({
        id: n.id,
        label: n.type === 'slot' ? `${n.id.slice(0, 3)} ${n.label}` : n.label,
        group: GROUPS.indexOf(n.type),
      }));
    return { nodes: used, links: a.trace.edges.map((e) => ({ source: e.from, target: e.to })) };
  }, [a]);

  return (
    <Stack as="section" gap={3} aria-labelledby={titled ? titleId : undefined}>
      <Card padding="md">
        <Stack gap={3}>
          <Cluster justify="between" gap={2}>
            {titled && (
              <Heading level={2} size={4} id={titleId}>
                Behind the answer
              </Heading>
            )}
            {a &&
              (a.log.answered ? (
                <Badge variant="success">Checked against the graph</Badge>
              ) : (
                <Badge variant="warning">Passed to staff</Badge>
              ))}
          </Cluster>
          {!a ? (
            <Text tone="muted">
              Ask something and this shows the graph query that answered it and the records it used.
            </Text>
          ) : a.call ? (
            <ToolChip
              name={a.call.tool}
              status="done"
              args={Object.fromEntries(
                Object.entries(a.call.args).filter(([, v]) => v !== undefined),
              )}
              summary={
                a.trace
                  ? `${a.trace.nodes.length} records, ${a.trace.edges.length} links`
                  : undefined
              }
              defaultOpen
            />
          ) : (
            <Text tone="muted">No graph query fits this question, so nothing is guessed.</Text>
          )}
          {a && a.log.problems.length > 0 && (
            <Stack as="ul" gap={1}>
              {a.log.problems.map((p) => (
                <Text key={p} as="li" size="small" tone="danger">
                  {p}
                </Text>
              ))}
            </Stack>
          )}
        </Stack>
      </Card>
      {net && net.nodes.length > 0 && (
        <NetworkGraph
          title="Records this answer used"
          description="Each dot is one fact from the café's graph; lines are how they connect."
          nodes={net.nodes}
          links={net.links}
          groups={GROUP_NAMES}
          height={320}
        />
      )}
    </Stack>
  );
}

function QuestionLog({ log }: { log: readonly Answer['log'][] }) {
  if (log.length === 0) return null;
  return (
    <Card padding="md">
      <Stack gap={2}>
        <CardTitle as="h2">Owner's question log</CardTitle>
        <Stack as="ul" gap={1}>
          {log.map((l) => (
            <li key={l.at + l.question}>
              <Cluster justify="between" gap={2} nowrap>
                <Text size="small" truncate>
                  {l.question}
                </Text>
                <Badge variant={l.answered ? 'neutral' : 'warning'}>
                  {l.answered ? l.tool : 'unanswered'}
                </Badge>
              </Cluster>
            </li>
          ))}
        </Stack>
      </Stack>
    </Card>
  );
}

export default function GraphChatPage({ now }: { now?: () => Date } = {}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [log, setLog] = useState<Answer['log'][]>([]);
  const [draft, setDraft] = useState('');
  const draftEntities = useMemo(() => recognise(graph, draft), [draft]);

  const ask = (question: string) => {
    const q = question.trim();
    if (!q) return;
    setDraft('');
    const at = now?.() ?? new Date();
    const a = answer(graph, planner, q, { todayId: WEEK[at.getDay()] ?? 'mon', now: at });
    const id = messages.length;
    setMessages([
      ...messages,
      { id, from: 'user', text: q },
      { id: id + 1, from: 'assistant', answer: a },
    ]);
    setSelected(id + 1);
    setLog((l) => [a.log, ...l].slice(0, 6));
  };
  const held = (when: string) =>
    setMessages((m) => [
      ...m,
      { id: m.length, from: 'assistant', text: `Held ${when}. (Demo: nothing was sent.)` },
    ]);

  const current = messages.find((m) => m.id === selected)?.answer;

  return (
    <Page
      title="Graph chat"
      description={`${CAFE}, a made-up café, answering only from its own knowledge graph. No AI model, no API key.`}
    >
      <Grid cols={{ base: 1, lg: 3 }} gap={4} align="start">
        <Stack gap={2} className="lg:col-span-2">
          <Heading level={2} className="sr-only">
            Chat with {CAFE}
          </Heading>
          <AssistantLayout
            threadLabel={`Chat with ${CAFE}`}
            empty={messages.length === 0}
            emptyTitle={`Ask ${CAFE}`}
            emptyDescription="Menu, allergens, tables, opening times or finding us. Answers come only from the café's own records."
            suggestions={STARTERS}
            onSuggestion={ask}
            notice={
              draftEntities.length > 0 ? (
                <RecognisedTerms
                  terms={draftEntities.map((e) => ({
                    key: `${e.start}`,
                    label: e.label,
                    tone: TONE[e.type],
                  }))}
                />
              ) : null
            }
            composer={
              <Composer
                value={draft}
                onValueChange={setDraft}
                onSend={ask}
                label={`Ask ${CAFE}`}
                placeholder="Ask about the menu, a table or finding us"
                maxLength={300}
              />
            }
          >
            {messages.map((m) =>
              m.from === 'user' ? (
                <ChatMessage key={m.id} from="user" name="You" markdown={false} copyable={false}>
                  <Text>
                    <HighlightedText
                      text={m.text ?? ''}
                      marks={marks(recognise(graph, m.text ?? ''))}
                    />
                  </Text>
                </ChatMessage>
              ) : (
                <ChatMessage
                  key={m.id}
                  from="assistant"
                  name={CAFE}
                  markdown={false}
                  copyable={false}
                >
                  {m.answer ? (
                    <Stack gap={2}>
                      <Blocks blocks={m.answer.blocks} onAsk={ask} onHeld={held} />
                      <Cluster>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-pressed={selected === m.id}
                          onClick={() => setSelected(m.id)}
                        >
                          {selected === m.id ? 'Shown in Behind the answer' : 'How I found this'}
                        </Button>
                      </Cluster>
                    </Stack>
                  ) : (
                    <Text>{m.text}</Text>
                  )}
                </ChatMessage>
              ),
            )}
          </AssistantLayout>
        </Stack>
        <Stack gap={3}>
          <Show from="lg">
            <Stack gap={3}>
              <Behind a={current} />
              <QuestionLog log={log} />
            </Stack>
          </Show>
          {/* On a phone the chat gets the screen; how each answer was found folds away below it. */}
          <Show below="lg">
            <Accordion
              items={[
                {
                  id: 'behind',
                  title: 'Behind the answer',
                  icon: 'branch',
                  meta: current?.call?.tool,
                  content: (
                    <Stack gap={3}>
                      <Behind a={current} titled={false} />
                      <QuestionLog log={log} />
                    </Stack>
                  ),
                },
              ]}
            />
          </Show>
        </Stack>
      </Grid>
    </Page>
  );
}
