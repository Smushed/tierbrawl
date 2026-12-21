import fs from 'node:fs';
import path from 'node:path';
import type { AppPublicConfig } from '../../shared/types.js';

export interface AppConfig {
  nodeEnv: string;
  isProd: boolean;
  isTest: boolean;
  port: number;
  storageMode: 'memory' | 'firestore';
  authMode: 'local' | 'firebase';
  appOrigin: string;
  appDomain: string | null;
  gcpProjectId: string;
  guestCookieSecret: string;
  firebase: {
    projectId: string;
    apiKey: string;
    authDomain: string;
    appId: string;
  } | null;
  discord: {
    clientId: string;
    clientSecret: string;
  } | null;
  adsense: {
    clientId: string | null;
    leaderboardSlot: string | null;
    rectangleSlot: string | null;
  };
  imageSearch?: {
    pexelsApiKey: string | null;
    openverseClientId: string | null;
    openverseClientSecret: string | null;
  };
  adsTxtLine: string | null;
}

const CLOUD_RUNTIME_ENV_KEYS = [
  'K_SERVICE',
  'K_REVISION',
  'K_CONFIGURATION',
  'CLOUD_RUN_JOB',
  'GAE_ENV',
  'FUNCTION_TARGET',
  'FUNCTION_NAME',
] as const;

function cleanEnv(name: string): string {
  return (process.env[name] ?? '').trim();
}

const LOCAL_DEV_IMAGE_ENV_KEYS = new Set([
  'OPENVERSE_CLIENT_ID',
  'OPENVERSE_CLIENT_SECRET',
  'PEXELS_API_KEY',
]);

function readLocalDevImageEnvFallbacks(): Record<string, string> {
  const out: Record<string, string> = {};
  const candidates = ['.env.local', '.env', '.env.gcp'];
  const roots = [process.cwd(), path.resolve(process.cwd(), '..')];
  for (const root of roots) {
    for (const file of candidates) {
      const fullPath = path.join(root, file);
      if (!fs.existsSync(fullPath)) continue;
      try {
        const content = fs.readFileSync(fullPath, 'utf8');
        for (const rawLine of content.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith('#')) continue;
          const eq = line.indexOf('=');
          if (eq <= 0) continue;
          const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
          if (!LOCAL_DEV_IMAGE_ENV_KEYS.has(key) || out[key]) continue;
          let val = line.slice(eq + 1).trim();
          if (
            (val.startsWith('"') && val.endsWith('"')) ||
            (val.startsWith("'") && val.endsWith("'"))
          ) {
            val = val.slice(1, -1).trim();
          }
          if (val) out[key] = val;
        }
      } catch {
        // Ignore unreadable local env files
      }
    }
  }
  return out;
}

