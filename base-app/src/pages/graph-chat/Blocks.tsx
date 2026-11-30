import { useState } from 'react';
import {
  ApprovalCard,
  type ApprovalDecision,
  Badge,
  Button,
  Card,
  CardTitle,
  Cluster,
  DescriptionList,
  FollowUps,
  Grid,
  Stack,
  Tabs,
  Text,
} from '~/core/ui';
import type { Block, ItemCard } from './engine/spec';

/* One kit component per block kind. The assistant never answers with a wall of text: it returns
   blocks (engine/spec.ts), every one checked against the graph, and this file alone decides how
   each is drawn. */

const money = (n: number) => `£${n.toFixed(2)}`;

type Of<K extends Block['kind']> = Extract<Block, { kind: K }>;

function Item({ item }: { item: ItemCard }) {
  return (
    <Card padding="sm">
      <Stack gap={2}>
        <Cluster justify="between" align="baseline" gap={3} nowrap>
          <CardTitle as="h4">{item.name}</CardTitle>
          <Text size="mono">{money(item.price)}</Text>
        </Cluster>
        <Text size="small" tone="muted">
          {item.blurb}
        </Text>
        {item.diets.length + item.allergens.length > 0 && (
          <Cluster gap={1}>
            {item.diets.map((d) => (
              <Badge key={d} variant="success">
                {d}
              </Badge>
            ))}
            {item.allergens.map((a) => (
              <Badge key={a} variant="warning" appearance="outline">
                Contains {a.toLowerCase()}
              </Badge>
            ))}
          </Cluster>
        )}
      </Stack>
    </Card>
  );
}

function Slots({ block, onHeld }: { block: Of<'slots'>; onHeld: (when: string) => void }) {
  const [pick, setPick] = useState<string | null>(null);
  const [decision, setDecision] = useState<ApprovalDecision | undefined>();
  const chosen = block.slots.find((s) => s.id === pick);
  if (block.slots.length === 0) {
    return (
      <Text>
        No tables for {block.people} left on {block.day}. Try another day.
      </Text>
    );
  }
  return (
    <Stack gap={3}>
      <Card padding="sm">
        <Stack gap={2}>
          <CardTitle as="h4">
            {block.day}, table for {block.people}
          </CardTitle>
          <Cluster gap={2} role="group" aria-label="Free times">
            {block.slots.map((s) => (
              <Button
                key={s.id}
                size="sm"
                variant={pick === s.id ? 'primary' : 'outline'}
                aria-pressed={pick === s.id}
                disabled={decision !== undefined}
                onClick={() => setPick(s.id)}
              >
                {s.time}
              </Button>
            ))}
          </Cluster>
        </Stack>
      </Card>
      {chosen && (
        <ApprovalCard
          title={`Hold ${block.day} at ${chosen.time} for ${block.people}?`}
          description="Nothing is booked until you say yes."
          details={[
            { term: 'Table', detail: `${block.people} people` },
            { term: 'Held for', detail: '15 minutes' },
          ]}
          approveLabel="Hold table"
          denyLabel="Not now"
          decision={decision}
          resolvedNote={decision === 'approved' ? 'demo: nothing was sent' : undefined}
          shortcuts={false}
          onApprove={() => {
            setDecision('approved');
            onHeld(`${block.day} ${chosen.time}`);
          }}
          onDeny={() => setDecision('denied')}
        />
      )}
    </Stack>
  );
}

function Hours({ block }: { block: Of<'hours'> }) {
  const today = block.days.find((d) => d.today);
  return (
    <Card padding="sm">
      <Stack gap={2}>
        <Cluster justify="between" gap={2}>
          <CardTitle as="h4">Opening hours</CardTitle>
          {today && (
            <Badge variant={today.open ? 'success' : 'danger'}>
              {today.open ? `Open today ${today.from}–${today.to}` : 'Closed today'}
            </Badge>
          )}
        </Cluster>
        <DescriptionList
          columns={2}
          items={block.days.map((d) => ({
            term: d.today ? `${d.label} (today)` : d.label,
            detail: d.open ? `${d.from}–${d.to}` : 'Closed',
          }))}
        />
      </Stack>
    </Card>
  );
}

function Places({ block }: { block: Of<'map'> }) {
  return (
    <Card padding="sm">
      <Stack gap={2}>
        <CardTitle as="h4">{block.address}</CardTitle>
        <DescriptionList
          items={block.places
            .filter((p) => !p.main)
            .map((p) => ({
              term: p.label,
              detail: [p.walk === undefined ? null : `${p.walk} min walk`, p.note]
                .filter(Boolean)
                .join(' · '),
            }))}
        />
      </Stack>
    </Card>
  );
}

function Compare({ block }: { block: Of<'compare'> }) {
  const table = (
    <DescriptionList
      items={block.rows.map((row, r) => ({
        term:
          r === block.highlight ? (
            <Cluster gap={2}>
              {row}
              <Badge variant="warning">What you asked</Badge>
            </Cluster>
          ) : (
            row
          ),
        detail: (
          <Stack gap={0}>
            {block.columns.map((c) => (
              <Text key={c.id}>
                {c.name}: {c.values[r]}
              </Text>
            ))}
          </Stack>
        ),
      }))}
    />
  );
  return (
    <Card padding="sm">
      <Tabs
        label={block.title}
        defaultValue="compare"
        tabs={[
          { id: 'compare', label: 'Compare', content: table },
          ...block.cards.map((c) => ({ id: c.id, label: c.name, content: <Item item={c} /> })),
        ]}
      />
    </Card>
  );
}

export function Blocks({
  blocks,
  onAsk,
  onHeld,
}: {
  blocks: readonly Block[];
  onAsk: (question: string) => void;
  onHeld: (when: string) => void;
}) {
  return (
    <Stack gap={3}>
      {blocks.map((b, i) => {
        const key = `${b.kind}-${i}`;
        switch (b.kind) {
          case 'text':
            return <Text key={key}>{b.text}</Text>;
          case 'items':
            return (
              <Stack key={key} as="section" gap={2} aria-label={b.title}>
                <Text size="label" tone="muted">
                  {b.title}
                </Text>
                <Grid cols={{ base: 1, sm: 2 }} gap={2}>
                  {b.items.map((it) => (
                    <Item key={it.id} item={it} />
                  ))}
                </Grid>
              </Stack>
            );
          case 'compare':
            return <Compare key={key} block={b} />;
          case 'slots':
            return <Slots key={key} block={b} onHeld={onHeld} />;
          case 'hours':
            return <Hours key={key} block={b} />;
          case 'map':
            return <Places key={key} block={b} />;
          case 'faq':
            return (
              <Card key={key} padding="sm">
                <Stack gap={1}>
                  <CardTitle as="h4">{b.title}</CardTitle>
                  <Text>{b.answer}</Text>
                </Stack>
              </Card>
            );
          case 'handoff':
            return (
              <Card key={key} variant="sunken" padding="sm">
                <Stack gap={1}>
                  <Text>{b.reason}</Text>
                  <Text tone="muted">
                    Ask the team: {b.phone} or {b.email}
                  </Text>
                </Stack>
              </Card>
            );
          case 'suggestions':
            return <FollowUps key={key} items={b.items} onPick={onAsk} label="Ask next" />;
        }
        return null;
      })}
    </Stack>
  );
}
