import { createContext } from 'react';
import type { SettingsState } from './SettingsProvider';

/* The workspace settings SettingsProvider shares; read them with useSettings(). */
export const SettingsContext = createContext<SettingsState | null>(null);
