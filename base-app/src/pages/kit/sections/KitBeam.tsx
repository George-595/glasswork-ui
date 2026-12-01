import { useState } from 'react';
import {
  BorderBeam,
  Button,
  ChatMessage,
  Cluster,
  reportStrain,
  Stack,
  Switch,
  Text,
  Thinking,
  useReaderMood,
} from '~/core/ui';
import { useKitLoading } from '../KitLoading';
import { KitBlock, KitSection } from '../KitParts';

/* The border beam: a dotted light running round a surface while it works. Each specimen starts
   still (a running beam is aria-busy, which reads as "this page is loading"), and runs when its
   button is pressed or the page's "Preview loading states" switch is on.

   The mood block is the opt-in sensor: off until its switch is turned on here, and on in no app. */
function WorkingBlock({ loading }: { loading: boolean }) {
  const [working, setWorking] = useState(false);
  const on = working || loading;
  return (
    <KitBlock title="Working">
      <Stack gap={3}>
        <BorderBeam surface pad="md" active={on}>
          <Stack gap={2}>
            <Text weight="semibold">Quarterly report</Text>
            <Text tone="muted">{on ? 'Building the charts' : 'Ready to build'}</Text>
          </Stack>
        </BorderBeam>
        <Cluster>
          <Button size="sm" variant="outline" onClick={() => setWorking((w) => !w)}>
            {working ? 'Stop building' : 'Build report'}
          </Button>
        </Cluster>
      </Stack>
    </KitBlock>
  );
}

function AnswerBlock({ loading }: { loading: boolean }) {
  const [answering, setAnswering] = useState(false);
  const on = answering || loading;
  return (
    <KitBlock title="An answer being written">
      <Stack gap={3}>
        <BorderBeam surface pad="sm" active={on}>
          <ChatMessage from="assistant" streaming={on}>
            {on ? (
              <Thinking active>Reading the menu graph</Thinking>
            ) : (
              'The café opens at 8 on weekdays and 9 at weekends.'
            )}
          </ChatMessage>
        </BorderBeam>
        <Cluster>
          <Button size="sm" variant="outline" onClick={() => setAnswering((a) => !a)}>
            {answering ? 'Finish the answer' : 'Ask again'}
          </Button>
        </Cluster>
      </Stack>
    </KitBlock>
  );
}

function moodText(sense: boolean, strained: boolean): string {
  if (!sense) return 'Off';
  return strained ? 'Calm: reader seems frustrated' : 'Steady';
}

function MoodBlock({ loading }: { loading: boolean }) {
  const [sense, setSense] = useState(false);
  const [moodRun, setMoodRun] = useState(false);
  const mood = useReaderMood(sense);
  const on = moodRun || loading;
  return (
    <KitBlock
      title="Calms down for a frustrated reader"
      note="Opt-in. Counts rage clicks, scrolling back and forth and repeated errors on this device only; nothing is stored or sent."
    >
      <Stack gap={3}>
        <Switch label="Sense mood" checked={sense} onCheckedChange={setSense} />
        <BorderBeam surface pad="md" active={on} sense={sense}>
          <Stack gap={2}>
            <Text weight="semibold">Opening times</Text>
            <Text tone="muted">{on ? 'Checking the menu graph' : 'Ready to answer'}</Text>
          </Stack>
        </BorderBeam>
        <Cluster gap={2}>
          <Button size="sm" variant="outline" onClick={() => setMoodRun((r) => !r)}>
            {moodRun ? 'Stop the beam' : 'Run the beam'}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!sense}
            onClick={() => {
              reportStrain();
              reportStrain();
            }}
          >
            Simulate two errors
          </Button>
        </Cluster>
        <Text tone="muted" aria-live="polite">
          {moodText(sense, mood === 'strained')}
        </Text>
      </Stack>
    </KitBlock>
  );
}

export function BeamSection() {
  const loading = useKitLoading();
  return (
    <KitSection
      id="beam"
      title="Border beam"
      intro="A dotted light that runs round a surface while something is being made for it. Still under reduced motion."
    >
      <WorkingBlock loading={loading} />
      <AnswerBlock loading={loading} />
      <MoodBlock loading={loading} />
    </KitSection>
  );
}
