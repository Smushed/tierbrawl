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
  facebookAppSecret: string | null;
  adsense: {
    clientId: string | null;
    leaderboardSlot: string | null;
    rectangleSlot: string | null;
  };
  adsTxtLine: string | null;
}

function cleanEnv(name: string): string {
  return (process.env[name] ?? '').trim();
}

export function loadConfig(): AppConfig {
  const nodeEnv = cleanEnv('NODE_ENV') || 'development';
  const isProd = nodeEnv === 'production';
  const isTest = nodeEnv === 'test';
  const port = Number.parseInt(cleanEnv('PORT') || '8080', 10) || 8080;

  const storageModeRaw = cleanEnv('STORAGE_MODE') || (isProd ? 'firestore' : 'memory');
  const storageMode: 'memory' | 'firestore' =
    storageModeRaw === 'firestore' ? 'firestore' : 'memory';

  const authModeRaw = cleanEnv('AUTH_MODE') || (isProd ? 'firebase' : 'local');
  const authMode: 'local' | 'firebase' = authModeRaw === 'firebase' ? 'firebase' : 'local';

  const gcpProjectId =
    cleanEnv('GCP_PROJECT_ID') || cleanEnv('FIREBASE_PROJECT_ID') || 'tierbrawl-live';
  const appDomain = cleanEnv('APP_DOMAIN') || null;
  const appOrigin = (
    cleanEnv('APP_ORIGIN') ||
    (isProd
      ? appDomain
        ? `https://${appDomain}`
        : `https://${gcpProjectId}.web.app`
      : `http://localhost:${port}`)
  ).replace(/\/+$/, '');

  const guestCookieSecret =
    cleanEnv('GUEST_COOKIE_SECRET') ||
    (isProd ? '' : 'dev-tierbrawl-hmac-secret-do-not-use-in-prod-9f4c2a1b8e7d');

  // Strict production & Firestore safety guardrails
  if (authMode === 'local' && storageMode === 'firestore') {
    throw new Error('FATAL: AUTH_MODE=local cannot be combined with STORAGE_MODE=firestore.');
  }
  if (isProd) {
    if (authMode === 'local') {
      throw new Error('FATAL: AUTH_MODE=local is strictly forbidden when NODE_ENV=production.');
    }
    if (storageMode !== 'firestore') {
      throw new Error('FATAL: STORAGE_MODE must be "firestore" when NODE_ENV=production.');
    }
    if (!guestCookieSecret || guestCookieSecret.length < 32) {
      throw new Error('FATAL: GUEST_COOKIE_SECRET must be set (>= 32 chars) in production.');
    }
  }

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

  const discordClientId = cleanEnv('DISCORD_CLIENT_ID');
  const discordClientSecret = cleanEnv('DISCORD_CLIENT_SECRET');
  const discord =
    discordClientId && discordClientSecret
      ? { clientId: discordClientId, clientSecret: discordClientSecret }
      : null;

  const facebookAppSecret = cleanEnv('FACEBOOK_APP_SECRET') || null;
  const adsenseClientId = cleanEnv('ADSENSE_CLIENT_ID') || null;
  const adsenseLeaderboardSlot = cleanEnv('ADSENSE_LEADERBOARD_SLOT') || null;
  const adsenseRectangleSlot = cleanEnv('ADSENSE_RECTANGLE_SLOT') || null;
  const adsTxtLine = cleanEnv('ADS_TXT_LINE') || null;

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
    facebookAppSecret,
    adsense: {
      clientId: adsenseClientId,
      leaderboardSlot: adsenseLeaderboardSlot,
      rectangleSlot: adsenseRectangleSlot,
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
      facebook: fbActive,
      apple: fbActive,
      github: fbActive,
      emailPassword: true,
    },
    adsense: {
      enabled: Boolean(config.adsense.clientId),
      clientId: config.adsense.clientId,
      leaderboardSlot: config.adsense.leaderboardSlot,
      rectangleSlot: config.adsense.rectangleSlot,
    },
  };
}
