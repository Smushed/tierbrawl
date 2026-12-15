import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { AppConfig } from './config.js';
import { HttpError } from './errors.js';
import { getAdminAuth } from './firebaseAdmin.js';

export const SESSION_COOKIE_NAME = '__session';

export interface SessionCookiePayload {
  v: 1;
  gid?: string;
  dns?: boolean;
  oauth?: {
    state: string;
    next: string;
    exp: number;
  };
}

export interface VerifiedUser {
  uid: string;
  displayName: string;
  email: string | null;
  providerIds: string[];
}

export interface RequestIdentity {
  user: VerifiedUser | null;
  guestId: string | null;
  session: SessionCookiePayload;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

function hmacSign(data: string, secret: string): string {
  return base64UrlEncode(crypto.createHmac('sha256', secret).update(data, 'utf8').digest());
}

export function signSessionCookie(payload: SessionCookiePayload, secret: string): string {
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = hmacSign(encoded, secret);
  return `${encoded}.${sig}`;
}

export function verifySessionCookie(rawValue: string | undefined, secret: string): SessionCookiePayload {
  if (!rawValue) return { v: 1 };
  const dot = rawValue.indexOf('.');
  if (dot <= 0 || dot !== rawValue.lastIndexOf('.')) return { v: 1 };

  const encoded = rawValue.slice(0, dot);
  const sig = rawValue.slice(dot + 1);
  if (!encoded || !sig) return { v: 1 };

  const expected = hmacSign(encoded, secret);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { v: 1 };
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(encoded).toString('utf8')) as Partial<SessionCookiePayload>;
    if (parsed.v !== 1) return { v: 1 };
    const clean: SessionCookiePayload = { v: 1 };
    if (typeof parsed.gid === 'string' && /^[a-f0-9-]{8,64}$/i.test(parsed.gid)) {
      clean.gid = parsed.gid;
    }
    if (typeof parsed.dns === 'boolean') {
      clean.dns = parsed.dns;
    }
    if (
      parsed.oauth &&
      typeof parsed.oauth.state === 'string' &&
      typeof parsed.oauth.next === 'string' &&
      typeof parsed.oauth.exp === 'number'
    ) {
      clean.oauth = parsed.oauth;
    }
    return clean;
  } catch {
    return { v: 1 };
  }
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(value);
      } catch {
        out[key] = value;
      }
    }
  }
  return out;
}

export function writeSessionCookie(
  res: Response,
  payload: SessionCookiePayload,
  config: AppConfig
): void {
  const signed = signSessionCookie(payload, config.guestCookieSecret);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(signed)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=31536000',
  ];
  if (config.isProd || config.appOrigin.startsWith('https://')) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: Response, config: AppConfig): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (config.isProd || config.appOrigin.startsWith('https://')) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function ensureGuestId(
  res: Response,
  session: SessionCookiePayload,
  config: AppConfig
): { guestId: string; session: SessionCookiePayload } {
  if (session.gid) {
    return { guestId: session.gid, session };
  }
  const guestId = crypto.randomUUID();
  const next: SessionCookiePayload = { ...session, v: 1, gid: guestId };
  writeSessionCookie(res, next, config);
  return { guestId, session: next };
}

const DISCORD_ID_RE = /^\d{1,24}$/;
const LOCAL_UID_RE = /^local-(?:google|discord)-[a-z0-9-]{1,40}$/;
const ALLOWED_LOCAL_PROVIDERS = new Set(['google.com', 'discord']);
const LOCAL_DEV_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

export function isLoopbackRemoteAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const normalized = addr.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

export function signLocalDevToken(
  user: {
    uid: string;
    displayName: string;
    email: string | null;
    providerIds: string[];
  },
  secret: string,
  ttlMs = LOCAL_DEV_TOKEN_TTL_MS
): string {
  const payload = {
    v: 1,
    uid: user.uid,
    displayName: user.displayName,
    email: user.email,
    providerIds: user.providerIds,
    exp: Date.now() + ttlMs,
  };
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = hmacSign(encoded, secret);
  return `local.${encoded}.${sig}`;
}

