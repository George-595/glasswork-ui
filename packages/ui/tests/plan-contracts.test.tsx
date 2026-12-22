// @vitest-environment jsdom
import axe from 'axe-core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PLAN_TONES, PlanEditor, type PlanFloor, PlanIcon, PlanScene, PlanView } from '../src';

const floor: PlanFloor = {
  id: 'level',
  label: 'Level',
  elevation: 0,
  height: 2600,
  walls: [],
  openings: [],
  areas: [],
};

it('renders the view, the editor and the scene fallback without editing or picking', async () => {
  const model = { floors: [floor], markers: [] };
  const onChange = vi.fn<(next: PlanFloor) => void>();
  const onMarkerPress = vi.fn<(id: string) => void>();
  const container = document.createElement('main');
  document.body.append(container);
  const root = createRoot(container);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    act(() => {
      root.render(
        <>
          <PlanView label="Layout" floorId={floor.id} model={model} onMarkerPress={onMarkerPress} />
          <PlanEditor label="Edit layout" floor={floor} areaChoices={[]} onChange={onChange} />
          <PlanScene
            label="Scene"
            floorId={floor.id}
            model={model}
            fallback={<p>Fallback layout</p>}
          />
          {(['cube', 'layers', 'move', 'zoom-in', 'zoom-out', 'pen', 'camera-plus'] as const).map(
            (icon) => (
              <PlanIcon key={icon} name={icon} label={icon} />
            ),
          )}
        </>,
      );
    });
    // the view's markers and the editor's drawing surface are named by their labels
    expect(container.querySelector('[role="group"][aria-label="Layout"]')).not.toBeNull();
    expect(
      container.querySelector('[role="application"][aria-label="Edit layout"]'),
    ).not.toBeNull();
    // the scene is still a named notice until it is built
    expect(container.querySelector('[role="status"][aria-label="Scene"]')).not.toBeNull();
    expect(container.textContent).toContain('Fallback layout');
    expect(container.querySelectorAll('svg[role="img"][aria-label]:has(path)')).toHaveLength(7);
    expect(onChange).not.toHaveBeenCalled();
    expect(onMarkerPress).not.toHaveBeenCalled();
    expect(
      (await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations,
    ).toEqual([]);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it('maps every plan tone to a semantic colour role', () => {
  expect(PLAN_TONES).toEqual({
    neutral: 'var(--plan-ground)',
    brand: 'var(--brand-soft)',
    info: 'var(--info-soft)',
    success: 'var(--success-soft)',
    warning: 'var(--warning-soft)',
    danger: 'var(--danger-soft)',
  });
});
