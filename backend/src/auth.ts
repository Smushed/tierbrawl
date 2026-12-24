import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { LruCache } from './cache.js';
import type { AppConfig } from './config.js';
import { HttpError } from './errors.js';
import { getAdminAuth } from './firebaseAdmin.js';

export const SESSION_COOKIE_NAME = '__session';

const DISCORD_FETCH_TIMEOUT_MS = 5_000;
const DISCORD_EXCHANGE_TTL_MS = 60_000;
const TWITCH_FETCH_TIMEOUT_MS = 5_000;
const TWITCH_EXCHANGE_TTL_MS = 60_000;

// In-memory replay guards for 60s single-use custom-token exchange nonces
const consumedDiscordNonces = new LruCache<string, true>(1_000, 2 * 60 * 1000);
const consumedTwitchNonces = new LruCache<string, true>(1_000, 2 * 60 * 1000);

export interface SessionCookiePayload {
  v: 1;
  gid?: string;
  oauth?: {
    provider?: 'discord' | 'twitch';
    state: string;
    verifier: string;
    next: string;
    exp: number;
  };
  /**
   * 60-second single-use Discord custom token exchange payload stored inside __session
   * (Firebase Hosting strips every cookie except __session when rewriting to Cloud Run).
   */
  dex?: {
    n: string;
    ct: string;
    next: string;
    exp: number;
  };
  /**
   * 60-second single-use Twitch custom token exchange payload stored inside __session.
   */
  tex?: {
    n: string;
    ct: string;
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

function deriveExchangeAesKey(secret: string, domain = 'tierbrawl-discord-exchange'): Buffer {
  return crypto.createHash('sha256').update(`${domain}:${secret}`, 'utf8').digest();
}

function encryptExchangeToken(
  plaintext: string,
  secret: string,
  domain = 'tierbrawl-discord-exchange'
): string {
  const key = deriveExchangeAesKey(secret, domain);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${base64UrlEncode(iv)}.${base64UrlEncode(tag)}.${base64UrlEncode(encrypted)}`;
}

function decryptExchangeToken(
  encoded: string,
  secret: string,
  domain = 'tierbrawl-discord-exchange'
): string | null {
  const parts = encoded.split('.');
  if (parts.length !== 3) return null;
  try {
    const iv = base64UrlDecode(parts[0]!);
    const tag = base64UrlDecode(parts[1]!);
    const ciphertext = base64UrlDecode(parts[2]!);
    if (iv.length !== 12 || tag.length !== 16) return null;
    const key = deriveExchangeAesKey(secret, domain);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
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
    if (
      parsed.oauth &&
      typeof parsed.oauth.state === 'string' &&
      typeof parsed.oauth.verifier === 'string' &&
      typeof parsed.oauth.next === 'string' &&
      typeof parsed.oauth.exp === 'number' &&
      (parsed.oauth.provider === undefined ||
        parsed.oauth.provider === 'discord' ||
        parsed.oauth.provider === 'twitch')
    ) {
      clean.oauth = parsed.oauth;
    }
    if (
      parsed.dex &&
      typeof parsed.dex.n === 'string' &&
      typeof parsed.dex.ct === 'string' &&
      typeof parsed.dex.next === 'string' &&
      typeof parsed.dex.exp === 'number'
    ) {
      clean.dex = parsed.dex;
    }
    if (
      parsed.tex &&
      typeof parsed.tex.n === 'string' &&
      typeof parsed.tex.ct === 'string' &&
      typeof parsed.tex.next === 'string' &&
      typeof parsed.tex.exp === 'number'
    ) {
      clean.tex = parsed.tex;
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

export function writeDiscordExchangeCookie(
  res: Response,
  session: SessionCookiePayload,
  payload: { customToken: string; nextPath: string },
  config: AppConfig,
  ttlMs = DISCORD_EXCHANGE_TTL_MS
): void {
  const nonce = crypto.randomBytes(16).toString('hex');
  const nextSession: SessionCookiePayload = {
    v: 1,
    ...(session.gid ? { gid: session.gid } : {}),
    dex: {
      n: nonce,
      ct: encryptExchangeToken(payload.customToken, config.guestCookieSecret),
      next: sanitizeReturnPath(payload.nextPath),
      exp: Date.now() + ttlMs,
    },
  };
  writeSessionCookie(res, nextSession, config);
}

export function consumeDiscordExchangeCookie(
  res: Response,
  session: SessionCookiePayload,
  config: AppConfig
): { customToken: string; nextPath: string } {
  const dex = session.dex;
  // Always clear dex from __session immediately (single-use)
  if (session.gid) {
    writeSessionCookie(res, { v: 1, gid: session.gid }, config);
  } else {
    clearSessionCookie(res, config);
  }

  if (!dex || Date.now() > dex.exp || consumedDiscordNonces.get(dex.n)) {
    throw new HttpError(
      400,
      'INVALID_DISCORD_EXCHANGE',
      'Discord sign-in session expired or already used. Please sign in again.'
    );
  }

  const customToken = decryptExchangeToken(dex.ct, config.guestCookieSecret);
  if (!customToken) {
    throw new HttpError(
      400,
      'INVALID_DISCORD_EXCHANGE',
      'Discord sign-in session could not be verified. Please sign in again.'
    );
  }

  consumedDiscordNonces.set(dex.n, true);
  return {
    customToken,
    nextPath: sanitizeReturnPath(dex.next),
  };
}

export function writeTwitchExchangeCookie(
  res: Response,
  session: SessionCookiePayload,
  payload: { customToken: string; nextPath: string },
  config: AppConfig,
  ttlMs = TWITCH_EXCHANGE_TTL_MS
): void {
  const nonce = crypto.randomBytes(16).toString('hex');
  const nextSession: SessionCookiePayload = {
    v: 1,
    ...(session.gid ? { gid: session.gid } : {}),
    tex: {
      n: nonce,
      ct: encryptExchangeToken(
        payload.customToken,
        config.guestCookieSecret,
        'tierbrawl-twitch-exchange'
      ),
      next: sanitizeReturnPath(payload.nextPath),
      exp: Date.now() + ttlMs,
    },
  };
  writeSessionCookie(res, nextSession, config);
}

export function consumeTwitchExchangeCookie(
  res: Response,
  session: SessionCookiePayload,
  config: AppConfig
): { customToken: string; nextPath: string } {
  const tex = session.tex;
  // Always clear tex from __session immediately (single-use)
  if (session.gid) {
    writeSessionCookie(res, { v: 1, gid: session.gid }, config);
  } else {
    clearSessionCookie(res, config);
  }

  if (!tex || Date.now() > tex.exp || consumedTwitchNonces.get(tex.n)) {
    throw new HttpError(
      400,
      'INVALID_TWITCH_EXCHANGE',
      'Twitch sign-in session expired or already used. Please sign in again.'
    );
  }

  const customToken = decryptExchangeToken(
    tex.ct,
    config.guestCookieSecret,
    'tierbrawl-twitch-exchange'
  );
  if (!customToken) {
    throw new HttpError(
      400,
      'INVALID_TWITCH_EXCHANGE',
      'Twitch sign-in session could not be verified. Please sign in again.'
    );
  }

  consumedTwitchNonces.set(tex.n, true);
  return {
    customToken,
    nextPath: sanitizeReturnPath(tex.next),
  };
}

const DISCORD_ID_RE = /^\d{1,24}$/;
const TWITCH_ID_RE = /^\d{1,24}$/;
const LOCAL_UID_RE = /^local-(?:google|discord|twitch)-[a-z0-9-]{1,40}$/;
const ALLOWED_LOCAL_PROVIDERS = new Set(['google.com', 'discord', 'twitch']);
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
  twitchId?: unknown;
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
  const isTwitch =
    rawProvider === 'custom' &&
    decoded.provider === 'twitch' &&
    typeof decoded.twitchId === 'string' &&
    TWITCH_ID_RE.test(decoded.twitchId) &&
    decoded.uid === `twitch:${decoded.twitchId}`;

  if (!isGoogle && !isDiscord && !isTwitch) {
    throw new HttpError(
      401,
      'UNSUPPORTED_AUTH_PROVIDER',
      'Only Google, Discord, and Twitch accounts are supported.'
    );
  }

  const providerIds = isDiscord ? ['discord'] : isTwitch ? ['twitch'] : ['google.com'];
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

async function fetchDiscordWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = DISCORD_FETCH_TIMEOUT_MS
): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new HttpError(504, 'DISCORD_TIMEOUT', 'Discord sign-in timed out. Please try again.');
    }
    throw new HttpError(502, 'DISCORD_NETWORK_ERROR', 'Could not reach Discord OAuth service.');
  } finally {
    clearTimeout(timer);
  }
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
  const verifier = base64UrlEncode(crypto.randomBytes(32));
  const codeChallenge = base64UrlEncode(
    crypto.createHash('sha256').update(verifier, 'ascii').digest()
  );
  const nextPath = sanitizeReturnPath(req.query.next);
  const updated: SessionCookiePayload = {
    v: 1,
    ...(session.gid ? { gid: session.gid } : {}),
    oauth: {
      provider: 'discord',
      state,
      verifier,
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
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  return `https://discord.com/api/oauth2/authorize?${params.toString()}`;
}

export async function completeDiscordOAuth(
  req: Request,
  res: Response,
  session: SessionCookiePayload,
  config: AppConfig
): Promise<{
  customToken: string;
  nextPath: string;
  uid: string;
  email: string | null;
  displayName: string;
  clearedSession: SessionCookiePayload;
}> {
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
  };
  writeSessionCookie(res, clearedSession, config);

  if (
    !code ||
    !state ||
    !oauthState ||
    (oauthState.provider !== undefined && oauthState.provider !== 'discord') ||
    !oauthState.verifier ||
    Date.now() > oauthState.exp
  ) {
    throw new HttpError(400, 'INVALID_OAUTH_STATE', 'Discord sign-in state expired or invalid.');
  }

  const a = Buffer.from(state, 'utf8');
  const b = Buffer.from(oauthState.state, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new HttpError(400, 'INVALID_OAUTH_STATE', 'Discord sign-in state mismatch.');
  }

  const redirectUri = `${config.appOrigin}/api/auth/discord/callback`;
  const tokenRes = await fetchDiscordWithTimeout('https://discord.com/api/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.discord.clientId,
      client_secret: config.discord.clientSecret,
      grant_type: 'authorization_code',
      code,
      code_verifier: oauthState.verifier,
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

  const meRes = await fetchDiscordWithTimeout('https://discord.com/api/users/@me', {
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
    clearedSession,
  };
}

async function fetchTwitchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = TWITCH_FETCH_TIMEOUT_MS
): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new HttpError(504, 'TWITCH_TIMEOUT', 'Twitch sign-in timed out. Please try again.');
    }
    throw new HttpError(502, 'TWITCH_NETWORK_ERROR', 'Could not reach Twitch OAuth service.');
  } finally {
    clearTimeout(timer);
  }
}

