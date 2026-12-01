import { createContext } from 'react';
import type { AuthState } from './AuthProvider';

/* The signed-in state AuthProvider shares; read it with useAuth(). */
export const AuthContext = createContext<AuthState | null>(null);
