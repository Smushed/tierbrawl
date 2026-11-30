import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type Auth,
  type User,
} from 'firebase/auth';
import type { AppPublicConfig } from '../../../shared/types';

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;

export function initFirebaseClient(config: AppPublicConfig): Auth | null {
  if (config.authMode !== 'firebase' || !config.firebase) return null;
  if (!appInstance) {
    appInstance =
      getApps().length > 0 ? getApps()[0]! : initializeApp(config.firebase);
  }
  if (!authInstance) {
    authInstance = getAuth(appInstance);
  }
  return authInstance;
}

export function getFirebaseAuth(): Auth | null {
  return authInstance;
}

export function subscribeFirebaseAuth(
  auth: Auth,
  cb: (user: User | null) => void
): () => void {
  return onAuthStateChanged(auth, cb);
}

export async function signInWithProvider(
  auth: Auth,
  _providerName: 'google'
): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return cred.user;
}

export async function signInEmailPassword(
  auth: Auth,
  email: string,
  password: string
): Promise<User> {
  const cred = await signInWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function registerEmailPassword(
  auth: Auth,
  email: string,
  password: string,
  displayName: string
): Promise<User> {
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  if (displayName.trim()) {
    await updateProfile(cred.user, { displayName: displayName.trim().slice(0, 32) });
    // Force ID token refresh so backend immediately sees updated display name claim
    await cred.user.getIdToken(true);
  }
  return cred.user;
}

export async function resetEmailPassword(auth: Auth, email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email);
}

export async function signInWithDiscordToken(auth: Auth, customToken: string): Promise<User> {
  const cred = await signInWithCustomToken(auth, customToken);
  return cred.user;
}

export async function signOutFirebase(auth: Auth): Promise<void> {
  await signOut(auth);
}
