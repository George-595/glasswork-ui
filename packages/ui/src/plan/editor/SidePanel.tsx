/* The editor's side form: what is selected, its exact numbers, moving it with single taps,
   deleting it, and the problems found. Everything here works without a drag or the drawing. */
import { useState } from 'react';
import { Button } from '../../components/button';
import { Input } from '../../components/input';
import { NativeSelect } from '../../components/native-select';
import { Switch } from '../../components/switch';
import { Text } from '../../components/typography/Text';
import { Icon } from '../../icons/Icon';
import { FormField } from '../../patterns/FormField';
import { wallLength } from '../geometry';
import { areaName } from '../PlanDrawing';
import { planMetres } from '../PlanView';
import type { PlanArea, PlanFloor, PlanMarker, PlanOpening, PlanWall } from '../types';
import { type PlanSelection, setArea, setOpening, setWall } from './tools';

export interface SidePanelProps {
  floor: PlanFloor;
  markers: readonly PlanMarker[];
  selection: PlanSelection | null;
  onSelect: (s: PlanSelection | null) => void;
  onCommit: (floor: PlanFloor) => void;
  onNudge: (dx: number, dy: number) => void;
  onMarkerPlace?: (id: string, x: number, y: number) => void;
  onDelete: () => void;
  areaChoices: { id: string; label: string }[];
  onLink: (areaId: string, choice: string) => void;
  canCreate: boolean;
  problems: { path: string; message: string }[];
  onProblem: (path: string) => void;
}

/* A whole number of millimetres, applied on Enter or on leaving the field. */
function Mm({
  label,
  value,
  onCommit,
  allowEmpty,
  hint,
}: {
  label: string;
  value: number | null;
  onCommit: (value: number | null) => void;
  allowEmpty?: boolean;
  /** Shown in an empty field. */
  hint?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const apply = () => {
    if (draft === null) return;
    const n = Number(draft);
    if (draft.trim() === '') {
      if (allowEmpty) onCommit(null);
    } else if (Number.isFinite(n)) onCommit(Math.round(n));
    setDraft(null);
  };
  return (
    <FormField label={label}>
      <Input
        type="number"
        inputMode="numeric"
        placeholder={hint}
        value={draft ?? value ?? ''}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === 'Enter') apply();
        }}
        className="w-full"
      />
    </FormField>
  );
}

export const selectionKey = (s: PlanSelection | null) => (s ? `${s.kind}:${s.id}` : '');

export function wallName(floor: PlanFloor, wall: PlanWall): string {
  return `Wall ${floor.walls.indexOf(wall) + 1}`;
}

export function openingName(floor: PlanFloor, o: PlanOpening): string {
  if (o.label) return o.label;
  const same = floor.openings.filter((p) => p.kind === o.kind);
  const kind = o.kind === 'door' ? 'Door' : o.kind === 'window' ? 'Window' : 'Opening';
  return `${kind} ${same.indexOf(o) + 1}`;
}

const pair = 'grid grid-cols-2 gap-2';

function WallFields({
  floor,
  wall,
  end,
  onCommit,
}: {
  floor: PlanFloor;
  wall: PlanWall;
  end?: 'a' | 'b';
  onCommit: (floor: PlanFloor) => void;
}) {
  const set = (patch: Partial<PlanWall>) => onCommit(setWall(floor, wall.id, patch));
  const point = (key: 'a' | 'b', name: string) => (
    <>
      <Mm
        label={`${name} x (mm)`}
        value={wall[key].x}
        onCommit={(x) => x !== null && set({ [key]: { ...wall[key], x } })}
      />
      <Mm
        label={`${name} y (mm)`}
        value={wall[key].y}
        onCommit={(y) => y !== null && set({ [key]: { ...wall[key], y } })}
      />
    </>
  );
  return (
    <>
      <Text size="small" tone="muted">
        {`${end ? `The ${end === 'a' ? 'start' : 'far end'} of the wall. ` : ''}${planMetres(wallLength(wall))} long.`}
      </Text>
      <div className={pair}>
        {point('a', 'Start')}
        {point('b', 'End')}
        <Mm
          label="Thickness (mm)"
          value={wall.thickness}
          onCommit={(n) => n !== null && n > 0 && set({ thickness: n })}
        />
        <Mm
          label="Height (mm)"
          hint="ceiling"
          value={wall.height}
          allowEmpty
          onCommit={(height) => set({ height })}
        />
      </div>
      <Switch
        label="Outside wall"
        checked={wall.exterior}
        onCheckedChange={(exterior) => set({ exterior })}
      />
    </>
  );
}

