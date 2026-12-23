/* Sorts one scan off the main thread: the positions once, then an order for each view asked. */
import { createSorter, type Weights } from './splat-sort';

export type SortRequest = { positions: Uint16Array } | { weights: Weights };

let sort: ReturnType<typeof createSorter> | null = null;

self.onmessage = (event: MessageEvent<SortRequest>) => {
  const request = event.data;
  if ('positions' in request) {
    sort = createSorter(request.positions);
    return;
  }
  if (!sort) return;
  const order = sort(request.weights);
  self.postMessage(order, { transfer: [order.buffer] });
};
