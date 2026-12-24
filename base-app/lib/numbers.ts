export function sum(ns: readonly number[]): number {
  return ns.reduce((total, n) => total + n, 0);
}
