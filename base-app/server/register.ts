import type { AgentVisual, Role } from '../shared/api.ts';

/* Tells @glassyard/server this app's role union, and chat visual, so `Principal.role` is `Role` and an
   action's `visual` is `AgentVisual` everywhere the server reads them (the package's register.ts explains the pattern). Type-only: nothing runs. */
declare module '@glassyard/server/register' {
  interface Register {
    role: Role;
    visual: AgentVisual;
  }
}
