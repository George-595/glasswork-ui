import type { Role } from '@glassyard/colors';
import type { ReactNode } from 'react';
import type { IconName } from '../icons/Icon';

export type PlanTone = 'neutral' | 'brand' | 'info' | 'success' | 'warning' | 'danger';
export interface PlanPoint {
  x: number;
  y: number;
}
export interface PlanWall {
  id: string;
  a: PlanPoint;
  b: PlanPoint;
  thickness: number;
  height: number | null;
  exterior: boolean;
}
export type PlanOpeningKind = 'door' | 'window' | 'opening';
export interface PlanOpening {
  id: string;
  wallId: string;
  kind: PlanOpeningKind;
  offset: number;
  width: number;
  sill: number;
  height: number;
  state?: 'open' | 'closed';
  tone?: PlanTone;
  label?: string;
  /** Draws a closed or an open lock at its middle, and says so in words. */
  locked?: boolean;
}
export interface PlanArea {
  id: string;
  label: string;
  outline: PlanPoint[];
  kind?: 'room' | 'stairs' | 'outdoor';
  link?: string | null;
  tone?: PlanTone;
  note?: string;
  /** A wash over the area, 0 to 1. The caller lowers it in steps; the plan never animates it.
      A wash is colour alone: say what it means in `note` (without one the area is only said to be
      "highlighted"). */
  highlight?: number;
  /** An edge round the area, just inside its walls. Say what it means in `note`, as above. */
  outlined?: boolean;
}
export interface PlanFloor {
  id: string;
  label: string;
  elevation: number;
  height: number;
  approximate?: boolean;
  walls: PlanWall[];
  openings: PlanOpening[];
  areas: PlanArea[];
}
export interface PlanMarker {
  id: string;
  floorId: string;
  x: number;
  y: number;
  z: number;
  label: string;
  state?: string;
  icon: IconName;
  tone?: PlanTone;
  on?: boolean;
  approximate?: boolean;
  suggested?: boolean;
  heading?: number;
  cone?: { fov: number; range: number };
  area?: string;
  /** The id of the floor's area it is in. Without one, the area it stands in. Markers of
      different areas never share a button. */
  areaId?: string;
  /** A soft light around the marker, on the floor. */
  glow?: PlanGlow;
}
/** `role` is a colour role; `level`, from 0 to 1, how far the light reaches. */
export interface PlanGlow {
  role: Role;
  level: number;
}
/** A card pinned to a marker, drawn above it. */
export interface PlanCallout {
  markerId: string;
  content: ReactNode;
  width: number;
  height: number;
}
export interface PlanModel {
  floors: PlanFloor[];
  markers: PlanMarker[];
}
/** A packed splat scan of one floor and where it sits on the plan. */
export interface PlanScan {
  floorId: string;
  /** The packed format (scene/splat-format.ts). Not changed or transferred. */
  data: ArrayBuffer;
  /** 4×4, column-major: scan coordinates to plan millimetres, z up. Uniform scale only. */
  matrix: Float32Array;
}
/** Why a scan is not drawn. The plan is drawn as usual. */
export type PlanScanFallback =
  | 'no_webgl2'
  | 'too_big'
  | 'bad_data'
  | 'context_lost'
  | 'context_busy'
  | 'no_colours'
  | 'no_worker';
export type PlanTraces = PlanPoint[][];