export function verifyLocalDevToken(token: string, secret: string): VerifiedUser {
  if (!token.startsWith('local.')) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid local authentication token.');
  }
  const rest = token.slice('local.'.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot !== rest.lastIndexOf('.')) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid local authentication token.');
  }

  const encoded = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  if (!encoded || !sig) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid local authentication token.');
  }

  const expected = hmacSign(encoded, secret);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid or expired local authentication token.');
  }

  try {
    const json = JSON.parse(base64UrlDecode(encoded).toString('utf8')) as {
      v?: unknown;
      uid?: unknown;
      displayName?: unknown;
      email?: unknown;
      providerIds?: unknown;
      exp?: unknown;
    };
    if (json.v !== 1 || typeof json.exp !== 'number' || Date.now() > json.exp) {
      throw new Error('Expired');
    }
    if (typeof json.uid !== 'string' || !LOCAL_UID_RE.test(json.uid)) {
      throw new Error('Bad uid');
    }
    const displayName =
      typeof json.displayName === 'string' && json.displayName.trim()
        ? json.displayName.trim().slice(0, 32)
        : 'Host';
    const email =
      typeof json.email === 'string' && json.email.includes('@')
        ? json.email.trim().toLowerCase().slice(0, 120)
        : null;
    const providerIds = Array.isArray(json.providerIds)
      ? json.providerIds.filter(
          (p): p is string => typeof p === 'string' && ALLOWED_LOCAL_PROVIDERS.has(p)
        )
      : [];
    if (providerIds.length === 0) {
      throw new Error('Unsupported provider');
    }
    return { uid: json.uid, displayName, email, providerIds };
  } catch {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid or expired local authentication token.');
  }
}

export function verifyDecodedFirebaseUser(decoded: {
  uid: string;
  email?: unknown;
  name?: unknown;
  provider?: unknown;
  discordId?: unknown;
  firebase?: { sign_in_provider?: string };
}): VerifiedUser {
  const rawProvider = decoded.firebase?.sign_in_provider;
  const isGoogle = rawProvider === 'google.com';
  const isDiscord =
    rawProvider === 'custom' &&
    decoded.provider === 'discord' &&
    typeof decoded.discordId === 'string' &&
    DISCORD_ID_RE.test(decoded.discordId) &&
    decoded.uid === `discord:${decoded.discordId}`;

  if (!isGoogle && !isDiscord) {
    throw new HttpError(
      401,
      'UNSUPPORTED_AUTH_PROVIDER',
      'Only Google and Discord accounts are supported.'
    );
  }

  const providerIds = isDiscord ? ['discord'] : ['google.com'];
  const email =
    typeof decoded.email === 'string' && decoded.email.includes('@')
      ? decoded.email.trim().toLowerCase()
      : null;
  const fallbackName = email ? email.split('@')[0] ?? 'Player' : 'Player';
  const displayName = (
    (typeof decoded.name === 'string' && decoded.name.trim()) ||
    fallbackName
  ).slice(0, 32);

  return {
    uid: decoded.uid,
    displayName,
    email,
    providerIds,
  };
}

export async function verifyBearerUser(
  req: Request,
  config: AppConfig,
  options?: { checkRevoked?: boolean; localAuthSecret?: string | null }
): Promise<VerifiedUser | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;

  if (config.authMode === 'local') {
    if (config.isProd || config.storageMode !== 'memory' || !options?.localAuthSecret) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Local authentication is disabled.');
    }
    if (!isLoopbackRemoteAddress(req.socket?.remoteAddress)) {
      throw new HttpError(
        403,
        'LOOPBACK_REQUIRED',
        'Local authentication is restricted to loopback connections.'
      );
    }
    return verifyLocalDevToken(token, options.localAuthSecret);
  }

  let decoded;
  try {
    decoded = await getAdminAuth(config.gcpProjectId).verifyIdToken(
      token,
      options?.checkRevoked ?? false
    );
  } catch {
    throw new HttpError(401, 'UNAUTHORIZED', 'Invalid or expired Firebase ID token.');
  }

  return verifyDecodedFirebaseUser(decoded);
}

export async function resolveRequestIdentity(
  req: Request,
  config: AppConfig,
  options?: { checkRevoked?: boolean; localAuthSecret?: string | null }
): Promise<RequestIdentity> {
  const cookies = parseCookieHeader(req.headers.cookie);
  const session = verifySessionCookie(cookies[SESSION_COOKIE_NAME], config.guestCookieSecret);
  const user = await verifyBearerUser(req, config, options);
  return {
    user,
    guestId: session.gid ?? null,
    session,
  };
}

export function sanitizeReturnPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return '/';
  }
  return trimmed.slice(0, 200);
}

