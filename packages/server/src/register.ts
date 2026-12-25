/* The app tells the package its own types by augmenting this interface, once, in a file the
   server compiles (the "register" pattern: TanStack Router's `Register`, Fastify's type
   providers). Nothing here exists at run time.

     declare module '@glassyard/server/register' {
       interface Register {
         role: Role;                              // shared/api.ts's role union
         authLevel: 'public' | 'user' | 'admin';  // the levels a route can ask for
       }
     }

   Unregistered, a role is any string and the levels are `public | user | admin`, the ones
   `standardPolicy` (http/authorize.ts) understands. An app with another level (`manager`) or
   an extra gate registers the level and passes its own `authorize` to the server. */

/* An interface, not a type alias: only an interface can be merged into from the app. */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type
// biome-ignore lint/suspicious/noEmptyInterface: an interface, so the app can merge its types into it
export interface Register {}

/** The app's role union, or `string` before the app registers one. */
export type AppRole = Register extends { role: infer R extends string } ? R : string;

/** The auth levels a route may name. */
export type AppAuthLevel = Register extends { authLevel: infer L extends string }
  ? L
  : 'public' | 'user' | 'admin';

/** What an action may draw in the app's chat (the app's own visual union), or `unknown`. */
export type AppVisual = Register extends { visual: infer V } ? V : unknown;
