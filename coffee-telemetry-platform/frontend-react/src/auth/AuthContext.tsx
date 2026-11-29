import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { AuthUser, getAuthMe, loginUser, logoutUser } from '../api/auth';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  canEdit: boolean;
  isAdmin: boolean;
  login: (username: string, password: string, totpCode?: string) => Promise<{ mfaRequired?: boolean; user?: AuthUser }>;
  logout: () => Promise<void>;
  refreshAuth: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const refreshAuth = useCallback(async () => {
    try {
      const res = await getAuthMe();
      setUser(res.authenticated ? res.user : null);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const login = useCallback(async (username: string, password: string, totpCode?: string) => {
    const res = await loginUser(username, password, totpCode);
    if (res.mfa_required) {
      return { mfaRequired: true };
    }
    if (!res.authenticated || !res.user) {
      throw new Error('Authentication failed');
    }
    setUser(res.user);
    return { user: res.user };
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutUser();
    } finally {
      setUser(null);
    }
  }, []);

  const value: AuthContextValue = {
    user,
    loading,
    canEdit: user?.role === 'admin' || user?.role === 'editor',
    isAdmin: user?.role === 'admin',
    login,
    logout,
    refreshAuth,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
