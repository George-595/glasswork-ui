import { createContext, type ReactNode, useContext } from 'react';
import type { InitialData } from './initialData';

const InitialDataContext = createContext<InitialData | null>(null);

export function InitialDataProvider({
  data,
  children,
}: {
  data: InitialData;
  children: ReactNode;
}) {
  return <InitialDataContext.Provider value={data}>{children}</InitialDataContext.Provider>;
}

/** The initial data of this render, or null in a client-only app and in a test. */
export function useInitialData(): InitialData | null {
  return useContext(InitialDataContext);
}
