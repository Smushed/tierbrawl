import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { LruCache } from './cache.js';
import { renderDefaultOgSvg } from './seo.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Bounded LRU cache for OG PNG buffers (80 entries * ~45 KB ~= 3.6 MB max)
// Blind-phase rooms use a short 15s TTL keyed by room version; revealed rooms use 10m TTL.
const ogPngCache = new LruCache<string, Buffer>(80, 10 * 60 * 1000);

let cachedFontFiles: string[] | null = null;

function resolveBundledFontFiles(): string[] {
  if (cachedFontFiles) return cachedFontFiles;

  const candidates = [
    path.resolve(__dirname, '../assets/fonts'),
    path.resolve(__dirname, '../../assets/fonts'),
    path.resolve(process.cwd(), 'backend/assets/fonts'),
    path.resolve(process.cwd(), 'dist/backend/assets/fonts'),
  ];

  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.ttf') || f.endsWith('.otf'))
      .sort()
      .map((f) => path.join(dir, f));
    if (files.length > 0) {
      cachedFontFiles = files;
      return files;
    }
  }

  cachedFontFiles = [];
  return cachedFontFiles;
}

function rasterizeSvgRaw(svg: string): Buffer {
  const fontFiles = resolveBundledFontFiles();
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: {
      fontFiles,
      loadSystemFonts: fontFiles.length === 0,
      defaultFontFamily: 'Plus Jakarta Sans',
    },
  });
  return Buffer.from(resvg.render().asPng());
}

export function renderOgSvgToPng(
  svg: string,
  cacheKey: string | null,
  ttlMs?: number
): Buffer {
  if (cacheKey) {
    const hit = ogPngCache.get(cacheKey);
    if (hit) return hit;
  }

  try {
    const pngBuffer = rasterizeSvgRaw(svg);
    if (cacheKey) {
      ogPngCache.set(cacheKey, pngBuffer, ttlMs);
    }
    return pngBuffer;
  } catch {
    const defaultHit = ogPngCache.get('og:default');
    if (defaultHit) return defaultHit;
    const fallbackPng = rasterizeSvgRaw(renderDefaultOgSvg());
    ogPngCache.set('og:default', fallbackPng);
    return fallbackPng;
  }
}
