#!/usr/bin/env node
/**
 * Builds 160x160 first-party WebP artwork for all Starter Pack items into
 * `frontend/public/art/packs/<packId>/<slug>.webp`, writes `ATTRIBUTION.json`,
 * and generates `shared/packArtManifest.ts`.
 *
 * Licensing policy:
 *  - Only downloads Wikimedia Commons images whose `LicenseShortName` is
 *    explicitly free (Public Domain, CC0, CC BY, CC BY-SA, PD-*, MIT, BSD, GPL, GFDL).
 *  - Never scrapes fair-use / non-free copyrighted posters or box art.
 *  - For non-free or abstract items, uses first-party original artwork when provided
 *    (`--custom-art-dir=<dir>`) or preserves existing `'Tier Brawl Original Illustration'`
 *    tiles, falling back to a bespoke dark-arena editorial card rendered with
 *    `@resvg/resvg-js` + bundled SIL OFL fonts.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { STARTER_PACKS } from '../shared/packs.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'frontend/public/art/packs');
const FONT_DIR = path.join(ROOT, 'backend/assets/fonts');
const MANIFEST_PATH = path.join(ROOT, 'shared/packArtManifest.ts');
const ATTRIBUTION_PATH = path.join(OUT_DIR, 'ATTRIBUTION.json');

const USER_AGENT = 'TierBrawlPackArtBuilder/1.0 (https://tierbrawl.com)';

const FREE_LICENSE_RE =
  /^(?:public domain|cc0|cc[- ]?by(?:[- ]?sa)?|pd[- ]|gfdl|mit|bsd|apache|gpl|lgpl|free art|fal|attribution|copyrighted free use)/i;
const BLOCKED_LICENSE_RE = /non-free|fair use|all rights reserved|unknown|restricted/i;
const BAD_FILE_RE =
  /flag_of_|commons-logo|wiki|ambox|edit-clear|question_book|disambig|stub|nuvola|crystal_clear|padlock|map_of|location_map|locator_map|blank_map/i;

/**
 * Curated free-licensed Wikimedia Commons files for non-media items where Wikipedia's
 * default `prop=pageimages` missed an existing free Commons photo or logo.
 * Every override still passes through the strict Commons license verifier below.
 */
const COMMONS_FILE_OVERRIDES = {
  'programming-languages-dart-19': 'File:Dart programming language logo.svg',
  'programming-languages-haskell-20': 'File:Haskell-Logo.svg',
  'programming-languages-java-17': 'File:Duke (Java mascot) waving.svg',
  'programming-languages-kotlin-7': 'File:Kotlin icon (2021-present).svg',
  'programming-languages-sql-5': 'File:Sql data base with logo.svg',
  'programming-languages-swift-8': 'File:Swift logo.svg',
  'elite-snacks-kettle-jalape-o-chips-14': 'File:Potato-Chips.jpg',
  'elite-snacks-pretzel-crisps-26': 'File:Pretzels.jpg',
  'elite-snacks-pringles-sour-cream-onion-12': 'File:Pringles chips.JPG',
  'elite-snacks-ruffles-cheddar-sour-cream-8': 'File:Original Ruffles Chips.jpg',
  'elite-snacks-takis-fuego-11': 'File:Takis.jpg',
  'everyday-luxuries-towel-warmer-24': 'File:Heated Towel Rail.jpg',
  'music-icons-2000s-2020s-gorillaz-14': 'File:Damon Albarn - Gorillaz - Roskilde Festival 2010.jpg',
  'sodas-and-drinks-lacroix-25': 'File:Key Lime La Croix.jpg',
};

function slugifyFile(text) {
  return (
    text
      .toLowerCase()
      .replaceAll('#', '-sharp')
      .replaceAll('+', '-plus')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'item'
  );
}

