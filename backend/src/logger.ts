import crypto from 'node:crypto';
import type { Request } from 'express';

const SECRET_KEY_RE =
  /password|secret|authorization|cookie|set-cookie|__session|id_?token|custom_?token|access_?token|refresh_?token|oauth_?code|signed_request|guesttokenhash|private_key|api_?key|credential|bearer|(?:^|_)token$/i;

const SECRET_STRING_REPLACEMENTS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9\-_.~+/]+=*/gi, 'Bearer [REDACTED]'],
  [/\beyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\b/g, '[REDACTED_JWT]'],
];

export function hashEmailSha256(email: string | null | undefined): string | null {
  if (!email) return null;
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return null;
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    let scrubbed = value;
    for (const [pattern, replacement] of SECRET_STRING_REPLACEMENTS) {
      scrubbed = scrubbed.replace(pattern, replacement);
    }
    return scrubbed;
  }

  if (typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => redactSecrets(item, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY_RE.test(k) || (k === 'code' && typeof v === 'string' && v.length > 16)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactSecrets(v, depth + 1);
    }
  }
  return out;
}

export function getClientIp(req: Request): string {
  // Rely on Express's trust-proxy resolved req.ip rather than spoofable leftmost X-Forwarded-For
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export interface MonetizationFlags {
  doNotSell: boolean;
  gpcSignal: boolean;
  commercialSaleEligible: boolean;
}

export function computeMonetizationFlags(
  req: Request,
  sessionDoNotSell: boolean,
  accountDoNotSell: boolean
): MonetizationFlags {
  const gpcHeader = String(req.headers['sec-gpc'] ?? '').trim();
  const dnsHeader = String(req.headers['x-do-not-sell'] ?? '').trim();
  const gpcSignal = gpcHeader === '1';
  const doNotSell = gpcSignal || dnsHeader === '1' || sessionDoNotSell || accountDoNotSell;
  return {
    doNotSell,
    gpcSignal,
    commercialSaleEligible: !doNotSell,
  };
}

export interface CommercialEventPayload {
  event: string;
  severity?: 'INFO' | 'WARNING' | 'ERROR';
  requestId?: string;
  ip?: string;
  userAgent?: string;
  accountUid?: string | null;
  email?: string | null;
  guestId?: string | null;
  monetizationFlags?: MonetizationFlags;
  roomCode?: string;
  roomTopic?: string;
  packId?: string | null;
  itemPool?: string[];
  placements?: Record<string, string>;
  superlatives?: Array<{ id: string; subject: string; metric: string }>;
  fanVote?: { category: string; targetParticipantId: string };
  shareAction?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

export type LogSink = (entry: Record<string, unknown>) => void;

let customLogSink: LogSink | null = null;

export function setLogSinkForTests(sink: LogSink | null): void {
  customLogSink = sink;
}

export function logCommercialEvent(payload: CommercialEventPayload): void {
  const severity = payload.severity ?? 'INFO';
  const emailSha256 = hashEmailSha256(payload.email);

  const rawEntry: Record<string, unknown> = {
    severity,
    timestamp: new Date().toISOString(),
    service: 'tierbrawl',
    event: payload.event,
    requestId: payload.requestId ?? null,
    ip: payload.ip ?? null,
    userAgent: payload.userAgent ?? null,
    accountUid: payload.accountUid ?? null,
    email: payload.email ?? null,
    emailSha256,
    guestId: payload.guestId ?? null,
    monetizationFlags: payload.monetizationFlags ?? {
      doNotSell: false,
      gpcSignal: false,
      commercialSaleEligible: true,
    },
    ...(payload.roomCode ? { roomCode: payload.roomCode } : {}),
    ...(payload.roomTopic ? { roomTopic: payload.roomTopic } : {}),
    ...(payload.packId !== undefined ? { packId: payload.packId } : {}),
    ...(payload.itemPool ? { itemPool: payload.itemPool } : {}),
    ...(payload.placements ? { placements: payload.placements } : {}),
    ...(payload.superlatives ? { superlatives: payload.superlatives } : {}),
    ...(payload.fanVote ? { fanVote: payload.fanVote } : {}),
    ...(payload.shareAction ? { shareAction: payload.shareAction } : {}),
    ...(payload.meta ? { meta: payload.meta } : {}),
  };

  const sanitized = redactSecrets(rawEntry) as Record<string, unknown>;

  if (customLogSink) {
    customLogSink(sanitized);
    return;
  }

  if (process.env.NODE_ENV === 'test') {
    return;
  }

  const line = JSON.stringify(sanitized);
  if (severity === 'ERROR') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}