export function startTwitchOAuth(
  req: Request,
  res: Response,
  session: SessionCookiePayload,
  config: AppConfig
): string {
  if (!config.twitch || config.authMode !== 'firebase') {
    throw new HttpError(
      503,
      'TWITCH_NOT_CONFIGURED',
      'Twitch OAuth2 is not configured on this server yet.'
    );
  }
  const state = crypto.randomBytes(24).toString('hex');
  const verifier = base64UrlEncode(crypto.randomBytes(32));
  const codeChallenge = base64UrlEncode(
    crypto.createHash('sha256').update(verifier, 'ascii').digest()
  );
  const nextPath = sanitizeReturnPath(req.query.next);
  const updated: SessionCookiePayload = {
    v: 1,
    ...(session.gid ? { gid: session.gid } : {}),
    oauth: {
      provider: 'twitch',
      state,
      verifier,
      next: nextPath,
      exp: Date.now() + 10 * 60 * 1000,
    },
  };
  writeSessionCookie(res, updated, config);

  const redirectUri = `${config.appOrigin}/api/auth/twitch/callback`;
  const params = new URLSearchParams({
    client_id: config.twitch.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid user:read:email',
    claims: JSON.stringify({
      userinfo: {
        email: null,
        email_verified: null,
        preferred_username: null,
      },
    }),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  return `https://id.twitch.tv/oauth2/authorize?${params.toString()}`;
}

export async function completeTwitchOAuth(
  req: Request,
  res: Response,
  session: SessionCookiePayload,
  config: AppConfig
): Promise<
  | { cancelled: true; nextPath: string; clearedSession: SessionCookiePayload }
  | {
      cancelled: false;
      customToken: string;
      nextPath: string;
      uid: string;
      email: string | null;
      displayName: string;
      clearedSession: SessionCookiePayload;
    }
> {
  if (!config.twitch || config.authMode !== 'firebase') {
    throw new HttpError(503, 'TWITCH_NOT_CONFIGURED', 'Twitch OAuth2 is not configured.');
  }

  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

  const oauthState = session.oauth;
  // Always clear oauth state from __session once consumed
  const clearedSession: SessionCookiePayload = {
    v: 1,
    ...(session.gid ? { gid: session.gid } : {}),
  };
  writeSessionCookie(res, clearedSession, config);

  if (
    !state ||
    !oauthState ||
    oauthState.provider !== 'twitch' ||
    !oauthState.verifier ||
    Date.now() > oauthState.exp
  ) {
    throw new HttpError(400, 'INVALID_OAUTH_STATE', 'Twitch sign-in state expired or invalid.');
  }

  const a = Buffer.from(state, 'utf8');
  const b = Buffer.from(oauthState.state, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new HttpError(400, 'INVALID_OAUTH_STATE', 'Twitch sign-in state mismatch.');
  }

  if (oauthError) {
    return {
      cancelled: true,
      nextPath: sanitizeReturnPath(oauthState.next),
      clearedSession,
    };
  }

  if (!code) {
    throw new HttpError(400, 'INVALID_OAUTH_STATE', 'Twitch sign-in code is missing.');
  }

  const redirectUri = `${config.appOrigin}/api/auth/twitch/callback`;
  const tokenRes = await fetchTwitchWithTimeout('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.twitch.clientId,
      client_secret: config.twitch.clientSecret,
      grant_type: 'authorization_code',
      code,
      code_verifier: oauthState.verifier,
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    throw new HttpError(502, 'TWITCH_TOKEN_ERROR', 'Failed to verify Twitch OAuth code.');
  }

  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new HttpError(502, 'TWITCH_TOKEN_ERROR', 'Twitch did not return an access token.');
  }

  // Fetch OIDC userinfo (for verified email boolean & permanent numeric sub) and Helix users
  // (best-effort, for styled display_name capitalization) in parallel.
  const [userInfoRes, helixResult] = await Promise.all([
    fetchTwitchWithTimeout('https://id.twitch.tv/oauth2/userinfo', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    }),
    fetchTwitchWithTimeout('https://api.twitch.tv/helix/users', {
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
        'Client-Id': config.twitch.clientId,
      },
    }).catch(() => null),
  ]);

  if (!userInfoRes.ok) {
    throw new HttpError(502, 'TWITCH_PROFILE_ERROR', 'Failed to load Twitch user profile.');
  }

  const userInfo = (await userInfoRes.json()) as {
    sub?: string;
    preferred_username?: string;
    email?: string;
    email_verified?: boolean;
  };
  if (typeof userInfo.sub !== 'string' || !TWITCH_ID_RE.test(userInfo.sub)) {
    throw new HttpError(502, 'TWITCH_PROFILE_ERROR', 'Twitch profile missing valid user ID.');
  }

  let helixDisplayName: string | null = null;
  if (helixResult?.ok) {
    try {
      const helixJson = (await helixResult.json()) as {
        data?: Array<{ id?: string; display_name?: string; login?: string }>;
      };
      const first = helixJson.data?.[0];
      if (first && first.id === userInfo.sub && typeof first.display_name === 'string') {
        helixDisplayName = first.display_name.trim() || null;
      }
    } catch {
      // Ignore malformed optional Helix response and fall back to OIDC preferred_username
    }
  }

  const uid = `twitch:${userInfo.sub}`;
  const displayName = (helixDisplayName || userInfo.preferred_username || 'Twitch Player')
    .trim()
    .slice(0, 32);
  // Only trust verified Twitch emails
  const verifiedEmail =
    userInfo.email_verified === true &&
    typeof userInfo.email === 'string' &&
    userInfo.email.includes('@')
      ? userInfo.email.trim().toLowerCase()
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
    provider: 'twitch',
    twitchId: userInfo.sub,
  });

  return {
    cancelled: false,
    customToken,
    nextPath: sanitizeReturnPath(oauthState.next),
    uid,
    email: verifiedEmail,
    displayName,
    clearedSession,
  };
}

