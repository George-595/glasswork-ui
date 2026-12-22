/* Zoom, fit and (once zoomed or moved) pan as buttons: the whole view without a drag. */
import { Button } from '../components/button';
import { Icon } from '../icons/Icon';
import { PlanIcon } from '../icons/planIcons';
import type { PanZoom } from './usePanZoom';

const MOVE = [
  ['Move view left', 'chevron-left', 1, 0],
  ['Move view up', 'chevron-up', 0, 1],
  ['Move view down', 'chevron-down', 0, -1],
  ['Move view right', 'chevron-right', -1, 0],
] as const;

export function PlanZoomBar({ pz }: { pz: PanZoom }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; these are view buttons
    <div role="group" aria-label="Zoom" className="ui-plan-zoom flex flex-wrap gap-1.5">
      <Button variant="secondary" size="icon" aria-label="Zoom in" onClick={pz.zoomIn}>
        <PlanIcon name="zoom-in" />
      </Button>
      <Button variant="secondary" size="icon" aria-label="Zoom out" onClick={pz.zoomOut}>
        <PlanIcon name="zoom-out" />
      </Button>
      <Button variant="secondary" size="sm" onClick={pz.fit}>
        Fit
      </Button>
      {pz.moved &&
        MOVE.map(([label, icon, x, y]) => (
          <Button
            key={label}
            variant="secondary"
            size="icon"
            aria-label={label}
            onClick={() => pz.panBy(x * 80, y * 80)}
          >
            <Icon name={icon} size={16} />
          </Button>
        ))}
    </div>
  );
}
