export const MAX_IMAGE_URL_LENGTH = 2048;
export const MAX_INLINE_IMAGE_BYTES = 16 * 1024; // 16 KB decoded
export const MAX_ROOM_INLINE_IMAGES = 40;
export const MAX_GUEST_ROOM_INLINE_IMAGES = 10;
export const MAX_ROOM_INLINE_TOTAL_BYTES = 360 * 1024; // 360 KB total decoded inline payload
export const MAX_ROOM_INLINE_ENCODED_CHARS = 485_000; // <= 485 KB encoded string budget (well under 1 MiB Firestore doc cap)
export const MAX_GUEST_ROOM_INLINE_ENCODED_CHARS = 135_000;

const ALLOWED_DATA_URI_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const ALLOWED_FIRST_PARTY_ART_RE =
  /^\/art\/packs\/[a-z0-9-]{1,64}\/[a-z0-9-]{1,80}\.(?:webp|png|jpg|jpeg)$/;

export interface ImageValidationResult {
  ok: boolean;
  reason?: string;
  isInline?: boolean;
  decodedBytes?: number;
  encodedChars?: number;
}

function decodeBase64PrefixAndSize(b64: string): { bytes: number; head: Uint8Array } | null {
  if (b64.length === 0 || b64.length % 4 !== 0) return null;
  let padding = 0;
  if (b64.endsWith('==')) padding = 2;
  else if (b64.endsWith('=')) padding = 1;

  const bytes = Math.floor((b64.length * 3) / 4) - padding;
  if (bytes <= 0) return null;

  const sample = b64.slice(0, 16);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const out: number[] = [];
  for (let i = 0; i < sample.length; i += 4) {
    const c0 = alphabet.indexOf(sample[i] ?? '');
    const c1 = alphabet.indexOf(sample[i + 1] ?? '');
    const c2Char = sample[i + 2] ?? '=';
    const c3Char = sample[i + 3] ?? '=';
    const c2 = c2Char === '=' ? 0 : alphabet.indexOf(c2Char);
    const c3 = c3Char === '=' ? 0 : alphabet.indexOf(c3Char);
    if (c0 < 0 || c1 < 0 || (c2Char !== '=' && c2 < 0) || (c3Char !== '=' && c3 < 0)) {
      return null;
    }
    out.push((c0 << 2) | (c1 >> 4));
    if (c2Char !== '=') out.push(((c1 & 0x0f) << 4) | (c2 >> 2));
    if (c3Char !== '=') out.push(((c2 & 0x03) << 6) | c3);
  }
  return { bytes, head: new Uint8Array(out) };
}

function hasValidMagicBytes(mime: 'png' | 'jpeg' | 'webp', head: Uint8Array): boolean {
  if (mime === 'png') {
    return head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  }
  if (mime === 'jpeg') {
    return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  }
  return (
    head.length >= 12 &&
    head[0] === 0x52 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x46 &&
    head[8] === 0x57 &&
    head[9] === 0x45 &&
    head[10] === 0x42 &&
    head[11] === 0x50
  );
}

