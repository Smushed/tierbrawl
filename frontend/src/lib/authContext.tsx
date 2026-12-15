import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import type { AppPublicConfig, PrivacyPreferences, UserProfileSummary } from '../../../shared/types';
import { api, ApiError, clearRoomEtagCache, setApiTokenGetter } from './api';
import {
  getFirebaseAuth,
  initFirebaseClient,
  signInWithDiscordToken,
  signInWithProvider,
  signOutFirebase,
  subscribeFirebaseAuth,
} from './firebase';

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
  privacy: PrivacyPreferences;
  authModalOpen: boolean;
  authModalReason: string | null;
  openAuthModal: (reason?: string) => void;
  closeAuthModal: () => void;
  signInProvider: (provider: 'google' | 'discord', localDisplayName?: string) => Promise<void>;
  startDiscordSignIn: (nextPath?: string) => void;
  completeDiscordSignIn: (customToken: string) => Promise<void>;
  signOutUser: () => Promise<void>;
  updateDoNotSell: (doNotSell: boolean) => Promise<void>;
  deleteAccount: () => Promise<{ roomsAnonymized: number; confirmationCode: string }>;
  refreshMe: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [config, setConfig] = useState<AppPublicConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<UserProfileSummary | null>(null);
  const [privacy, setPrivacy] = useState<PrivacyPreferences>({
    doNotSell: false,
    gpcDetected: false,
    commercialSaleEligible: true,
  });
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalReason, setAuthModalReason] = useState<string | null>(null);

  const firebaseUserRef = useRef<User | null>(null);
  const localTokenRef = useRef<string | null>(null);
  const refreshInflightRef = useRef<Promise<void> | null>(null);

  const refreshMe = useCallback(async () => {
    if (refreshInflightRef.current) {
      return refreshInflightRef.current;
    }
    const task = (async () => {
      try {
        const me = await api.getMe();
        setPrivacy(me.privacy);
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
            const me = await api.getMe();
            setPrivacy(me.privacy);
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
          const fbAuth = initFirebaseClient(cfg);
          setApiTokenGetter(async () => {
            const cur = firebaseUserRef.current ?? getFirebaseAuth()?.currentUser ?? null;
            if (!cur) return null;
            return cur.getIdToken();
          });

          if (fbAuth) {
            unsubscribe = subscribeFirebaseAuth(fbAuth, (fbUser) => {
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
    async (provider: 'google' | 'discord', localDisplayName?: string) => {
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
      if (provider !== 'google') {
        throw new Error('Use Discord OAuth redirect to sign in with Discord.');
      }
      const fbAuth = getFirebaseAuth();
      if (!fbAuth) throw new Error('Firebase Auth is not initialized.');
      await signInWithProvider(fbAuth, 'google');
      await refreshMe();
      closeAuthModal();
    },
    [closeAuthModal, config?.authMode, refreshMe]
  );

  const startDiscordSignIn = useCallback((nextPath?: string) => {
    const target = nextPath ?? `${window.location.pathname}${window.location.search}`;
    window.location.href = `/api/auth/discord/start?next=${encodeURIComponent(target)}`;
  }, []);

  const completeDiscordSignIn = useCallback(
    async (customToken: string) => {
      const fbAuth = getFirebaseAuth();
      if (!fbAuth) throw new Error('Firebase Auth is not initialized.');
      await signInWithDiscordToken(fbAuth, customToken);
      await refreshMe();
    },
    [refreshMe]
  );

  const signOutUser = useCallback(async () => {
    if (config?.authMode === 'local') {
      localTokenRef.current = null;
      writeStoredLocalToken(null);
    } else {
      const fbAuth = getFirebaseAuth();
      if (fbAuth) await signOutFirebase(fbAuth);
      firebaseUserRef.current = null;
    }
    clearRoomEtagCache();
    setUser(null);
    await refreshMe();
  }, [config?.authMode, refreshMe]);

  const updateDoNotSell = useCallback(async (doNotSell: boolean) => {
    const previous = privacy;
    setPrivacy((prev) => ({
      ...prev,
      doNotSell: doNotSell || prev.gpcDetected,
      commercialSaleEligible: !(doNotSell || prev.gpcDetected),
    }));
    try {
      const next = await api.updatePrivacy(doNotSell);
      setPrivacy(next);
      setUser((prev) => (prev ? { ...prev, doNotSell: next.doNotSell } : prev));
    } catch (err) {
      setPrivacy(previous);
      throw err;
    }
  }, [privacy]);

  const deleteAccount = useCallback(async () => {
    const res = await api.deleteMe();
    if (config?.authMode === 'local') {
      localTokenRef.current = null;
      writeStoredLocalToken(null);
    } else {
      const fbAuth = getFirebaseAuth();
      if (fbAuth) await signOutFirebase(fbAuth).catch(() => {});
      firebaseUserRef.current = null;
    }
    clearRoomEtagCache();
    setUser(null);
    return {
      roomsAnonymized: res.roomsAnonymized,
      confirmationCode: res.confirmationCode,
    };
  }, [config?.authMode]);

  return (
    <AuthContext.Provider
      value={{
        config,
        loading,
        user,
        isAuthenticated: Boolean(user),
        privacy,
        authModalOpen,
        authModalReason,
        openAuthModal,
        closeAuthModal,
        signInProvider,
        startDiscordSignIn,
        completeDiscordSignIn,
        signOutUser,
        updateDoNotSell,
        deleteAccount,
        refreshMe,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
