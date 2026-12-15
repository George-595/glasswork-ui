/* K2 fills this component. */
import { Notice } from '../components/notice';
import type { PlanFloor, PlanMarker, PlanPoint, PlanTraces } from './types';

export interface PlanEditorProps {
  floor: PlanFloor;
  onChange: (floor: PlanFloor) => void;
  label: string;
  markers?: PlanMarker[];
  onMarkerMove?: (id: string, p: PlanPoint) => void;
  areaChoices: { id: string; label: string }[];
  onNewArea?: () => Promise<{ id: string; label: string } | null>;
  ghost?: PlanFloor | null;
  traces?: PlanTraces | null;
  validate?: (floor: PlanFloor) => { path: string; message: string }[];
  grid?: number;
}

export function PlanEditor({ label }: PlanEditorProps) {
  return <Notice aria-label={label}>The plan editor is not available yet.</Notice>;
}
