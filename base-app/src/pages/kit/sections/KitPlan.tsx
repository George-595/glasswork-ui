import { useState } from 'react';
import {
  Button,
  Cluster,
  type PlanCallout,
  PlanEditor,
  type PlanFloor,
  type PlanModel,
  type PlanPoint,
  PlanScene,
  PlanView,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  wallLength,
} from '~/core/ui';
import { DEMO_BUILDING, DEMO_CROWD } from '../demo-data';
import { KitBlock, KitSection } from '../KitParts';
import { useScanDemo } from './KitScan';

/* Section: the floor plan of a small two-floor building, in the read view (press a marker, or
   pick a place) and in the editor. Nothing here is saved: the page holds the edits. */

const ROOMS = [
  { id: 'r-meeting', label: 'Meeting room' },
  { id: 'r-workshop', label: 'Workshop' },
  { id: 'r-office', label: 'Office' },
];

const short = (floor: PlanFloor) =>
  floor.walls.flatMap((w, i) =>
    wallLength(w) < 500
      ? [{ path: `walls[${i}]`, message: `Wall ${i + 1} is shorter than 0.5 m` }]
      : [],
  );

const place = (model: PlanModel, id: string, p: PlanPoint): PlanModel => ({
  ...model,
  markers: model.markers.map((m) => (m.id === id ? { ...m, ...p } : m)),
});

/* The same plan with things as they are now: lamps glowing, the entrance locked, a room that just
   saw movement, another under watch, and a card on the lamp. */
function asNow(model: PlanModel): PlanModel {
  return {
    floors: model.floors.map((floor) => ({
      ...floor,
      openings: floor.openings.map((o) => (o.id === 'entrance' ? { ...o, locked: true } : o)),
      areas: floor.areas.map((a) =>
        a.id === 'meeting'
          ? { ...a, highlight: 1 }
          : a.id === 'workshop'
            ? { ...a, outlined: true }
            : a,
      ),
    })),
    markers: model.markers.map((m) =>
      m.icon === 'lightbulb' && m.on ? { ...m, glow: { role: 'warning-soft', level: 0.8 } } : m,
    ),
  };
}

const CALLOUTS: PlanCallout[] = [
  {
    markerId: 'lamp',
    width: 144,
    height: 56,
    content: (
      <Stack gap={1}>
        <Text as="span" size="small">
          Lamp
        </Text>
        <Text as="span" size="small" tone="muted">
          On, 80 per cent
        </Text>
      </Stack>
    ),
  },
];

/* The same plan in 3D, off until asked for, so the page is measured in its flat form. */
function Scene3D({
  model,
  floorId,
  selected,
  onPress,
  callouts,
}: {
  model: PlanModel;
  floorId: string;
  selected: string | null;
  onPress: (id: string) => void;
  callouts?: readonly PlanCallout[];
}) {
  const [shown, setShown] = useState(false);
  const [every, setEvery] = useState(false);
  const [full, setFull] = useState(false);
  const demo = useScanDemo();
  return (
    <Stack gap={3}>
      <Cluster gap={3}>
        <Switch label="Show 3D" checked={shown} onCheckedChange={setShown} />
        {shown && (
          <>
            <Switch label="Every floor" checked={every} onCheckedChange={setEvery} />
            <Switch label="Full-height walls" checked={full} onCheckedChange={setFull} />
          </>
        )}
      </Cluster>
      {shown && demo.controls}
      {shown && (
        <PlanScene
          label="The plan in 3D"
          model={model}
          floorId={floorId}
          stack={every ? 'all' : 'focus'}
          cut={!full}
          selectedMarkerId={selected}
          countNoun="devices"
          onMarkerPress={onPress}
          callouts={callouts}
          scan={demo.scan}
          onScanFallback={demo.onScanFallback}
          fallback={
            <PlanView
              label="The plan, flat"
              model={model}
              floorId={floorId}
              selectedMarkerId={selected}
              countNoun="devices"
              callouts={callouts}
              onMarkerPress={onPress}
            />
          }
        />
      )}
    </Stack>
  );
}

