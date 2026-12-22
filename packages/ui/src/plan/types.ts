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
}
export interface PlanArea {
  id: string;
  label: string;
  outline: PlanPoint[];
  kind?: 'room' | 'stairs' | 'outdoor';
  link?: string | null;
  tone?: PlanTone;
  note?: string;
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
}
export interface PlanModel {
  floors: PlanFloor[];
  markers: PlanMarker[];
}
export type PlanTraces = PlanPoint[][];
