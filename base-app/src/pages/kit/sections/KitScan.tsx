import { useEffect, useMemo, useState } from 'react';
import { Cluster, type PlanScanFallback, SegmentedControl, Switch, Text } from '~/core/ui';
import { demoScan } from '../demo-scan';

/* The scan under the 3D plan, to try on a real device: a made-up one, in several sizes. */

const SIZES = [
  { value: '20000', label: '20 thousand' },
  { value: '200000', label: '200 thousand' },
  { value: '600000', label: '600 thousand' },
];

const WHY: Record<PlanScanFallback, string> = {
  no_webgl2: 'This device cannot draw a scan.',
  too_big: 'The scan is too big for this device.',
  bad_data: 'The scan could not be read.',
  context_lost: 'The graphics were interrupted.',
  context_busy: 'Another picture on the page is using the graphics.',
  no_colours: 'The colours of the page could not be read.',
  no_worker: 'The scan could not be sorted.',
};

/* Frames the page got in the last second: drag the picture and watch it. */
function FrameRate() {
  const [rate, setRate] = useState<number | null>(null);
  useEffect(() => {
    let frames = 0;
    let since = performance.now();
    let handle = 0;
    const tick = (now: number) => {
      frames++;
      if (now - since >= 1000) {
        setRate(Math.round((frames * 1000) / (now - since)));
        frames = 0;
        since = now;
      }
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, []);
  return (
    <Text as="span" size="small" tone="muted">
      {rate === null ? 'Counting frames…' : `${rate} page frames a second`}
    </Text>
  );
}

export function useScanDemo() {
  const [on, setOn] = useState(false);
  const [size, setSize] = useState('200000');
  const [counting, setCounting] = useState(false);
  const [told, setTold] = useState('');
  const scan = useMemo(() => (on ? demoScan(Number(size)) : null), [on, size]);
  const controls = (
    <Cluster gap={3}>
      <Switch
        label="Made-up scan of the ground floor"
        checked={on}
        onCheckedChange={(next) => {
          setOn(next);
          setTold('');
        }}
      />
      {on && (
        <>
          <SegmentedControl
            label="Splats"
            size="sm"
            value={size}
            onValueChange={(next) => {
              setSize(next);
              setTold('');
            }}
            options={SIZES}
          />
          <Switch label="Count frames" checked={counting} onCheckedChange={setCounting} />
          {counting && <FrameRate />}
          <Text as="span" size="small" role="status">
            {told}
          </Text>
        </>
      )}
    </Cluster>
  );
  return {
    controls,
    scan,
    onScanFallback: (why: PlanScanFallback) => setTold(`Showing the diagram. ${WHY[why]}`),
  };
}
