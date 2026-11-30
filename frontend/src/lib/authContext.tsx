import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import type { AppPublicConfig, PrivacyPreferences, UserProfileSummary } from '../../../shared/types';
import { api, clearRoomEtagCache, setApiTokenGetter } from './api';
import {
  getFirebaseAuth,
  initFirebaseClient,
  registerEmailPassword,
  resetEmailPassword,
  signInEmailPassword,
  signInWithDiscordToken,
  signInWithProvider,
  signOutFirebase,
  subscribeFirebaseAuth,
} from './firebase';

const LOCAL_USER_STORAGE_KEY = 'tierbrawl_local_user_v1';

interface LocalAuthUser {
  uid: string;
  displayName: string;
  email: string;
}

function encodeLocalToken(user: LocalAuthUser): string {
  const json = JSON.stringify({
    uid: user.uid,
    displayName: user.displayName,
    email: user.email,
    providerIds: ['password'],
  });
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  const b64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `local.${b64}`;
}

function readStoredLocalUser(): LocalAuthUser | null {
  try {
    const raw = localStorage.getItem(LOCAL_USER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalAuthUser>;
    if (typeof parsed.uid === 'string' && typeof parsed.displayName === 'string') {
      return {
        uid: parsed.uid,
        displayName: parsed.displayName,
        email: typeof parsed.email === 'string' ? parsed.email : `${parsed.uid}@tierbrawl.local`,
      };
    }
    return null;
  } catch {
    return null;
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
  signInProvider: (provider: 'google' | 'facebook' | 'apple' | 'github') => Promise<void>;
  startDiscordSignIn: (nextPath?: string) => void;
  completeDiscordSignIn: (customToken: string) => Promise<void>;
  signInEmail: (email: string, password: string) => Promise<void>;
  registerEmail: (email: string, password: string, displayName: string) => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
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
  const localUserRef = useRef<LocalAuthUser | null>(null);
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
      } catch {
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
          // Local development / Playwright test mode
          localUserRef.current = readStoredLocalUser();
          setApiTokenGetter(async () => {
            const u = localUserRef.current;
            return u ? encodeLocalToken(u) : null;
          });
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

  const signInLocalHelper = useCallback(
    async (email: string, displayName?: string) => {
      const cleanEmail = email.trim().toLowerCase() || 'host@tierbrawl.local';
      const baseName =
        displayName?.trim() || cleanEmail.split('@')[0]?.replace(/[^a-zA-Z0-9 _-]/g, '') || 'Host';
      const uid = `local-${cleanEmail.replace(/[^a-z0-9]/g, '').slice(0, 24) || 'user'}`;
      const next: LocalAuthUser = {
        uid,
        displayName: baseName.slice(0, 32),
        email: cleanEmail,
      };
      localUserRef.current = next;
      localStorage.setItem(LOCAL_USER_STORAGE_KEY, JSON.stringify(next));
      clearRoomEtagCache();
      await refreshMe();
    },
    [refreshMe]
  );

  const signInProvider = useCallback(
    async (provider: 'google' | 'facebook' | 'apple' | 'github') => {
      if (config?.authMode === 'local') {
        await signInLocalHelper(`${provider}.player@tierbrawl.local`, `${provider.toUpperCase()} Host`);
        closeAuthModal();
        return;
      }
      const fbAuth = getFirebaseAuth();
      if (!fbAuth) throw new Error('Firebase Auth is not initialized.');
      await signInWithProvider(fbAuth, provider);
      await refreshMe();
      closeAuthModal();
    },
    [closeAuthModal, config?.authMode, refreshMe, signInLocalHelper]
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

  const signInEmail = useCallback(
    async (email: string, password: string) => {
      if (config?.authMode === 'local') {
        if (password.length < 6) throw new Error('Password must be at least 6 characters.');
        await signInLocalHelper(email);
        closeAuthModal();
        return;
      }
      const fbAuth = getFirebaseAuth();
      if (!fbAuth) throw new Error('Firebase Auth is not initialized.');
      await signInEmailPassword(fbAuth, email, password);
      await refreshMe();
      closeAuthModal();
    },
    [closeAuthModal, config?.authMode, refreshMe, signInLocalHelper]
  );

  const registerEmail = useCallback(
    async (email: string, password: string, displayName: string) => {
      if (config?.authMode === 'local') {
        if (password.length < 6) throw new Error('Password must be at least 6 characters.');
        await signInLocalHelper(email, displayName);
        closeAuthModal();
        return;
      }
      const fbAuth = getFirebaseAuth();
      if (!fbAuth) throw new Error('Firebase Auth is not initialized.');
      await registerEmailPassword(fbAuth, email, password, displayName);
      await refreshMe();
      closeAuthModal();
    },
    [closeAuthModal, config?.authMode, refreshMe, signInLocalHelper]
  );

  const sendPasswordReset = useCallback(
    async (email: string) => {
      if (config?.authMode === 'local') return;
      const fbAuth = getFirebaseAuth();
      if (!fbAuth) throw new Error('Firebase Auth is not initialized.');
      await resetEmailPassword(fbAuth, email);
    },
    [config?.authMode]
  );

  const signOutUser = useCallback(async () => {
    if (config?.authMode === 'local') {
      localUserRef.current = null;
      localStorage.removeItem(LOCAL_USER_STORAGE_KEY);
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
      localUserRef.current = null;
      localStorage.removeItem(LOCAL_USER_STORAGE_KEY);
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
        signInEmail,
        registerEmail,
        sendPasswordReset,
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
