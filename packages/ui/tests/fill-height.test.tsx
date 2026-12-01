// @vitest-environment jsdom
/* FillHeight's first paint: a server-drawn page cannot measure, so with `estimatedTop` the column
   already asks CSS for the room under it, and the measurement only corrects that. */
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FillHeight } from '../src/components/layout/FillHeight';
import { ActionTile, ActionTiles } from '../src/patterns/ActionTiles';

describe('FillHeight first paint', () => {
  it('fills the screen below the estimated top before anything runs', () => {
    const html = renderToString(<FillHeight estimatedTop={102}>x</FillHeight>);
    expect(html).toContain('min-height:calc(100svh - 118px - var(--bottom-nav-h, 0px)');
  });

  it('is the content height when no top is given, as before', () => {
    expect(renderToString(<FillHeight>x</FillHeight>)).not.toContain('min-height');
  });

  it('ActionTiles passes the estimate on', () => {
    const html = renderToString(
      <ActionTiles estimatedTop={100}>
        <ActionTile icon="arrow-down" title="In" />
      </ActionTiles>,
    );
    expect(html).toContain('100svh - 116px');
  });
});
