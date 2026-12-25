import { createChunkRecovery } from '@glassyard/ui/chunk-recovery';
import { isAppHref } from '~/core/router';
import { reloadApp } from './reload';

export { isChunkLoadError } from '@glassyard/ui/chunk-recovery';

/* A page's file that cannot be fetched: one reload after a deploy, never a loop, and never over a
   tap that is taking the person to another page (README "A deploy while the app is open"). The
   rules and their reasons are the kit's (`@glassyard/ui/chunk-recovery`), shared by every app. */
export const { installPreloadRecovery, isLeaving, reloadForNewVersion, resetChunkRecovery } =
  createChunkRecovery({ isInApp: isAppHref, reload: () => reloadApp() });