export async function exchangeDiscordActivityCode(
  code: string,
  config: AppConfig,
  localAuthSecret: string | null
): Promise<{
  accessToken: string;
  customToken: string;
  displayName: string;
  uid: string;
  email: string | null;
  mode: 'discord' | 'local';
}> {
  if (config.discord && config.authMode === 'firebase') {
    const tokenRes = await fetchDiscordWithTimeout('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.discord.clientId,
        client_secret: config.discord.clientSecret,
        grant_type: 'authorization_code',
        code,
      }),
    });
    if (!tokenRes.ok) {
      throw new HttpError(
        502,
        'DISCORD_TOKEN_ERROR',
        'Failed to exchange Discord Activity authorization code.'
      );
    }
    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    if (!tokenJson.access_token) {
      throw new HttpError(502, 'DISCORD_TOKEN_ERROR', 'Discord did not return an access token.');
    }

    const meRes = await fetchDiscordWithTimeout('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    if (!meRes.ok) {
      throw new HttpError(502, 'DISCORD_PROFILE_ERROR', 'Failed to load Discord Activity profile.');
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
      activity: true,
    });

    return {
      accessToken: tokenJson.access_token,
      customToken,
      displayName,
      uid,
      email: verifiedEmail,
      mode: 'discord',
    };
  }

  if (localAuthSecret) {
    const uid = 'local-discord-activity';
    const displayName = 'Discord Activity Player';
    const email = 'activity.discord@tierbrawl.local';
    const customToken = signLocalDevToken(
      { uid, displayName, email, providerIds: ['discord'] },
      localAuthSecret
    );
    return {
      accessToken: 'local-discord-activity-token',
      customToken,
      displayName,
      uid,
      email,
      mode: 'local',
    };
  }

  throw new HttpError(
    503,
    'DISCORD_ACTIVITY_UNCONFIGURED',
    'Discord Activity OAuth is not configured on this server yet.'
  );
}