function escapeXml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function stripHtml(str) {
  return String(str || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function wrapLines(text, maxCharsPerLine, maxLines) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';
  for (const w of words) {
    const candidate = current ? `${current} ${w}` : w;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = w.length > maxCharsPerLine ? `${w.slice(0, maxCharsPerLine - 1)}…` : w;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines.slice(0, maxLines);
}

const FONT_FILES = fs
  .readdirSync(FONT_DIR)
  .filter((f) => f.endsWith('.ttf'))
  .map((f) => path.join(FONT_DIR, f));

const CARD_THEMES = [
  { bg1: '#1B1E2E', bg2: '#11131D' },
  { bg1: '#231928', bg2: '#13101B' },
  { bg1: '#152230', bg2: '#0E1520' },
  { bg1: '#162620', bg2: '#0E1815' },
  { bg1: '#262016', bg2: '#16130E' },
  { bg1: '#26181B', bg2: '#150F12' },
];

function renderBespokePng(item, pack) {
  const h = hashStr(`${pack.id}:${item.name}`);
  const palette = CARD_THEMES[h % CARD_THEMES.length];
  const accent = pack.accentColor;
  const name = item.name;
  const sub = (item.subtitle || pack.shortTitle).toUpperCase().slice(0, 22);

  const fontSize = name.length <= 10 ? 22 : name.length <= 18 ? 19 : name.length <= 26 ? 16 : 14;
  const maxChars = name.length <= 10 ? 11 : name.length <= 18 ? 13 : 15;
  const lines = wrapLines(name, maxChars, 3);
  const lineHeight = Math.round(fontSize * 1.18);
  const totalTextH = lines.length * lineHeight;
  const startY = Math.round(82 - totalTextH / 2 + fontSize * 0.78);

  const cx = 132 - (h % 28);
  const cy = 28 + (h % 24);
  const r = 46 + (h % 18);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${palette.bg1}" />
      <stop offset="100%" stop-color="${palette.bg2}" />
    </linearGradient>
    <radialGradient id="glow" cx="80%" cy="18%" r="65%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.28" />
      <stop offset="100%" stop-color="${accent}" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="160" height="160" fill="url(#bg)" />
  <rect width="160" height="160" fill="url(#glow)" />
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${accent}" stroke-opacity="0.18" stroke-width="2" />
  <rect x="0" y="0" width="160" height="5" fill="${accent}" />
  <rect x="12" y="15" width="26" height="3" rx="1.5" fill="${accent}" fill-opacity="0.85" />
  ${lines
    .map(
      (line, idx) =>
        `<text x="80" y="${startY + idx * lineHeight}" text-anchor="middle" fill="#F5F7FB" font-family="Bricolage Grotesque" font-size="${fontSize}" font-weight="800">${escapeXml(line)}</text>`
    )
    .join('\n  ')}
  <rect x="12" y="130" width="136" height="18" rx="4" fill="#0B0D12" fill-opacity="0.62" />
  <text x="80" y="142" text-anchor="middle" fill="${accent}" font-family="IBM Plex Mono" font-size="8.5" font-weight="700">${escapeXml(sub)}</text>
</svg>`;

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 160 },
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: 'Bricolage Grotesque',
    },
  });
  return resvg.render().asPng();
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFreeWikimediaCandidateBatch(items) {
  // Step 1: Query pageimages (with original filename) from en.wikipedia.org
  const uniqueTitles = Array.from(
    new Set(
      items
        .filter(({ item }) => !COMMONS_FILE_OVERRIDES[item.id])
        .map(({ item }) => item.wikiTitle || item.name)
        .filter(Boolean)
    )
  );
  const titleToFile = new Map();

  for (let i = 0; i < uniqueTitles.length; i += 25) {
    const chunk = uniqueTitles.slice(i, i + 25);
    const params = new URLSearchParams({
      action: 'query',
      titles: chunk.join('|'),
      prop: 'pageimages',
      piprop: 'name|thumbnail',
      pithumbsize: '320',
      redirects: '1',
      format: 'json',
    });
    const data = await fetchJson(`https://en.wikipedia.org/w/api.php?${params.toString()}`);
    if (!data?.query?.pages) continue;

    const normMap = new Map();
    for (const n of data.query.normalized || []) normMap.set(n.from, n.to);
    const redirMap = new Map();
    for (const r of data.query.redirects || []) redirMap.set(r.from, r.to);

    const pagesByTitle = new Map();
    for (const page of Object.values(data.query.pages)) {
      if (page?.title && page.pageimage && !BAD_FILE_RE.test(page.pageimage)) {
        pagesByTitle.set(page.title, {
          file: `File:${page.pageimage}`,
          thumbUrl: page.thumbnail?.source || null,
        });
      }
    }

    for (const orig of chunk) {
      let cur = normMap.get(orig) ?? orig;
      cur = redirMap.get(cur) ?? cur;
      const hit = pagesByTitle.get(cur);
      if (hit) titleToFile.set(orig, hit);
    }
  }

  // Step 2: Check exact license metadata on Wikimedia Commons (strictly free licenses only!)
  const files = Array.from(
    new Set([
      ...Array.from(titleToFile.values()).map((v) => v.file),
      ...Object.values(COMMONS_FILE_OVERRIDES),
    ])
  );
  const fileLicenseInfo = new Map();

  for (let i = 0; i < files.length; i += 25) {
    const chunk = files.slice(i, i + 25);
    const params = new URLSearchParams({
      action: 'query',
      titles: chunk.join('|'),
      prop: 'imageinfo',
      iiprop: 'url|extmetadata|mime',
      iiurlwidth: '320',
      format: 'json',
    });
    const data = await fetchJson(`https://commons.wikimedia.org/w/api.php?${params.toString()}`);
    if (!data?.query?.pages) continue;

    for (const page of Object.values(data.query.pages)) {
      if (!page?.title || page.missing !== undefined) continue;
      const info = page.imageinfo?.[0];
      if (!info) continue;
      const meta = info.extmetadata || {};
      const licenseShort = stripHtml(meta.LicenseShortName?.value || '');
      const usageTerms = stripHtml(meta.UsageTerms?.value || '');
      const nonFree = String(meta.NonFree?.value || '').toLowerCase() === 'true';
      const author = stripHtml(meta.Artist?.value || meta.Credit?.value || 'Wikimedia Commons').slice(0, 120);

      if (nonFree || BLOCKED_LICENSE_RE.test(licenseShort) || BLOCKED_LICENSE_RE.test(usageTerms)) {
        continue;
      }
      if (!FREE_LICENSE_RE.test(licenseShort)) {
        continue;
      }

      const thumbUrl = info.thumburl || info.url;
      if (!thumbUrl || /\.(svg|svgz|tif|tiff|pdf|ogv|webm)(\?|$)/i.test(thumbUrl)) {
        // Note: Wikimedia thumburl for SVG ends in .svg.png which IS allowed!
        if (!/\.png(\?|$)/i.test(thumbUrl || '')) continue;
      }

      const isLogoLike =
        /logo|wordmark|emblem|icon|symbol|seal|mascot|duke/i.test(page.title) ||
        info.mime === 'image/svg+xml' ||
        info.mime === 'image/png';

      fileLicenseInfo.set(page.title.replace(/ /g, '_'), {
        file: page.title,
        url: thumbUrl,
        descriptionUrl: info.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title)}`,
        license: licenseShort,
        author,
        fit: isLogoLike ? 'contain' : 'cover',
      });
    }
  }

  const verifiedByItemId = new Map();
  for (const { item } of items) {
    const overrideFile = COMMONS_FILE_OVERRIDES[item.id];
    const targetFile = overrideFile || titleToFile.get(item.wikiTitle || item.name)?.file;
    if (!targetFile) continue;
    const normalizedFile = targetFile.replace(/ /g, '_');
    const info = fileLicenseInfo.get(normalizedFile);
    if (info) {
      verifiedByItemId.set(item.id, info);
    }
  }
  return verifiedByItemId;
}

function convertImageToWebpViaPython(inputBytes, outPath, fitMode) {
  const pyCode = `
import io, sys
from PIL import Image, ImageOps

data = sys.stdin.buffer.read()
out_path = sys.argv[1]
fit = sys.argv[2]

img = Image.open(io.BytesIO(data))
img = ImageOps.exif_transpose(img)
size = 160

if fit == 'contain':
    img = img.convert('RGBA')
    bg = Image.new('RGBA', (size, size), (244, 245, 247, 255))
    inner = size - 16
    img.thumbnail((inner, inner), Image.Resampling.LANCZOS)
    x = (size - img.width) // 2
    y = (size - img.height) // 2
    bg.alpha_composite(img, (x, y))
    final_img = bg.convert('RGB')
else:
    img = img.convert('RGB')
    w, h = img.size
    side = min(w, h)
    left = (w - side) // 2
    # Portrait-friendly vertical crop (top 22% bias)
    top = int((h - side) * 0.22) if h > w else 0
    cropped = img.crop((left, top, left + side, top + side))
    final_img = cropped.resize((size, size), Image.Resampling.LANCZOS)

final_img.save(out_path, 'WEBP', quality=82, method=5)
`;
  execFileSync('python3', ['-c', pyCode, outPath, fitMode], {
    input: inputBytes,
    stdio: ['pipe', 'ignore', 'pipe'],
  });
}

async function runPool(items, concurrency, worker) {
  let idx = 0;
  async function next() {
    while (idx < items.length) {
      const i = idx++;
      await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => next()));
}

function parseCliArgs() {
  const args = process.argv.slice(2);
  let customArtDir = null;
  let overwriteOriginalArt = false;
  for (const arg of args) {
    if (arg.startsWith('--custom-art-dir=')) {
      customArtDir = path.resolve(arg.slice('--custom-art-dir='.length));
    } else if (arg === '--overwrite-original-art') {
      overwriteOriginalArt = true;
    }
  }
  return { customArtDir, overwriteOriginalArt };
}

function findCustomArtFile(customArtDir, packId, fileSlug) {
  if (!customArtDir || !fs.existsSync(customArtDir)) return null;
  const exts = ['.png', '.jpg', '.jpeg', '.webp'];
  for (const ext of exts) {
    const direct = path.join(customArtDir, `${packId}__${fileSlug}${ext}`);
    if (fs.existsSync(direct)) return direct;
    const nested = path.join(customArtDir, packId, `${fileSlug}${ext}`);
    if (fs.existsSync(nested)) return nested;
  }
  // Also match timestamped artifact outputs like `<pack_id>_<slug>_<digits>.jpg`
  const prefix = `${packId.replaceAll('-', '_')}_${fileSlug.replaceAll('-', '_')}_`;
  const entries = fs.readdirSync(customArtDir);
  const match = entries
    .filter((f) => f.startsWith(prefix) && /\.(png|jpe?g|webp)$/i.test(f))
    .sort()
    .at(-1);
  return match ? path.join(customArtDir, match) : null;
}

function loadExistingOriginalArtIds() {
  const set = new Set();
  if (!fs.existsSync(ATTRIBUTION_PATH)) return set;
  try {
    const prev = JSON.parse(fs.readFileSync(ATTRIBUTION_PATH, 'utf8'));
    for (const entry of prev?.items || []) {
      if (entry?.source === 'Tier Brawl Original Illustration' && entry.itemId) {
        set.add(entry.itemId);
      }
    }
  } catch {
    // Ignore unreadable prior manifest
  }
  return set;
}

async function main() {
  const { customArtDir, overwriteOriginalArt } = parseCliArgs();
  const existingOriginalIds = overwriteOriginalArt ? new Set() : loadExistingOriginalArtIds();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const allItems = [];
  const seenTargets = new Map();
  for (const pack of STARTER_PACKS) {
    for (const item of pack.items) {
      const fileSlug = slugifyFile(item.name);
      const targetKey = `${pack.id}/${fileSlug}.webp`;
      if (seenTargets.has(targetKey)) {
        throw new Error(
          `Slug collision for ${targetKey}: "${seenTargets.get(targetKey)}" and "${item.name}"`
        );
      }
      seenTargets.set(targetKey, item.name);
      allItems.push({ pack, item, fileSlug });
    }
  }

  console.log(`Checking Wikimedia Commons free licenses for ${allItems.length} starter pack items…`);
  const verifiedMap = await fetchFreeWikimediaCandidateBatch(allItems);
  console.log(`Verified ${verifiedMap.size} free-licensed Wikimedia Commons assets.`);

  const manifest = {};
  const attributions = [];
  let downloadedCount = 0;
  let originalArtCount = 0;
  let bespokeCount = 0;

  await runPool(allItems, 6, async ({ pack, item, fileSlug }) => {
    const packDir = path.join(OUT_DIR, pack.id);
    fs.mkdirSync(packDir, { recursive: true });
    const outFile = path.join(packDir, `${fileSlug}.webp`);
    const publicUrl = `/art/packs/${pack.id}/${fileSlug}.webp`;
    const candidate = verifiedMap.get(item.id);

    let usedCommons = false;
    if (candidate) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 9000);
        const res = await fetch(candidate.url, {
          headers: { 'User-Agent': USER_AGENT },
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 256) {
            convertImageToWebpViaPython(buf, outFile, candidate.fit);
            manifest[item.id] = { url: publicUrl, fit: candidate.fit };
            attributions.push({
              itemId: item.id,
              packId: pack.id,
              name: item.name,
              asset: publicUrl,
              source: 'Wikimedia Commons',
              file: candidate.file,
              license: candidate.license,
              author: candidate.author,
              sourceUrl: candidate.descriptionUrl,
            });
            downloadedCount += 1;
            usedCommons = true;
          }
        }
      } catch {
        // Fall through to first-party illustration or bespoke editorial card
      }
    }

    if (!usedCommons) {
      const customSrc = findCustomArtFile(customArtDir, pack.id, fileSlug);
      if (customSrc) {
        const rawBuf = fs.readFileSync(customSrc);
        convertImageToWebpViaPython(rawBuf, outFile, 'cover');
        manifest[item.id] = { url: publicUrl, fit: 'cover' };
        attributions.push({
          itemId: item.id,
          packId: pack.id,
          name: item.name,
          asset: publicUrl,
          source: 'Tier Brawl Original Illustration',
          license: 'First-Party Original',
        });
        originalArtCount += 1;
      } else if (existingOriginalIds.has(item.id) && fs.existsSync(outFile)) {
        manifest[item.id] = { url: publicUrl, fit: 'cover' };
        attributions.push({
          itemId: item.id,
          packId: pack.id,
          name: item.name,
          asset: publicUrl,
          source: 'Tier Brawl Original Illustration',
          license: 'First-Party Original',
        });
        originalArtCount += 1;
      } else {
        const pngBuf = renderBespokePng(item, pack);
        convertImageToWebpViaPython(pngBuf, outFile, 'cover');
        manifest[item.id] = { url: publicUrl, fit: 'cover' };
        attributions.push({
          itemId: item.id,
          packId: pack.id,
          name: item.name,
          asset: publicUrl,
          source: 'Tier Brawl Editorial Studio',
          license: 'First-Party Original',
        });
        bespokeCount += 1;
      }
    }
  });

  attributions.sort((a, b) => a.itemId.localeCompare(b.itemId));
  fs.writeFileSync(
    ATTRIBUTION_PATH,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        totalItems: allItems.length,
        wikimediaCommonsFreeCount: downloadedCount,
        originalIllustrationCount: originalArtCount,
        bespokeEditorialCount: bespokeCount,
        items: attributions,
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  const sortedEntries = Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b));
  const manifestLines = [
    '// Auto-generated by scripts/build-pack-art.mjs (do not edit by hand).',
    "import type { ImageFitMode } from './types.js';",
    '',
    'export const PACK_ART_MANIFEST: Record<string, { url: string; fit: ImageFitMode }> = {',
    ...sortedEntries.map(
      ([id, val]) => `  ${JSON.stringify(id)}: { url: ${JSON.stringify(val.url)}, fit: ${JSON.stringify(val.fit)} },`
    ),
    '};',
    '',
  ];
  fs.writeFileSync(MANIFEST_PATH, manifestLines.join('\n'), 'utf8');

  console.log(
    `Built ${allItems.length} WebP tiles (${downloadedCount} Commons free-licensed, ${originalArtCount} original illustrations, ${bespokeCount} bespoke editorial).`
  );
  console.log(`Wrote ${MANIFEST_PATH} and ${ATTRIBUTION_PATH}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
