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
import { KitBlock, KitSection, useKitLoading } from '../KitParts';

/* The border beam: a dotted light running round a surface while it works. Each specimen starts
   still (a running beam is aria-busy, which reads as "this page is loading"), and runs when its
   button is pressed or the page's "Preview loading states" switch is on.

   The mood block is the opt-in sensor: off until its switch is turned on here, and on in no app. */
export function BeamSection() {
  const loading = useKitLoading();
  const [working, setWorking] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [sense, setSense] = useState(false);
  const [moodRun, setMoodRun] = useState(false);
  const mood = useReaderMood(sense);

  return (
    <KitSection
      id="beam"
      title="Border beam"
      intro="A dotted light that runs round a surface while something is being made for it. Still under reduced motion."
    >
      <KitBlock title="Working">
        <Stack gap={3}>
          <BorderBeam surface pad="md" active={working || loading}>
            <Stack gap={2}>
              <Text weight="semibold">Quarterly report</Text>
              <Text tone="muted">
                {working || loading ? 'Building the charts' : 'Ready to build'}
              </Text>
            </Stack>
          </BorderBeam>
          <Cluster>
            <Button size="sm" variant="outline" onClick={() => setWorking((w) => !w)}>
              {working ? 'Stop building' : 'Build report'}
            </Button>
          </Cluster>
        </Stack>
      </KitBlock>

      <KitBlock title="An answer being written">
        <Stack gap={3}>
          <BorderBeam surface pad="sm" active={answering || loading}>
            <ChatMessage from="assistant" streaming={answering || loading}>
              {answering || loading ? (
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

      <KitBlock
        title="Calms down for a frustrated reader"
        note="Opt-in. Counts rage clicks, scrolling back and forth and repeated errors on this device only; nothing is stored or sent."
      >
        <Stack gap={3}>
          <Switch label="Sense mood" checked={sense} onCheckedChange={setSense} />
          <BorderBeam surface pad="md" active={moodRun || loading} sense={sense}>
            <Stack gap={2}>
              <Text weight="semibold">Opening times</Text>
              <Text tone="muted">
                {moodRun || loading ? 'Checking the menu graph' : 'Ready to answer'}
              </Text>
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
            {sense ? (mood === 'strained' ? 'Calm: reader seems frustrated' : 'Steady') : 'Off'}
          </Text>
        </Stack>
      </KitBlock>
    </KitSection>
  );
}
