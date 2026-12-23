import type { Request } from 'express';

const SECRET_KEY_RE =
  /password|secret|authorization|cookie|set-cookie|__session|id_?token|custom_?token|access_?token|refresh_?token|oauth_?code|code_?verifier|verifier|nonce|signed_request|guesttokenhash|private_key|api_?key|credential|bearer|(?:^|_)token$|email|emailsha256|guestid|placements|client_?ip|^ip$/i;

const SECRET_STRING_REPLACEMENTS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9\-_.~+/]+=*/gi, 'Bearer [REDACTED]'],
  [/\beyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\b/g, '[REDACTED_JWT]'],
];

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

export function getClientIp(req: Request, trustedHops = 1): string {
  const xffRaw = req.headers['x-forwarded-for'];
  const xffHeader = Array.isArray(xffRaw) ? xffRaw.join(',') : (xffRaw ?? '');
  if (xffHeader && trustedHops > 0) {
    const parts = xffHeader
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      const idx = Math.max(0, parts.length - trustedHops);
      return parts[idx] ?? 'unknown';
    }
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export interface OperationalEventPayload {
  event: string;
  severity?: 'INFO' | 'WARNING' | 'ERROR';
  requestId?: string;
  roomCode?: string;
  packId?: string | null;
  meta?: Record<string, unknown>;
}

export type LogSink = (entry: Record<string, unknown>) => void;

let customLogSink: LogSink | null = null;

export function setLogSinkForTests(sink: LogSink | null): void {
  customLogSink = sink;
}

/**
 * Clean operational logging with ZERO PII (no email, emailSha256, IP, guestId, accountUid,
 * user-agent profiling, or blind-phase ballot placements).
 */
export function logOperationalEvent(payload: OperationalEventPayload): void {
  const severity = payload.severity ?? 'INFO';

  const rawEntry: Record<string, unknown> = {
    severity,
    timestamp: new Date().toISOString(),
    service: 'tierbrawl',
    event: payload.event,
    requestId: payload.requestId ?? null,
    ...(payload.roomCode ? { roomCode: payload.roomCode } : {}),
    ...(payload.packId !== undefined ? { packId: payload.packId } : {}),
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