export function isManagedCloudRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return CLOUD_RUNTIME_ENV_KEYS.some((key) => Boolean((env[key] ?? '').trim()));
}

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function loadConfig(): AppConfig {
  const nodeEnv = cleanEnv('NODE_ENV') || 'development';
  const isProd = nodeEnv === 'production';
  const isTest = nodeEnv === 'test';
  const isCloud = isManagedCloudRuntime();
  const port = Number.parseInt(cleanEnv('PORT') || '8080', 10) || 8080;

  const storageModeRaw = cleanEnv('STORAGE_MODE') || (isProd || isCloud ? 'firestore' : 'memory');
  if (storageModeRaw !== 'memory' && storageModeRaw !== 'firestore') {
    throw new Error(
      `FATAL: Invalid STORAGE_MODE "${storageModeRaw}". Expected "memory" or "firestore".`
    );
  }
  const storageMode: 'memory' | 'firestore' = storageModeRaw;

  const authModeRaw = cleanEnv('AUTH_MODE') || (isProd || isCloud ? 'firebase' : 'local');
  if (authModeRaw !== 'local' && authModeRaw !== 'firebase') {
    throw new Error(
      `FATAL: Invalid AUTH_MODE "${authModeRaw}". Expected "firebase" or "local".`
    );
  }
  const authMode: 'local' | 'firebase' = authModeRaw;

  const gcpProjectId =
    cleanEnv('GCP_PROJECT_ID') || cleanEnv('FIREBASE_PROJECT_ID') || 'tierbrawl-live';
  const appDomain = cleanEnv('APP_DOMAIN') || null;
  const appOrigin = (
    cleanEnv('APP_ORIGIN') ||
    (isProd || isCloud
      ? appDomain
        ? `https://${appDomain}`
        : `https://${gcpProjectId}.web.app`
      : `http://localhost:${port}`)
  ).replace(/\/+$/, '');

  const guestCookieSecret =
    cleanEnv('GUEST_COOKIE_SECRET') ||
    (isProd || isCloud ? '' : 'dev-tierbrawl-hmac-secret-do-not-use-in-prod-9f4c2a1b8e7d');

  const fbProjectId = cleanEnv('FIREBASE_PROJECT_ID');
  const fbApiKey = cleanEnv('FIREBASE_API_KEY');
  const fbAuthDomain = cleanEnv('FIREBASE_AUTH_DOMAIN');
  const fbAppId = cleanEnv('FIREBASE_APP_ID');

  const firebase =
    fbProjectId && fbApiKey && fbAuthDomain && fbAppId
      ? {
          projectId: fbProjectId,
          apiKey: fbApiKey,
          authDomain: fbAuthDomain,
          appId: fbAppId,
        }
      : null;

  // Strict fail-closed production, cloud runtime & loopback safety guardrails
  if (authMode === 'local') {
    if (isProd) {
      throw new Error('FATAL: AUTH_MODE=local is strictly forbidden when NODE_ENV=production.');
    }
    if (isCloud) {
      throw new Error('FATAL: AUTH_MODE=local is strictly forbidden in a managed cloud runtime.');
    }
    if (storageMode !== 'memory') {
      throw new Error('FATAL: AUTH_MODE=local cannot be combined with STORAGE_MODE=firestore.');
    }
    if (!isLoopbackOrigin(appOrigin)) {
      throw new Error(
        `FATAL: AUTH_MODE=local requires a loopback http:// APP_ORIGIN (got "${appOrigin}").`
      );
    }
  }
  if (isProd || isCloud) {
    if (storageMode !== 'firestore') {
      throw new Error('FATAL: STORAGE_MODE must be "firestore" in production or cloud runtimes.');
    }
    if (!guestCookieSecret || guestCookieSecret.length < 32) {
      throw new Error('FATAL: GUEST_COOKIE_SECRET must be set (>= 32 chars) in production.');
    }
    if (!firebase) {
      throw new Error('FATAL: Firebase Web SDK config (FIREBASE_*) is required in production.');
    }
  }

  const discordClientId = cleanEnv('DISCORD_CLIENT_ID');
  const discordClientSecret = cleanEnv('DISCORD_CLIENT_SECRET');
  const discord =
    discordClientId && discordClientSecret
      ? { clientId: discordClientId, clientSecret: discordClientSecret }
      : null;

  const adsenseClientId = cleanEnv('ADSENSE_CLIENT_ID') || null;
  const adsenseLeaderboardSlot = cleanEnv('ADSENSE_LEADERBOARD_SLOT') || null;
  const adsenseRectangleSlot = cleanEnv('ADSENSE_RECTANGLE_SLOT') || null;
  const adsTxtLine = cleanEnv('ADS_TXT_LINE') || null;
  const localDevImgEnv = !isProd && !isCloud && !isTest ? readLocalDevImageEnvFallbacks() : {};
  const pexelsApiKey = cleanEnv('PEXELS_API_KEY') || localDevImgEnv.PEXELS_API_KEY || null;
  const openverseClientId =
    cleanEnv('OPENVERSE_CLIENT_ID') || localDevImgEnv.OPENVERSE_CLIENT_ID || null;
  const openverseClientSecret =
    cleanEnv('OPENVERSE_CLIENT_SECRET') || localDevImgEnv.OPENVERSE_CLIENT_SECRET || null;

  return {
    nodeEnv,
    isProd,
    isTest,
    port,
    storageMode,
    authMode,
    appOrigin,
    appDomain,
    gcpProjectId,
    guestCookieSecret,
    firebase,
    discord,
    adsense: {
      clientId: adsenseClientId,
      leaderboardSlot: adsenseLeaderboardSlot,
      rectangleSlot: adsenseRectangleSlot,
    },
    imageSearch: {
      pexelsApiKey,
      openverseClientId,
      openverseClientSecret,
    },
    adsTxtLine,
  };
}

export function getPublicConfig(config: AppConfig): AppPublicConfig {
  const fbActive = config.authMode === 'firebase' && config.firebase !== null;
  return {
    appName: 'Tier Brawl',
    appOrigin: config.appOrigin,
    authMode: config.authMode,
    firebase: config.firebase,
    providers: {
      google: fbActive,
      discord: fbActive && config.discord !== null,
    },
    adsense: {
      enabled: Boolean(config.adsense.clientId),
      clientId: config.adsense.clientId,
      leaderboardSlot: config.adsense.leaderboardSlot,
      rectangleSlot: config.adsense.rectangleSlot,
    },
  };
}