function OpeningFields({
  floor,
  opening,
  onCommit,
}: {
  floor: PlanFloor;
  opening: PlanOpening;
  onCommit: (floor: PlanFloor) => void;
}) {
  const field = (label: string, key: 'offset' | 'width' | 'sill' | 'height') => (
    <Mm
      label={label}
      value={opening[key]}
      onCommit={(n) => n !== null && onCommit(setOpening(floor, opening.id, { [key]: n }))}
    />
  );
  return (
    <div className={pair}>
      {field('From wall start (mm)', 'offset')}
      {field('Width (mm)', 'width')}
      {field('Sill (mm)', 'sill')}
      {field('Height (mm)', 'height')}
    </div>
  );
}

function AreaFields({
  floor,
  area,
  areaChoices,
  canCreate,
  onLink,
  onCommit,
}: {
  floor: PlanFloor;
  area: PlanArea;
  areaChoices: { id: string; label: string }[];
  canCreate: boolean;
  onLink: (areaId: string, choice: string) => void;
  onCommit: (floor: PlanFloor) => void;
}) {
  return (
    <>
      <FormField label="Room link">
        <NativeSelect
          className="w-full"
          value={area.link ?? ''}
          onChange={(e) => onLink(area.id, e.target.value)}
        >
          <option value="">Not linked</option>
          {areaChoices.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
          {canCreate && <option value="__new">New room…</option>}
        </NativeSelect>
      </FormField>
      {!area.link && (
        <FormField label="Name">
          <Input
            className="w-full"
            maxLength={60}
            value={area.label}
            onChange={(e) => onCommit(setArea(floor, area.id, { label: e.target.value }))}
          />
        </FormField>
      )}
      <FormField label="Kind">
        <NativeSelect
          className="w-full"
          value={area.kind ?? 'room'}
          onChange={(e) =>
            onCommit(setArea(floor, area.id, { kind: e.target.value as PlanArea['kind'] }))
          }
        >
          <option value="room">Room</option>
          <option value="stairs">Stairs</option>
          <option value="outdoor">Outdoor</option>
        </NativeSelect>
      </FormField>
    </>
  );
}

const NUDGE = [
  ['Move left', 'chevron-left', -1, 0],
  ['Move up', 'chevron-up', 0, 1],
  ['Move down', 'chevron-down', 0, -1],
  ['Move right', 'chevron-right', 1, 0],
] as const;

export function SidePanel(props: SidePanelProps) {
  const { floor, markers, selection, onSelect, onCommit, problems } = props;
  const items: { key: string; label: string; selection: PlanSelection }[] = [
    ...floor.walls.map((w) => ({
      key: `wall:${w.id}`,
      label: `${wallName(floor, w)}, ${planMetres(wallLength(w))}`,
      selection: { kind: 'wall' as const, id: w.id },
    })),
    ...floor.openings.map((o) => ({
      key: `opening:${o.id}`,
      label: openingName(floor, o),
      selection: { kind: 'opening' as const, id: o.id },
    })),
    ...floor.areas.map((a) => ({
      key: `area:${a.id}`,
      label: areaName(a),
      selection: { kind: 'area' as const, id: a.id },
    })),
    ...markers.map((m) => ({
      key: `marker:${m.id}`,
      label: m.label,
      selection: { kind: 'marker' as const, id: m.id },
    })),
  ];
  const wall =
    selection?.kind === 'wall' || selection?.kind === 'end'
      ? floor.walls.find((w) => w.id === selection.id)
      : undefined;
  const opening =
    selection?.kind === 'opening' ? floor.openings.find((o) => o.id === selection.id) : undefined;
  const area =
    selection?.kind === 'area' || selection?.kind === 'corner'
      ? floor.areas.find((a) => a.id === selection.id)
      : undefined;
  const marker =
    selection?.kind === 'marker' ? markers.find((m) => m.id === selection.id) : undefined;
  const corner = selection?.kind === 'corner' ? area?.outline[selection.index] : undefined;
  // a corner or a wall's end shows as its room or wall in the list
  const key = selection
    ? selectionKey({
        kind:
          selection.kind === 'end' ? 'wall' : selection.kind === 'corner' ? 'area' : selection.kind,
        id: selection.id,
      } as PlanSelection)
    : '';
  return (
    <div className="ui-plan-side flex min-w-0 flex-col gap-3">
      <FormField label="Selected">
        <NativeSelect
          className="w-full"
          value={key}
          onChange={(e) => onSelect(items.find((i) => i.key === e.target.value)?.selection ?? null)}
        >
          <option value="">Nothing</option>
          {items.map((i) => (
            <option key={i.key} value={i.key}>
              {i.label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      {(wall || opening || area || (marker && props.onMarkerPlace)) && (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; these move what is selected
        <div role="group" aria-label="Move by 50 mm" className="flex flex-wrap gap-1.5">
          {NUDGE.map(([label, icon, x, y]) => (
            <Button
              key={label}
              variant="secondary"
              size="icon"
              aria-label={label}
              onClick={() => props.onNudge(x * 50, y * 50)}
            >
              <Icon name={icon} size={16} />
            </Button>
          ))}
        </div>
      )}
      {wall && (
        <WallFields
          key={wall.id}
          floor={floor}
          wall={wall}
          end={selection?.kind === 'end' ? selection.end : undefined}
          onCommit={onCommit}
        />
      )}
      {opening && (
        <OpeningFields key={opening.id} floor={floor} opening={opening} onCommit={onCommit} />
      )}
      {corner && selection?.kind === 'corner' && (
        <div className={pair}>
          <Mm
            label="Corner x (mm)"
            value={corner.x}
            onCommit={(x) => x !== null && props.onNudge(x - corner.x, 0)}
          />
          <Mm
            label="Corner y (mm)"
            value={corner.y}
            onCommit={(y) => y !== null && props.onNudge(0, y - corner.y)}
          />
        </div>
      )}
      {area && (
        <AreaFields
          key={area.id}
          floor={floor}
          area={area}
          areaChoices={props.areaChoices}
          canCreate={props.canCreate}
          onLink={props.onLink}
          onCommit={onCommit}
        />
      )}
      {marker && props.onMarkerPlace && (
        <div className={pair} key={marker.id}>
          <Mm
            label="Device x (mm)"
            value={marker.x}
            onCommit={(x) => x !== null && props.onMarkerPlace?.(marker.id, x, marker.y)}
          />
          <Mm
            label="Device y (mm)"
            value={marker.y}
            onCommit={(y) => y !== null && props.onMarkerPlace?.(marker.id, marker.x, y)}
          />
        </div>
      )}
      {(wall || opening || area) && (
        <Button variant="danger" size="sm" onClick={props.onDelete}>
          {wall
            ? 'Delete wall'
            : opening
              ? 'Delete opening'
              : corner
                ? 'Delete corner'
                : 'Delete room'}
        </Button>
      )}
      {problems.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <Text weight="semibold" size="small">
            {problems.length === 1 ? '1 problem' : `${problems.length} problems`}
          </Text>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {problems.map((p) => (
              <li key={`${p.path} ${p.message}`}>
                <Button variant="ghost" size="sm" onClick={() => props.onProblem(p.path)}>
                  <Icon name="alert" size={14} />
                  {p.message}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
