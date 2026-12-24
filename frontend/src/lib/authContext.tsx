import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { AppPublicConfig, UserProfileSummary } from '../../../shared/types';
import { api, ApiError, clearRoomEtagCache, setApiTokenGetter } from './api';

type FirebaseModule = typeof import('./firebase');

interface MinimalFirebaseUser {
  getIdToken: () => Promise<string>;
}

let firebaseModPromise: Promise<FirebaseModule> | null = null;
function loadFirebaseModule(): Promise<FirebaseModule> {
  if (!firebaseModPromise) {
    firebaseModPromise = import('./firebase');
  }
  return firebaseModPromise;
}

const LOCAL_TOKEN_STORAGE_KEY = 'tierbrawl_local_token_v2';
const LEGACY_LOCAL_USER_STORAGE_KEY = 'tierbrawl_local_user_v1';

function readStoredLocalToken(): string | null {
  try {
    // Clean up legacy unsigned local auth storage if present
    localStorage.removeItem(LEGACY_LOCAL_USER_STORAGE_KEY);
    const raw = localStorage.getItem(LOCAL_TOKEN_STORAGE_KEY);
    return raw && raw.startsWith('local.') ? raw : null;
  } catch {
    return null;
  }
}

function writeStoredLocalToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(LOCAL_TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(LOCAL_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export interface AuthContextValue {
  config: AppPublicConfig | null;
  loading: boolean;
  user: UserProfileSummary | null;
  isAuthenticated: boolean;
  authModalOpen: boolean;
  authModalReason: string | null;
  openAuthModal: (reason?: string) => void;
  closeAuthModal: () => void;
  signInProvider: (provider: 'google' | 'discord' | 'twitch', localDisplayName?: string) => Promise<void>;
  startDiscordSignIn: (nextPath?: string) => void;
  completeDiscordSignIn: (customToken: string) => Promise<void>;
  startTwitchSignIn: (nextPath?: string) => void;
  completeTwitchSignIn: (customToken: string) => Promise<void>;
  signOutUser: () => Promise<void>;
  deleteAccount: () => Promise<{ roomsAnonymized: number; confirmationCode: string }>;
  refreshMe: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [config, setConfig] = useState<AppPublicConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<UserProfileSummary | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalReason, setAuthModalReason] = useState<string | null>(null);

  const firebaseUserRef = useRef<MinimalFirebaseUser | null>(null);
  const localTokenRef = useRef<string | null>(null);
  const refreshInflightRef = useRef<Promise<void> | null>(null);

  const refreshMe = useCallback(async () => {
    if (refreshInflightRef.current) {
      return refreshInflightRef.current;
    }
    const task = (async () => {
      try {
        const me = await api.getMe();
        if (me.authenticated && me.user) {
          setUser(me.user);
          if (me.hasGuestSession) {
            await api.claimGuest().catch(() => {});
            clearRoomEtagCache();
          }
        } else {
          setUser(null);
        }
      } catch (err) {
        // If an ephemeral local dev token became stale after a server restart, discard it and reload guest state
        if (err instanceof ApiError && err.status === 401 && localTokenRef.current) {
          localTokenRef.current = null;
          writeStoredLocalToken(null);
          clearRoomEtagCache();
          try {
            await api.getMe();
          } catch {
            // Ignore secondary failure
          }
        }
        setUser(null);
      } finally {
        refreshInflightRef.current = null;
      }
    })();
    refreshInflightRef.current = task;
    return task;
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;

    async function bootstrap() {
      try {
        const cfg = await api.getConfig();
        if (!active) return;
        setConfig(cfg);

        if (cfg.authMode === 'firebase') {
          writeStoredLocalToken(null);
          const fbMod = await loadFirebaseModule();
          if (!active) return;
          const fbAuth = fbMod.initFirebaseClient(cfg);
          setApiTokenGetter(async () => {
            const cur = firebaseUserRef.current ?? fbMod.getFirebaseAuth()?.currentUser ?? null;
            if (!cur) return null;
            return cur.getIdToken();
          });

          if (fbAuth) {
            unsubscribe = fbMod.subscribeFirebaseAuth(fbAuth, (fbUser) => {
              firebaseUserRef.current = fbUser;
              clearRoomEtagCache();
              void refreshMe().finally(() => {
                if (active) setLoading(false);
              });
            });
            return;
          }
        } else {
          // Local development / Playwright test mode (server-signed ephemeral tokens)
          localTokenRef.current = readStoredLocalToken();
          setApiTokenGetter(async () => localTokenRef.current);
        }

        await refreshMe();
      } finally {
        if (active && !unsubscribe) {
          setLoading(false);
        }
      }
    }

    void bootstrap();

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [refreshMe]);

  const openAuthModal = useCallback((reason?: string) => {
    setAuthModalReason(reason ?? null);
    setAuthModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setAuthModalOpen(false);
    setAuthModalReason(null);
  }, []);

  const signInProvider = useCallback(
    async (provider: 'google' | 'discord' | 'twitch', localDisplayName?: string) => {
      if (config?.authMode === 'local') {
        const cleanName = localDisplayName?.trim() || undefined;
        const { token } = await api.localSignIn(provider, cleanName);
        localTokenRef.current = token;
        writeStoredLocalToken(token);
        clearRoomEtagCache();
        await refreshMe();
        closeAuthModal();
        return;
      }
      if (provider === 'discord') {
        throw new Error('Use Discord OAuth redirect to sign in with Discord.');
      }
      if (provider === 'twitch') {
        throw new Error('Use Twitch OAuth redirect to sign in with Twitch.');
      }
      const fbMod = await loadFirebaseModule();
      const fbAuth = fbMod.getFirebaseAuth() ?? (config ? fbMod.initFirebaseClient(config) : null);
      if (!fbAuth) throw new Error('Firebase Auth is not initialized.');
      await fbMod.signInWithProvider(fbAuth, 'google');
      await refreshMe();
      closeAuthModal();
    },
    [closeAuthModal, config, refreshMe]
  );

  const startDiscordSignIn = useCallback((nextPath?: string) => {
    const target = nextPath ?? `${window.location.pathname}${window.location.search}`;
    window.location.href = `/api/auth/discord/start?next=${encodeURIComponent(target)}`;
  }, []);

  const completeDiscordSignIn = useCallback(
    async (customToken: string) => {
      const fbMod = await loadFirebaseModule();
      const fbAuth = fbMod.getFirebaseAuth() ?? (config ? fbMod.initFirebaseClient(config) : null);
      if (!fbAuth) throw new Error('Firebase Auth is not initialized.');
      await fbMod.signInWithDiscordToken(fbAuth, customToken);
      await refreshMe();
    },
    [config, refreshMe]
  );

  const startTwitchSignIn = useCallback((nextPath?: string) => {
    const target = nextPath ?? `${window.location.pathname}${window.location.search}`;
    window.location.href = `/api/auth/twitch/start?next=${encodeURIComponent(target)}`;
  }, []);

  const completeTwitchSignIn = useCallback(
    async (customToken: string) => {
      const fbMod = await loadFirebaseModule();
      const fbAuth = fbMod.getFirebaseAuth() ?? (config ? fbMod.initFirebaseClient(config) : null);
      if (!fbAuth) throw new Error('Firebase Auth is not initialized.');
      await fbMod.signInWithTwitchToken(fbAuth, customToken);
      await refreshMe();
    },
    [config, refreshMe]
  );

  const signOutUser = useCallback(async () => {
    if (config?.authMode === 'local') {
      localTokenRef.current = null;
      writeStoredLocalToken(null);
    } else {
      const fbMod = await loadFirebaseModule();
      const fbAuth = fbMod.getFirebaseAuth();
      if (fbAuth) await fbMod.signOutFirebase(fbAuth);
      firebaseUserRef.current = null;
    }
    clearRoomEtagCache();
    setUser(null);
    await refreshMe();
  }, [config?.authMode, refreshMe]);

  const deleteAccount = useCallback(async () => {
    const res = await api.deleteMe();
    if (config?.authMode === 'local') {
      localTokenRef.current = null;
      writeStoredLocalToken(null);
    } else {
      const fbMod = await loadFirebaseModule();
      const fbAuth = fbMod.getFirebaseAuth();
      if (fbAuth) await fbMod.signOutFirebase(fbAuth).catch(() => {});
      firebaseUserRef.current = null;
    }
    clearRoomEtagCache();
    setUser(null);
    return {
      roomsAnonymized: res.roomsAnonymized,
      confirmationCode: res.confirmationCode,
    };
  }, [config?.authMode]);

  const contextValue = useMemo<AuthContextValue>(
    () => ({
      config,
      loading,
      user,
      isAuthenticated: Boolean(user),
      authModalOpen,
      authModalReason,
      openAuthModal,
      closeAuthModal,
      signInProvider,
      startDiscordSignIn,
      completeDiscordSignIn,
      startTwitchSignIn,
      completeTwitchSignIn,
      signOutUser,
      deleteAccount,
      refreshMe,
    }),
    [
      authModalOpen,
      authModalReason,
      closeAuthModal,
      completeDiscordSignIn,
      completeTwitchSignIn,
      config,
      deleteAccount,
      loading,
      openAuthModal,
      refreshMe,
      signInProvider,
      signOutUser,
      startDiscordSignIn,
      startTwitchSignIn,
      user,
    ]
  );

  return <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
