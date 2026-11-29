import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

export function getFirebaseAdminApp(projectId: string): App {
  if (getApps().length > 0) {
    return getApp();
  }
  return initializeApp({ projectId });
}

export function getAdminAuth(projectId: string): Auth {
  return getAuth(getFirebaseAdminApp(projectId));
}

export function getAdminFirestore(projectId: string): Firestore {
  return getFirestore(getFirebaseAdminApp(projectId));
}
