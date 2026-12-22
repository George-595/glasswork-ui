/* A two-room floor: 8 m by 4 m, one wall down the middle, outlines on the walls' centre lines. */
import type { PlanFloor, PlanWall } from '../src/plan/types';

const wall = (id: string, ax: number, ay: number, bx: number, by: number): PlanWall => ({
  id,
  a: { x: ax, y: ay },
  b: { x: bx, y: by },
  thickness: 100,
  height: null,
  exterior: id !== 'mid',
});

export const twoRooms = (): PlanFloor => ({
  id: 'level',
  label: 'Level',
  elevation: 0,
  height: 2400,
  walls: [
    wall('south', 0, 0, 8000, 0),
    wall('east', 8000, 0, 8000, 4000),
    wall('north', 8000, 4000, 0, 4000),
    wall('west', 0, 4000, 0, 0),
    wall('mid', 4000, 0, 4000, 4000),
  ],
  openings: [
    { id: 'door-1', wallId: 'mid', kind: 'door', offset: 2000, width: 900, sill: 0, height: 2040 },
  ],
  areas: [
    {
      id: 'left',
      label: 'Study',
      outline: [
        { x: 0, y: 0 },
        { x: 4000, y: 0 },
        { x: 4000, y: 4000 },
        { x: 0, y: 4000 },
      ],
    },
    {
      id: 'right',
      label: 'Studio',
      outline: [
        { x: 4000, y: 0 },
        { x: 8000, y: 0 },
        { x: 8000, y: 4000 },
        { x: 4000, y: 4000 },
      ],
    },
  ],
});
