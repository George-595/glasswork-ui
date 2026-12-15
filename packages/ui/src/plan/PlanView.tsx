/* K2 fills this component. */
import { Notice } from '../components/notice';
import type { PlanFloor, PlanModel, PlanPoint, PlanTraces } from './types';

export interface PlanViewProps {
  model: PlanModel;
  floorId: string;
  label: string;
  onMarkerPress?: (id: string) => void;
  selectedMarkerId?: string | null;
  pick?: { prompt: string; onPick: (p: PlanPoint) => void; onCancel: () => void } | null;
  ghost?: PlanFloor | null;
  traces?: PlanTraces | null;
  className?: string;
}

export function PlanView({ label, className }: PlanViewProps) {
  return (
    <Notice aria-label={label} className={className}>
      The 2D plan is not available yet.
    </Notice>
  );
}
