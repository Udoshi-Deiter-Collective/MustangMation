import { createContext, useContext, type ReactNode } from 'react';
import type { SessionUser } from '../types/auth';

const SessionUserContext = createContext<SessionUser | null>(null);

export function SessionUserProvider({ user, children }: { user: SessionUser; children: ReactNode }) {
  return <SessionUserContext.Provider value={user}>{children}</SessionUserContext.Provider>;
}

export function useSessionUser(): SessionUser {
  const user = useContext(SessionUserContext);
  if (!user) throw new Error('useSessionUser must be used inside SessionUserProvider');
  return user;
}

export function useOptionalSessionUser(): SessionUser | null {
  return useContext(SessionUserContext);
}
