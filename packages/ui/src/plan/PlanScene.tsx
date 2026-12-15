/* K3 fills this component. */
import type { ReactNode } from 'react';
import { Notice } from '../components/notice';
import type { PlanModel } from './types';

export interface PlanSceneProps {
  model: PlanModel;
  floorId: string;
  label: string;
  stack?: 'focus' | 'all';
  cut?: boolean;
  onMarkerPress?: (id: string) => void;
  selectedMarkerId?: string | null;
  fallback: ReactNode;
  onFallback?: (why: 'no_webgl' | 'context_busy' | 'context_lost' | 'no_colours') => void;
  className?: string;
}

export function PlanScene({ label, fallback, className }: PlanSceneProps) {
  return (
    <div className={className}>
      <Notice aria-label={label}>The 3D plan is not available yet.</Notice>
      {fallback}
    </div>
  );
}
