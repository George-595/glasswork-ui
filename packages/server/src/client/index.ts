/* @apps/server/client: what a page needs to call an action (docs/CONTRACT.md 2c). Browser-safe:
   this file imports nothing, so a bundler never pulls server code into the page. */

export type ActionRoute = {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** The router's pattern: `:name` segments, a last `*name` for the rest. */
  readonly path: string;
  readonly body: 'json' | 'query' | 'input' | 'raw';
  /** For `raw`: the input field that is the body. */
  readonly file?: string;
  readonly returns?: 'file';
};
export type ActionRoutes = Readonly<Record<string, ActionRoute>>;