export function PlanSection() {
  const [model, setModel] = useState(DEMO_BUILDING);
  const [floorId, setFloorId] = useState('ground');
  const [selected, setSelected] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [below, setBelow] = useState(false);
  const [told, setTold] = useState('');
  const [crowded, setCrowded] = useState(false);
  const [rooms, setRooms] = useState(ROOMS);
  const [live, setLive] = useState(false);

  const floor = model.floors.find((f) => f.id === floorId) as PlanFloor;
  const ghost = below
    ? (model.floors.find((f) => f.id !== floorId) as PlanFloor | undefined)
    : null;
  const crowd = crowded ? { ...model, markers: [...model.markers, ...DEMO_CROWD] } : model;
  const viewed = live ? asNow(crowd) : crowd;
  const callouts = live ? CALLOUTS : undefined;
  const marker = model.markers.find((m) => m.id === selected);
  const change = (next: PlanFloor) =>
    setModel((m) => ({ ...m, floors: m.floors.map((f) => (f.id === next.id ? next : f)) }));
  const newRoom = async () => {
    const room = { id: `r-new-${rooms.length}`, label: `New room ${rooms.length - 2}` };
    setRooms((all) => [...all, room]);
    return room;
  };
  return (
    <KitSection
      id="plan"
      title="Floor plan"
      intro="A building's floors in two dimensions, to read and to edit. Sizes are millimetres."
    >
      <KitBlock title="Plan view" note="Press a marker. Zoom, pan and pick need no drag." wide>
        <Stack gap={3}>
          <Cluster gap={3}>
            <SegmentedControl
              label="Floor"
              size="sm"
              value={floorId}
              onValueChange={(v) => {
                setFloorId(v);
                setPicking(false);
              }}
              options={model.floors.map((f) => ({ value: f.id, label: f.label }))}
            />
            <Button
              variant="secondary"
              size="sm"
              disabled={!marker || marker.floorId !== floorId || picking}
              onClick={() => setPicking(true)}
            >
              Move the chosen marker
            </Button>
            <Switch
              label="Show the other floor faintly"
              checked={below}
              onCheckedChange={setBelow}
            />
            <Switch label="Forty more devices" checked={crowded} onCheckedChange={setCrowded} />
            <Switch label="Live states" checked={live} onCheckedChange={setLive} />
          </Cluster>
          <PlanView
            label="Devices on the plan"
            model={viewed}
            floorId={floorId}
            ghost={ghost}
            selectedMarkerId={selected}
            countNoun="devices"
            callouts={callouts}
            onMarkerPress={(id) => {
              setSelected(id);
              const m = viewed.markers.find((p) => p.id === id);
              setTold(`${m?.label} chosen.`);
            }}
            pick={
              picking && marker
                ? {
                    prompt: `Place the ${marker.label.toLowerCase()}`,
                    onPick: (p) => {
                      setModel((m) => place(m, marker.id, p));
                      setPicking(false);
                      setTold(`${marker.label} moved.`);
                    },
                    onCancel: () => setPicking(false),
                  }
                : null
            }
          />
          <Text size="small" tone="muted" role="status">
            {told}
          </Text>
        </Stack>
      </KitBlock>
      <KitBlock
        title="Plan in 3D"
        note="The floor chosen above. Its buttons turn, tilt, pan and zoom."
        wide
      >
        <Scene3D
          model={viewed}
          floorId={floorId}
          selected={selected}
          onPress={setSelected}
          callouts={callouts}
        />
      </KitBlock>
      <KitBlock
        title="Plan editor"
        note={`${floor.areas.length} areas on this floor. Draw with taps or from the keyboard.`}
        wide
      >
        <PlanEditor
          label="Edit the floor"
          floor={floor}
          onChange={change}
          markers={model.markers}
          countNoun="devices"
          onMarkerMove={(id, p) => setModel((m) => place(m, id, p))}
          areaChoices={rooms}
          onNewArea={newRoom}
          ghost={ghost}
          validate={short}
        />
      </KitBlock>
    </KitSection>
  );
}
