/* The signed-in app's file (SignedIn.tsx), fetched ahead of the first render when someone is
   signed in; SignedInGate.tsx explains why. */
type SignedInModule = typeof import('./SignedIn');
let loaded: SignedInModule | undefined;

/** Fetches the signed-in app (once; later calls get the same promise). Never rejects. */
export function loadSignedIn(): Promise<unknown> {
  return import('./SignedIn').then(
    (module) => {
      loaded = module;
    },
    () => undefined,
  );
}

/** The signed-in app's module if it has arrived, else undefined. */
export const loadedSignedIn = (): SignedInModule | undefined => loaded;