function isPrivateOrForbiddenHost(hostnameRaw: string): boolean {
  const host = hostnameRaw.trim().toLowerCase().replace(/\.$/, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    return true;
  }

  const unbracketed = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (unbracketed.includes(':')) return true;
  if (/^(0x[0-9a-f]+|\d+)$/i.test(unbracketed)) return true;

  const ipv4Parts = unbracketed.split('.');
  if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^(0x[0-9a-f]+|\d+)$/i.test(p))) {
    const octets = ipv4Parts.map((p) => {
      if (p.startsWith('0x') || p.startsWith('0X')) return Number.parseInt(p, 16);
      if (p.length > 1 && p.startsWith('0')) return Number.parseInt(p, 8);
      return Number.parseInt(p, 10);
    });
    if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a = 0, b = 0] = octets;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
  }

  if (!host.includes('.')) return true;
  return false;
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function validateItemImageUrl(rawUrl: string | undefined | null): ImageValidationResult {
  if (rawUrl === undefined || rawUrl === null || rawUrl === '') {
    return { ok: true, isInline: false, decodedBytes: 0, encodedChars: 0 };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: true, isInline: false, decodedBytes: 0, encodedChars: 0 };
  }

  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return { ok: false, reason: 'Image URL contains invalid whitespace or control characters.' };
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:')) {
    if (lower.startsWith('data:image/svg')) {
      return { ok: false, reason: 'SVG data URIs are not allowed.' };
    }
    const match = ALLOWED_DATA_URI_RE.exec(trimmed);
    if (!match) {
      return { ok: false, reason: 'Inline images must be PNG, JPEG, or WebP base64 data URIs.' };
    }
    const mime = match[1] as 'png' | 'jpeg' | 'webp';
    const b64 = match[2] ?? '';
    const decoded = decodeBase64PrefixAndSize(b64);
    if (!decoded) {
      return { ok: false, reason: 'Invalid base64 image payload.' };
    }
    if (decoded.bytes > MAX_INLINE_IMAGE_BYTES) {
      return {
        ok: false,
        reason: `Inline image exceeds ${Math.round(MAX_INLINE_IMAGE_BYTES / 1024)} KB limit.`,
      };
    }
    if (!hasValidMagicBytes(mime, decoded.head)) {
      return { ok: false, reason: 'Inline image header does not match declared image format.' };
    }
    return {
      ok: true,
      isInline: true,
      decodedBytes: decoded.bytes,
      encodedChars: trimmed.length,
    };
  }

  if (trimmed.length > MAX_IMAGE_URL_LENGTH) {
    return { ok: false, reason: `Image URL exceeds ${MAX_IMAGE_URL_LENGTH} characters.` };
  }

  // Traversal-safe first-party bundled pack artwork (/art/packs/<pack-slug>/<item-slug>.webp)
  if (trimmed.startsWith('/')) {
    if (ALLOWED_FIRST_PARTY_ART_RE.test(trimmed)) {
      return { ok: true, isInline: false, decodedBytes: 0, encodedChars: 0 };
    }
    return {
      ok: false,
      reason: 'Relative image paths are restricted to verified first-party pack art.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Image URL must be a valid HTTPS URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Only HTTPS image URLs or inline PNG/JPEG/WebP uploads are allowed.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Image URLs must not contain embedded credentials.' };
  }

  if (parsed.port && parsed.port !== '443') {
    return { ok: false, reason: 'Image URLs must use standard HTTPS port 443.' };
  }

  if (isPrivateOrForbiddenHost(parsed.hostname)) {
    return { ok: false, reason: 'Private, loopback, or local network image hosts are blocked.' };
  }

  const pathnameLower = decodeURIComponentSafe(parsed.pathname).toLowerCase().replace(/\/+$/, '');
  if (pathnameLower.endsWith('.svg') || pathnameLower.endsWith('.svgz')) {
    return { ok: false, reason: 'SVG remote image URLs are not allowed.' };
  }

  return { ok: true, isInline: false, decodedBytes: 0, encodedChars: 0 };
}

export interface RoomImageBudgetLimits {
  maxInlineImages?: number;
  maxInlineTotalBytes?: number;
  maxInlineEncodedChars?: number;
}

export function validateRoomImageBudget(
  items: ReadonlyArray<{ name?: string; imageUrl?: string | null }>,
  limits?: RoomImageBudgetLimits
): {
  ok: boolean;
  reason?: string;
  inlineCount: number;
  inlineTotalBytes: number;
  inlineEncodedChars: number;
} {
  const maxImages = limits?.maxInlineImages ?? MAX_ROOM_INLINE_IMAGES;
  const maxTotalBytes = limits?.maxInlineTotalBytes ?? MAX_ROOM_INLINE_TOTAL_BYTES;
  const maxEncodedChars = limits?.maxInlineEncodedChars ?? MAX_ROOM_INLINE_ENCODED_CHARS;

  let inlineCount = 0;
  let inlineTotalBytes = 0;
  let inlineEncodedChars = 0;

  for (const item of items) {
    const res = validateItemImageUrl(item.imageUrl);
    if (!res.ok) {
      const label = item.name ? `"${item.name}": ` : '';
      return {
        ok: false,
        reason: `${label}${res.reason}`,
        inlineCount,
        inlineTotalBytes,
        inlineEncodedChars,
      };
    }
    if (res.isInline) {
      inlineCount += 1;
      inlineTotalBytes += res.decodedBytes ?? 0;
      inlineEncodedChars += res.encodedChars ?? 0;
      if (inlineCount > maxImages) {
        return {
          ok: false,
          reason: `Maximum of ${maxImages} uploaded inline images per room exceeded.`,
          inlineCount,
          inlineTotalBytes,
          inlineEncodedChars,
        };
      }
      if (inlineTotalBytes > maxTotalBytes || inlineEncodedChars > maxEncodedChars) {
        return {
          ok: false,
          reason: 'Total uploaded image budget per room exceeded.',
          inlineCount,
          inlineTotalBytes,
          inlineEncodedChars,
        };
      }
    }
  }

  return { ok: true, inlineCount, inlineTotalBytes, inlineEncodedChars };
}
