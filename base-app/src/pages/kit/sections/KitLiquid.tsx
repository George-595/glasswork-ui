import { useState } from 'react';
import { Card, Cluster, Liquid, Stack, Text } from '~/core/ui';
import lake from '../assets/lake.jpg';
import silk from '../assets/silk.jpg';
import { KitBlock, KitSection } from '../KitParts';

/* Section: Liquid Glass. The kit's glass engine and its Liquid controls laid over pictures,
   where a bend shows. Drag the slider or hold the switch: the thumb lifts into a lens that
   bends what is under it. */

const glyph = (d: string) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={d} />
  </svg>
);

const TABS = [
  {
    value: 'home',
    label: 'Home',
    icon: glyph('M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z'),
  },
  {
    value: 'search',
    label: 'Search',
    icon: glyph('M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zm5-2 4 4'),
  },
  {
    value: 'library',
    label: 'Library',
    icon: glyph('m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5'),
  },
];

const RANGES = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
];

export function LiquidSection() {
  const [tab, setTab] = useState('home');
  const [range, setRange] = useState('week');
  const [on, setOn] = useState(true);
  const [level, setLevel] = useState(40);
  return (
    <KitSection
      id="liquid"
      title="Liquid Glass"
      intro="Glass that bends, frosts and lights what is behind it, as iOS 26 does: in Chrome it bends the live page through a curved rim, in Safari it frosts and lights it. Every glass surface in the kit is made of it."
    >
      <KitBlock
        title="Over a picture"
        note="Hold a tab, the switch or the slider: it lifts into a lens."
        wide
      >
        <Liquid.Backdrop src={silk}>
          <Liquid.TabBar aria-label="Sections" items={TABS} value={tab} onValueChange={setTab} />
          <Cluster gap={4} justify="center">
            <Liquid.Switch aria-label="Wi-Fi" checked={on} onCheckedChange={setOn} />
            <Liquid.SegmentedControl
              aria-label="Range"
              items={RANGES}
              value={range}
              onValueChange={setRange}
            />
            <Liquid.Button>Continue</Liquid.Button>
          </Cluster>
          <Liquid.Slider aria-label="Volume" value={level} onValueChange={setLevel} />
        </Liquid.Backdrop>
      </KitBlock>
      <KitBlock title="The two glasses" note="Regular frosts, clear lets the picture through." wide>
        <Liquid.Backdrop src={lake} ratio="21 / 9">
          <Cluster gap={3} justify="center">
            <Liquid.Pane variant="regular" interactive>
              <Text weight="semibold">Regular</Text>
            </Liquid.Pane>
            <Liquid.Pane variant="clear" interactive>
              <Text weight="semibold">Clear</Text>
            </Liquid.Pane>
          </Cluster>
        </Liquid.Backdrop>
      </KitBlock>
      <KitBlock
        title="Kit surfaces"
        note="A card, a menu, a dialog: the same engine, on the kit's own fill colours, so text stays AA."
      >
        <Liquid.Backdrop src={silk} ratio="4 / 3">
          <Card padding="md">
            <Stack gap={1}>
              <Text weight="semibold">Your week in numbers</Text>
              <Text tone="muted">Visits up 38% on last week.</Text>
            </Stack>
          </Card>
        </Liquid.Backdrop>
      </KitBlock>
    </KitSection>
  );
}
