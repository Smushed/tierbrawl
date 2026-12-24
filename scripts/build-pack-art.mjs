#!/usr/bin/env node
/**
 * Builds 160x160 first-party WebP artwork for all Starter Pack items into
 * `frontend/public/art/packs/<packId>/<slug>.webp`, writes `ATTRIBUTION.json`,
 * and generates `shared/packArtManifest.ts`.
 *
 * Licensing policy:
 *  - Only downloads Wikimedia Commons images whose `LicenseShortName` is
 *    explicitly free (Public Domain, CC0, CC BY, CC BY-SA, PD-*, MIT, BSD, GPL, GFDL).
 *  - Never scrapes fair-use / non-free copyrighted posters or box art, and never uses
 *    AI-generated art.
 *  - For copyrighted-entertainment packs (`pack.artStyle === 'editorial'`), renders a
 *    uniform, high-craft zero-AI Swiss editorial poster card using `@resvg/resvg-js` +
 *    bundled SIL OFL fonts.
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

const USER_AGENT = 'TierBrawl/1.0 (https://tierbrawl.com; privacy@tierbrawl.com)';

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
  'fast-food-chains-culver-s-3': "File:Culver's ButterBurger Deluxe with Cheese Sauce.jpg",
  'fast-food-chains-taco-bell-7': 'File:A modern Taco Bell restaurant in Hiawassee, Georgia.jpg',
  'fast-food-chains-domino-s-18': "File:Domino's pizza logo.svg",
  'fast-food-chains-little-caesars-25': 'File:Little Caesars Pizza Edmonton Callingwood July 2023.jpg',
  'fast-food-chains-panda-express-16':
    'File:Exterior of a modern Panda Express fast-food restaurant in Capitol Heights, Maryland 06.jpg',
  'pizza-toppings-garlic-7': 'File:Garlic bulbs and cloves.jpg',
  'everyday-luxuries-automatic-soap-dispenser-25': 'File:Automatic Soap Dispenser.JPG',
  'product-roadmap-triage-soc-2-audit-readiness-8':
    'File:Internet Security Padlock for VPN & Online Privacy.jpg',
  'product-roadmap-triage-ai-copilot-quick-actions-16': 'File:EPROM Microchip SuperMacro.jpg',
  'excuses-for-being-late-dog-threw-up-right-at-the-door-5': 'File:At Sticker Lumis Golden.JPG',
  'excuses-for-being-late-i-m-5-mins-away-still-in-shower-16': 'File:Showerhead.JPG',
  'worst-inconveniences-bit-the-inside-of-your-cheek-twice-2': 'File:Whole apple and bitten apple.jpg',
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
  'mlb-ballparks-coors-field-9': 'File:Coors Field July 2015.jpg',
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

function tokenizeEditorialWords(text) {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w) => {
      // Allow long hyphenated tokens (e.g. COUNTER-STRIKE, SPIDER-VERSE) to wrap cleanly after '-'
      if (w.length > 10 && w.includes('-')) {
        return w.split(/(?<=-)/).filter(Boolean);
      }
      return [w];
    });
}

function wrapLines(text, maxCharsPerLine, maxLines) {
  const words = tokenizeEditorialWords(text);
  if (words.length === 0) return [];
  const lines = [];
  let current = '';

  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const joiner = current && !current.endsWith('-') ? ' ' : '';
    const candidate = current ? `${current}${joiner}${w}` : w;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
      continue;
    }

    if (lines.length < maxLines - 1) {
      if (current) {
        lines.push(current);
        current = w.length > maxCharsPerLine ? `${w.slice(0, maxCharsPerLine - 1)}…` : w;
      } else {
        lines.push(`${w.slice(0, maxCharsPerLine - 1)}…`);
        current = '';
      }
    } else {
      // Final line: append what fits and truncate cleanly with ellipsis if words remain
      const base = current || w;
      const clipped =
        base.length > maxCharsPerLine - 1 ? `${base.slice(0, maxCharsPerLine - 1).trimEnd()}…` : `${base.trimEnd()}…`;
      lines.push(clipped);
      return lines;
    }
  }

  if (current) lines.push(current);
  return lines.slice(0, maxLines);
}

const FONT_FILES = fs
  .readdirSync(FONT_DIR)
  .filter((f) => f.endsWith('.ttf'))
  .map((f) => path.join(FONT_DIR, f));

const EDITORIAL_PALETTES = [
  { bg1: '#231316', bg2: '#100A0C', accent: '#EE342C', ink: '#F5F5F0' },
  { bg1: '#231B0E', bg2: '#110D08', accent: '#FFB800', ink: '#F5F5F0' },
  { bg1: '#111D2D', bg2: '#090F18', accent: '#2D88FF', ink: '#F5F5F0' },
  { bg1: '#10231B', bg2: '#08120E', accent: '#29C766', ink: '#F5F5F0' },
  { bg1: '#241810', bg2: '#120C08', accent: '#FF7A1A', ink: '#F5F5F0' },
  { bg1: '#1E1428', bg2: '#0F0A14', accent: '#A855F7', ink: '#F5F5F0' },
  { bg1: '#102226', bg2: '#081114', accent: '#06B6D4', ink: '#F5F5F0' },
  { bg1: '#261420', bg2: '#130910', accent: '#EC4899', ink: '#F5F5F0' },
];

function pickEditorialPalette(item, pack) {
  return EDITORIAL_PALETTES[hashStr(`${pack.id}:${item.name}`) % EDITORIAL_PALETTES.length];
}

function estimateEditorialLineWidth(line, size) {
  let units = 0;
  for (const ch of line) {
    if (ch === ' ') units += 0.25;
    else if ("IL1!|.,':;".includes(ch)) units += 0.28;
    else if ('MW@%&#'.includes(ch)) units += 0.62;
    else if ('GOQDCUVKNHBRPAX'.includes(ch)) units += 0.49;
    else units += 0.44;
  }
  return units * size + Math.max(0, line.length - 1) * 0.4;
}

function renderBespokePng(item, pack) {
  const h = hashStr(`${pack.id}:${item.name}`);
  const palette = pickEditorialPalette(item, pack);
  const rawName = item.name.trim();
  const cleanName =
    rawName.startsWith('"') && rawName.endsWith('"') ? rawName.slice(1, -1).trim() : rawName;
  const displayName = cleanName.toUpperCase();
  const tokens = tokenizeEditorialWords(displayName);
  const longestWord = Math.max(...tokens.map((w) => w.length), 1);

  // Barlow Condensed is taller and narrower than geometric sans, so it fits bold collectible titles crisply
  let fontSize = 28;
  let maxChars = 10;
  let maxLines = 3;
  if (displayName.length <= 8 && longestWord <= 8) {
    fontSize = 35;
    maxChars = 8;
    maxLines = 2;
  } else if (displayName.length <= 18 && longestWord <= 11) {
    fontSize = 28;
    maxChars = Math.max(10, longestWord);
    maxLines = 3;
  } else if (displayName.length <= 28 && longestWord <= 14) {
    fontSize = 23;
    maxChars = Math.max(13, longestWord);
    maxLines = 3;
  } else {
    fontSize = 19;
    maxChars = Math.max(16, Math.min(20, longestWord));
    maxLines = 4;
  }

  // Guarantee complete words with zero mid-word ellipsis truncation; width-aware scaler fits lines cleanly
  maxChars = Math.max(maxChars, Math.min(20, longestWord));
  let lines = wrapLines(displayName, maxChars, maxLines);
  while (lines.some((line) => line.includes('…')) && (maxLines < 5 || maxChars < 24)) {
    if (maxLines < 5) maxLines += 1;
    else maxChars += 2;
    lines = wrapLines(displayName, maxChars, maxLines);
  }
  const maxLinePx = Math.max(...lines.map((line) => estimateEditorialLineWidth(line, fontSize)), 1);
  if (maxLinePx > 130) {
    fontSize = Math.max(13, Math.floor(fontSize * (130 / maxLinePx)));
  }
  if (lines.length >= 4 && fontSize > 21) {
    fontSize = 21;
  }
  const lineHeight = Math.round(fontSize * 1.04);
  const totalTextH = lines.length * lineHeight;
  const subtitle = (item.subtitle || pack.shortTitle || '').trim().toUpperCase().slice(0, 22);
  const startY = Math.round(74 - totalTextH / 2 + fontSize * 0.8);

  // Subtle arcade diagonal speed-lines & top accent bar (zero broken-looking hollow rectangles)
  const stripeOffset = (h % 3) * 10;
  const geoMarkup = `
  <polygon points="${114 + stripeOffset},160 160,${114 + stripeOffset} 160,${124 + stripeOffset} ${124 + stripeOffset},160" fill="${palette.accent}" fill-opacity="0.18" />
  <polygon points="${132 + stripeOffset},160 160,${132 + stripeOffset} 160,${140 + stripeOffset} ${140 + stripeOffset},160" fill="${palette.accent}" fill-opacity="0.12" />`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${palette.bg1}" />
      <stop offset="100%" stop-color="${palette.bg2}" />
    </linearGradient>
    <radialGradient id="glow" cx="10%" cy="14%" r="78%">
      <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.24" />
      <stop offset="100%" stop-color="${palette.accent}" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="160" height="160" fill="url(#bg)" />
  <rect width="160" height="160" fill="url(#glow)" />
  ${geoMarkup}
  <rect x="0" y="0" width="160" height="4" fill="${palette.accent}" />
  <rect x="0" y="4" width="4" height="156" fill="${palette.accent}" fill-opacity="0.85" />
  ${lines
    .map(
      (line, idx) =>
        `<text x="14" y="${startY + idx * lineHeight}" text-anchor="start" fill="${palette.ink}" font-family="Barlow Condensed" font-size="${fontSize}" font-weight="800" letter-spacing="0.4">${escapeXml(line)}</text>`
    )
    .join('\n  ')}
  ${
    subtitle
      ? `<text x="14" y="146" text-anchor="start" fill="${palette.accent}" font-family="Plus Jakarta Sans" font-size="9.5" font-weight="700" letter-spacing="0.6">${escapeXml(subtitle)}</text>`
      : ''
  }
</svg>`;

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 160 },
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: 'Barlow Condensed',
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

      // Only classify SVGs or explicit logo/emblem filenames as contain-fit logos
      // (avoid wrapping real .png photographs like portraits/food in white padding bars)
      const isLogoLike =
        /logo|wordmark|emblem|icon|symbol|seal|mascot|duke/i.test(page.title) ||
        info.mime === 'image/svg+xml';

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
    # Soft warm stone backing harmonizes with the dark arcade board while preserving logo legibility
    bg = Image.new('RGBA', (size, size), (232, 232, 228, 255))
    inner = size - 22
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
  const forceAll = process.argv.includes('--force');
  const editorialOnly = process.argv.includes('--editorial-only');
  const refreshItemsArg = process.argv.find((a) => a.startsWith('--refresh-items='));
  const refreshItemIds = new Set(
    refreshItemsArg
      ? refreshItemsArg
          .slice('--refresh-items='.length)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : []
  );

  // Preserve already-generated assets unless force-refreshed
  const onlyPackArg = process.argv.find((a) => a.startsWith('--only-pack='));
  const onlyPackId = onlyPackArg ? onlyPackArg.slice('--only-pack='.length) : null;
  const existingEntriesByItemId = new Map();
  if (!forceAll && fs.existsSync(ATTRIBUTION_PATH)) {
    try {
      const prev = JSON.parse(fs.readFileSync(ATTRIBUTION_PATH, 'utf8'));
      for (const entry of prev.items || []) {
        if (refreshItemIds.has(entry.itemId)) continue;
        // Also refresh any entry whose COMMONS_FILE_OVERRIDES target changed
        const overrideTarget = COMMONS_FILE_OVERRIDES[entry.itemId];
        if (overrideTarget && entry.file !== overrideTarget) continue;
        const shouldPreserve =
          (onlyPackId && entry.packId !== onlyPackId) ||
          entry.source === 'Wikimedia Commons' ||
          (refreshItemIds.size > 0 &&
            !editorialOnly &&
            entry.source === 'Tier Brawl Editorial Studio');
        if (shouldPreserve && entry.asset) {
          const absPath = path.join(ROOT, 'frontend/public', entry.asset);
          if (fs.existsSync(absPath)) {
            existingEntriesByItemId.set(entry.itemId, entry);
          }
        }
      }
    } catch {
      // Ignore malformed previous attribution file
    }
  }

  // Read existing fit modes from manifest so preserved files retain their exact fit
  const existingFitByItemId = new Map();
  if (fs.existsSync(MANIFEST_PATH)) {
    const manifestSrc = fs.readFileSync(MANIFEST_PATH, 'utf8');
    const re = /"([^"]+)":\s*\{\s*url:\s*"([^"]+)",\s*fit:\s*"(cover|contain)"\s*\}/g;
    let m;
    while ((m = re.exec(manifestSrc)) !== null) {
      existingFitByItemId.set(m[1], m[3]);
    }
  }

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

  const itemsNeedingWikiLookup = editorialOnly
    ? []
    : allItems.filter(
        ({ pack, item }) => pack.artStyle !== 'editorial' && !existingEntriesByItemId.has(item.id)
      );

  console.log(
    `Checking Wikimedia Commons free licenses for ${itemsNeedingWikiLookup.length} pack items (${existingEntriesByItemId.size} verified tiles preserved)…`
  );
  const verifiedMap =
    itemsNeedingWikiLookup.length > 0
      ? await fetchFreeWikimediaCandidateBatch(itemsNeedingWikiLookup)
      : new Map();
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
    // Reuse preserved tile if not regenerating this pack
    const preserved =
      (onlyPackId && pack.id !== onlyPackId) ||
      pack.artStyle !== 'editorial' ||
      (refreshItemIds.size > 0 && !editorialOnly)
        ? existingEntriesByItemId.get(item.id)
        : null;
    if (preserved) {
      const preservedFit = existingFitByItemId.get(item.id) || 'cover';
      manifest[item.id] = { url: preserved.asset, fit: preservedFit };
      attributions.push(preserved);
      if (preserved.source === 'Wikimedia Commons') downloadedCount += 1;
      else if (preserved.source === 'Tier Brawl Original Illustration') originalArtCount += 1;
      else bespokeCount += 1;
      return;
    }

    const candidate = pack.artStyle === 'editorial' ? null : verifiedMap.get(item.id);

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
        } else {
          console.warn(`Commons download HTTP ${res.status} for ${item.id}: ${candidate.url}`);
        }
      } catch (err) {
        console.warn(`Commons download error for ${item.id}:`, err instanceof Error ? err.message : err);
        // Fall through to first-party illustration or bespoke editorial card
      }
    }

    if (!usedCommons) {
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