export function startDiscordOAuth(
  req: Request,
  res: Response,
  session: SessionCookiePayload,
  config: AppConfig
): string {
  if (!config.discord || config.authMode !== 'firebase') {
    throw new HttpError(
      503,
      'DISCORD_NOT_CONFIGURED',
      'Discord OAuth2 is not configured on this server yet.'
    );
  }
  const state = crypto.randomBytes(24).toString('hex');
  const nextPath = sanitizeReturnPath(req.query.next);
  const updated: SessionCookiePayload = {
    ...session,
    v: 1,
    oauth: {
      state,
      next: nextPath,
      exp: Date.now() + 10 * 60 * 1000,
    },
  };
  writeSessionCookie(res, updated, config);

  const redirectUri = `${config.appOrigin}/api/auth/discord/callback`;
  const params = new URLSearchParams({
    client_id: config.discord.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'identify email',
    state,
    prompt: 'consent',
  });
  return `https://discord.com/api/oauth2/authorize?${params.toString()}`;
}

export async function completeDiscordOAuth(
  req: Request,
  res: Response,
  session: SessionCookiePayload,
  config: AppConfig
): Promise<{ customToken: string; nextPath: string; uid: string; email: string | null; displayName: string }> {
  if (!config.discord || config.authMode !== 'firebase') {
    throw new HttpError(503, 'DISCORD_NOT_CONFIGURED', 'Discord OAuth2 is not configured.');
  }

  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';

  const oauthState = session.oauth;
  // Always clear oauth state from __session once consumed
  const clearedSession: SessionCookiePayload = {
    v: 1,
    ...(session.gid ? { gid: session.gid } : {}),
    ...(session.dns !== undefined ? { dns: session.dns } : {}),
  };
  writeSessionCookie(res, clearedSession, config);

  if (!code || !state || !oauthState || Date.now() > oauthState.exp) {
    throw new HttpError(400, 'INVALID_OAUTH_STATE', 'Discord sign-in state expired or invalid.');
  }

  const a = Buffer.from(state, 'utf8');
  const b = Buffer.from(oauthState.state, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new HttpError(400, 'INVALID_OAUTH_STATE', 'Discord sign-in state mismatch.');
  }

  const redirectUri = `${config.appOrigin}/api/auth/discord/callback`;
  const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.discord.clientId,
      client_secret: config.discord.clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    throw new HttpError(502, 'DISCORD_TOKEN_ERROR', 'Failed to verify Discord OAuth code.');
  }

  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new HttpError(502, 'DISCORD_TOKEN_ERROR', 'Discord did not return an access token.');
  }

  const meRes = await fetch('https://discord.com/api/users/@me', {
    headers: { Authorization: `Bearer ${tokenJson.access_token}` },
  });
  if (!meRes.ok) {
    throw new HttpError(502, 'DISCORD_PROFILE_ERROR', 'Failed to load Discord user profile.');
  }

  const me = (await meRes.json()) as {
    id?: string;
    username?: string;
    global_name?: string;
    email?: string;
    verified?: boolean;
  };
  if (typeof me.id !== 'string' || !DISCORD_ID_RE.test(me.id)) {
    throw new HttpError(502, 'DISCORD_PROFILE_ERROR', 'Discord profile missing valid user ID.');
  }

  const uid = `discord:${me.id}`;
  const displayName = (me.global_name || me.username || 'Discord Player').trim().slice(0, 32);
  // Only trust verified Discord emails
  const verifiedEmail =
    me.verified === true && typeof me.email === 'string' && me.email.includes('@')
      ? me.email.trim().toLowerCase()
      : null;

  const adminAuth = getAdminAuth(config.gcpProjectId);
  let exists = false;
  try {
    await adminAuth.getUser(uid);
    exists = true;
  } catch {
    exists = false;
  }

  if (exists) {
    try {
      await adminAuth.updateUser(uid, {
        displayName,
        ...(verifiedEmail ? { email: verifiedEmail, emailVerified: true } : {}),
      });
    } catch {
      // Email may already belong to another provider account; still update displayName cleanly
      await adminAuth.updateUser(uid, { displayName });
    }
  } else {
    try {
      await adminAuth.createUser({
        uid,
        displayName,
        ...(verifiedEmail ? { email: verifiedEmail, emailVerified: true } : {}),
      });
    } catch {
      await adminAuth.createUser({ uid, displayName });
    }
  }

  const customToken = await adminAuth.createCustomToken(uid, {
    provider: 'discord',
    discordId: me.id,
  });

  return {
    customToken,
    nextPath: sanitizeReturnPath(oauthState.next),
    uid,
    email: verifiedEmail,
    displayName,
  };
}
