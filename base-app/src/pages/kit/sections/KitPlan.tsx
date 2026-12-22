import { useState } from 'react';
import {
  Button,
  Cluster,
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

/* The same plan in 3D, off until asked for, so the page is measured in its flat form. */
function Scene3D({
  model,
  floorId,
  selected,
  onPress,
}: {
  model: PlanModel;
  floorId: string;
  selected: string | null;
  onPress: (id: string) => void;
}) {
  const [shown, setShown] = useState(false);
  const [every, setEvery] = useState(false);
  const [full, setFull] = useState(false);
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
          fallback={
            <PlanView
              label="The plan, flat"
              model={model}
              floorId={floorId}
              selectedMarkerId={selected}
              countNoun="devices"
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

  const floor = model.floors.find((f) => f.id === floorId) as PlanFloor;
  const ghost = below
    ? (model.floors.find((f) => f.id !== floorId) as PlanFloor | undefined)
    : null;
  const viewed = crowded ? { ...model, markers: [...model.markers, ...DEMO_CROWD] } : model;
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
          </Cluster>
          <PlanView
            label="Devices on the plan"
            model={viewed}
            floorId={floorId}
            ghost={ghost}
            selectedMarkerId={selected}
            countNoun="devices"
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
        <Scene3D model={viewed} floorId={floorId} selected={selected} onPress={setSelected} />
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
