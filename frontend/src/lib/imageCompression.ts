import {
  MAX_INLINE_IMAGE_BYTES,
  MAX_ROOM_INLINE_TOTAL_BYTES,
} from '../../../shared/imageUrl';
import type { ImageFitMode } from '../../../shared/types';

export interface CompressTileOptions {
  fit?: ImageFitMode;
  zoom?: number;
  focalY?: number; // 0 (top) to 100 (bottom), default 28
  /** Total expected inline photo count in the board for adaptive per-tile budget */
  expectedInlineCount?: number;
  /** Guests have a tighter 135 KB total encoded char cap for up to 10 hosted photos */
  isAuthenticated?: boolean;
}

export interface CompressedTileImage {
  dataUrl: string;
  bytes: number;
  fit: ImageFitMode;
}

const GENERIC_UPLOAD_STEM_RE =
  /^(?:(?:img|image|photo|screenshot|screen[-_ ]?shot|pxl|dsc|dcim|pic|capture|clipboard|pasted|unnamed|download|file|highres)[-_ ]*\d*|\d[\d_-]*|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{12,})$/i;

export function isGenericUploadFilename(filename: string): boolean {
  const stem = filename.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
  if (!stem) return true;
  return GENERIC_UPLOAD_STEM_RE.test(stem);
}

/**
 * Clean up filenames like `zelda_botw_cover-01.png` -> `Zelda Botw Cover`
 * Generic camera/clipboard filenames fall back to `Photo N` (paired with hideLabel: true).
 */
export function smartTitleFromFilename(filename: string, fallbackIndex?: number): string {
  const withoutExt = filename.replace(/\.[a-z0-9]{2,5}$/i, '');
  if (isGenericUploadFilename(filename)) {
    return fallbackIndex && fallbackIndex > 0 ? `Photo ${fallbackIndex}` : 'Photo';
  }
  const cleaned = withoutExt
    .replace(/^(img|image|photo|screenshot|pxl|dsc|pic)[-_ ]*\d*[-_ ]*/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return fallbackIndex && fallbackIndex > 0 ? `Photo ${fallbackIndex}` : 'Photo';
  }
  return cleaned
    .split(' ')
    .map((word) => {
      if (!word) return '';
      if (word.length <= 3 && word === word.toUpperCase()) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ')
    .slice(0, 60);
}

function estimateBase64Bytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return dataUrl.length;
  const b64 = dataUrl.slice(comma + 1);
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

function loadBlobAsImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode image file.'));
    };
    img.src = objectUrl;
  });
}

function drawCroppedToCanvas(
  img: HTMLImageElement,
  size: number,
  fit: ImageFitMode,
  zoom: number,
  focalY: number
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const nw = img.naturalWidth || img.width || 1;
  const nh = img.naturalHeight || img.height || 1;
  const safeZoom = Math.max(1, Math.min(2.5, zoom));
  const focalRatio = Math.max(0, Math.min(1, focalY / 100));

  if (fit === 'contain') {
    // Crisp neutral studio backdrop for transparent logos / product cutouts
    ctx.fillStyle = '#F4F5F7';
    ctx.fillRect(0, 0, size, size);
    const pad = Math.round(size * 0.08);
    const inner = size - pad * 2;
    const scale = Math.min(inner / nw, inner / nh) * safeZoom;
    const dw = nw * scale;
    const dh = nh * scale;
    const dx = (size - dw) / 2;
    const dy = (size - dh) / 2;
    ctx.drawImage(img, dx, dy, dw, dh);
  } else {
    ctx.fillStyle = '#101012';
    ctx.fillRect(0, 0, size, size);
    const baseSide = Math.min(nw, nh);
    const cropSide = baseSide / safeZoom;
    const sx = (nw - cropSide) / 2;
    const maxSy = Math.max(0, nh - cropSide);
    const sy = maxSy * focalRatio;
    ctx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, size, size);
  }

  return canvas;
}

/**
 * Compresses any uploaded PNG, JPEG, WebP, or GIF (first frame) into a crisp
 * 160x160 WebP (or JPEG fallback) data URI guaranteed under the adaptive per-tile budget.
 */
export async function compressTileImageFile(
  file: Blob,
  options: CompressTileOptions = {}
): Promise<CompressedTileImage> {
  if (file.type && !/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
    throw new Error('Unsupported image format. Upload PNG, JPG, WebP, or GIF.');
  }

  const fit: ImageFitMode = options.fit ?? 'cover';
  const zoom = options.zoom ?? 1;
  const focalY = options.focalY ?? 28;
  const expectedCount = Math.max(1, options.expectedInlineCount ?? 12);

  // Adaptive per-tile target keeps 40-photo boards under 360 KB and 10-photo guest rooms under 135 KB encoded
  const roomSafePerTile = Math.floor((MAX_ROOM_INLINE_TOTAL_BYTES - 16 * 1024) / expectedCount);
  const guestSafeCeiling = options.isAuthenticated === false ? 9_600 : 14_500;
  const targetBytes = Math.max(
    6_000,
    Math.min(guestSafeCeiling, MAX_INLINE_IMAGE_BYTES - 512, roomSafePerTile)
  );

  const img = await loadBlobAsImage(file);

  const sizes = [160, 144, 128, 112];
  const qualities = [0.84, 0.74, 0.64, 0.54, 0.44];

  let bestUrl = '';
  let bestBytes = Number.POSITIVE_INFINITY;

  for (const size of sizes) {
    const canvas = drawCroppedToCanvas(img, size, fit, zoom, focalY);
    for (const mime of ['image/webp', 'image/jpeg'] as const) {
      for (const q of qualities) {
        const dataUrl = canvas.toDataURL(mime, q);
        if (!dataUrl.startsWith(`data:${mime};base64,`)) break;
        const bytes = estimateBase64Bytes(dataUrl);
        if (bytes < bestBytes) {
          bestUrl = dataUrl;
          bestBytes = bytes;
        }
        if (bytes <= targetBytes) {
          return { dataUrl, bytes, fit };
        }
      }
    }
  }

  if (!bestUrl || bestBytes > MAX_INLINE_IMAGE_BYTES) {
    throw new Error('Image could not be compressed under 16 KB. Try a simpler crop.');
  }

  return { dataUrl: bestUrl, bytes: bestBytes, fit };
}

export function isSupportedImageFile(file: File): boolean {
  if (file.type && /^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type)) {
    return true;
  }
  return /\.(png|jpe?g|webp|gif)$/i.test(file.name);
}
