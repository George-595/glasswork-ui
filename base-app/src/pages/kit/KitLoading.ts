import { createContext, useContext } from 'react';

/* Whether the page is previewing its loading states. Loading regions are aria-busy, which a
   screen reader (and the shell's a11y gate) reads as "this page is still loading", so they are
   shown only when the reader switches them on; the rest of the time each specimen shows its
   loaded form. */
export const KitLoadingContext = createContext(false);
export const useKitLoading = () => useContext(KitLoadingContext);
