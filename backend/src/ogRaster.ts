import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { LruCache } from './cache.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Bounded LRU cache for public/revealed OG PNG buffers (80 entries * ~45 KB ~= 3.6 MB max)
// CRITICAL: Never cache blind-phase rooms — pass cacheKey=null for blind rooms!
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

export function renderOgSvgToPng(svg: string, cacheKey: string | null): Buffer {
  if (cacheKey) {
    const hit = ogPngCache.get(cacheKey);
    if (hit) return hit;
  }

  const fontFiles = resolveBundledFontFiles();
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: {
      fontFiles,
      loadSystemFonts: fontFiles.length === 0,
      defaultFontFamily: 'DM Sans',
    },
  });
  const pngBuffer = Buffer.from(resvg.render().asPng());

  if (cacheKey) {
    ogPngCache.set(cacheKey, pngBuffer);
  }
  return pngBuffer;
}
