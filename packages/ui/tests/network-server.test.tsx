import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { NetworkGraph } from '../src/charts/NetworkGraph';

afterEach(() => vi.restoreAllMocks());

const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, label: `Node ${i}` }));
const links = nodes.slice(1).map((n, i) => ({ source: `n${i % 4}`, target: n.id }));
const drawn = () => renderToString(<NetworkGraph title="Links" nodes={nodes} links={links} />);

it('draws the same on a server whose sines differ in their last digits', () => {
  const here = drawn();
  const { cos, sin } = Math;
  vi.spyOn(Math, 'cos').mockImplementation((n) => cos(n) * (1 + 4e-16));
  vi.spyOn(Math, 'sin').mockImplementation((n) => sin(n) * (1 - 4e-16));
  expect(drawn()).toBe(here);
});
