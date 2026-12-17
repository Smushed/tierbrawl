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

function wrapLines(text, maxCharsPerLine, maxLines) {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines = [];
  let current = '';

  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const candidate = current ? `${current} ${w}` : w;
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

function hexLuminance(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  const chan = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * chan[0] + 0.7152 * chan[1] + 0.0722 * chan[2];
}

function highContrastPillInk(hex) {
  if (hexLuminance(hex) >= 0.28) return hex;
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return '#E2E8F0';
  const n = parseInt(m[1], 16);
  const mix = (c) => Math.round(c + (255 - c) * 0.48);
  const r = mix((n >> 16) & 255);
  const g = mix((n >> 8) & 255);
  const b = mix(n & 255);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

const FONT_FILES = fs
  .readdirSync(FONT_DIR)
  .filter((f) => f.endsWith('.ttf'))
  .map((f) => path.join(FONT_DIR, f));

const EDITORIAL_PALETTES = {
  scifi: { bg1: '#0F1E34', bg2: '#08101E', accent: '#38BDF8', inkSub: '#93C5FD' },
  crime: { bg1: '#2B131B', bg2: '#13090E', accent: '#FF5C72', inkSub: '#FDA4AF' },
  action: { bg1: '#281A10', bg2: '#130C08', accent: '#FF9642', inkSub: '#FDBA74' },
  fantasy: { bg1: '#1C1635', bg2: '#0D0A1B', accent: '#F5C542', inkSub: '#FDE68A' },
  vivid: { bg1: '#0E2622', bg2: '#081412', accent: '#34D399', inkSub: '#6EE7B7' },
  comedy: { bg1: '#11252D', bg2: '#091419', accent: '#2DD4BF', inkSub: '#99F6E4' },
  noir: { bg1: '#23132C', bg2: '#100916', accent: '#C084FC', inkSub: '#D8B4FE' },
  classic: { bg1: '#1A1F30', bg2: '#0C0F19', accent: '#818CF8', inkSub: '#C7D2FE' },
};

const PALETTE_LIST = Object.values(EDITORIAL_PALETTES);

function pickEditorialPalette(item, pack) {
  const sub = (item.subtitle || '').toLowerCase();
  if (/water|ice|ocean|sci-fi|cyber|space|multiverse|quantum/.test(sub)) return EDITORIAL_PALETTES.scifi;
  if (/fire|crime|drama|biography|miniseries|spy|sith|dark|snap/.test(sub)) return EDITORIAL_PALETTES.crime;
  if (/action|thriller|fps|stealth|epic|arcade|racing|football|basketball|skate/.test(sub)) return EDITORIAL_PALETTES.action;
  if (/fantasy|rpg|open world|adventure|mmo|fighting|hero|superhero|dynasty/.test(sub)) return EDITORIAL_PALETTES.fantasy;
  if (/grass|animation|anime|sandbox|sim|platformer|cozy|island|summer/.test(sub)) return EDITORIAL_PALETTES.vivid;
  if (/comedy|sitcom|dramedy|heist/.test(sub)) return EDITORIAL_PALETTES.comedy;
  if (/horror|mystery|roguelike|metroidvania|puzzle|ghost|magic/.test(sub)) return EDITORIAL_PALETTES.noir;
  return PALETTE_LIST[hashStr(`${pack.id}:${item.name}`) % PALETTE_LIST.length];
}

function parseEditorialMeta(item, pack) {
  const raw = (item.subtitle || '').trim();
  const parts = raw
    .split('•')
    .map((s) => s.trim())
    .filter(Boolean);
  let kicker = '';
  let footer = '';
  if (parts.length >= 2) {
    kicker = parts[0].toUpperCase();
    footer = parts.slice(1).join(' · ').toUpperCase();
  } else if (parts.length === 1) {
    kicker = pack.shortTitle.toUpperCase();
    footer = parts[0].toUpperCase();
  } else {
    kicker = pack.shortTitle.toUpperCase();
    footer = pack.category.toUpperCase();
  }
  kicker = kicker.slice(0, 11);
  footer = footer.length > 23 ? `${footer.slice(0, 22).trimEnd()}…` : footer;
  const yearMatch = /\b(19|20)(\d{2})\b/.exec(`${item.name} ${raw}`);
  const watermark = yearMatch ? `'${yearMatch[2]}` : '';
  return { kicker, footer, watermark };
}

function renderBespokePng(item, pack) {
  const h = hashStr(`${pack.id}:${item.name}`);
  const palette = pickEditorialPalette(item, pack);
  const { kicker, footer, watermark } = parseEditorialMeta(item, pack);
  const rawName = item.name.trim();
  const name =
    rawName.startsWith('"') && rawName.endsWith('"') ? rawName.slice(1, -1).trim() : rawName;
  const longestWord = Math.max(...name.split(/\s+/).map((w) => w.length));

  let fontSize = 23;
  let maxChars = 10;
  let maxLines = 3;
  if (name.length <= 9 && longestWord <= 9) {
    fontSize = 26;
    maxChars = 9;
    maxLines = 2;
  } else if (name.length <= 16 && longestWord <= 11) {
    fontSize = 21;
    maxChars = 11;
    maxLines = 3;
  } else if (name.length <= 24 && longestWord <= 12) {
    fontSize = 18;
    maxChars = 13;
    maxLines = 3;
  } else {
    fontSize = 15.5;
    maxChars = 16;
    maxLines = 4;
  }

  const lines = wrapLines(name, maxChars, maxLines);
  const lineHeight = Math.round(fontSize * 1.14);
  const totalTextH = lines.length * lineHeight;
  const startY = Math.round(81 - totalTextH / 2 + fontSize * 0.78);

  // Subtle bottom-right Swiss geometric accent (keeps top-right completely calm for /create icons)
  const geoVariant = h % 3;
  const geoMarkup =
    geoVariant === 0
      ? `<circle cx="146" cy="144" r="36" fill="none" stroke="${palette.accent}" stroke-opacity="0.15" stroke-width="1.5" />
  <circle cx="146" cy="144" r="22" fill="none" stroke="${palette.accent}" stroke-opacity="0.1" stroke-width="1" />`
      : geoVariant === 1
        ? `<line x1="108" y1="160" x2="160" y2="108" stroke="${palette.accent}" stroke-opacity="0.16" stroke-width="1.5" />
  <line x1="124" y1="160" x2="160" y2="124" stroke="${palette.accent}" stroke-opacity="0.12" stroke-width="1.5" />`
        : `<rect x="122" y="114" width="44" height="44" rx="4" fill="none" stroke="${palette.accent}" stroke-opacity="0.14" stroke-width="1.5" />`;

  const watermarkMarkup = watermark
    ? `<text x="151" y="122" text-anchor="end" fill="${palette.accent}" fill-opacity="0.12" font-family="Bricolage Grotesque" font-size="40" font-weight="800">${escapeXml(watermark)}</text>`
    : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${palette.bg1}" />
      <stop offset="100%" stop-color="${palette.bg2}" />
    </linearGradient>
    <radialGradient id="glow" cx="12%" cy="88%" r="72%">
      <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.22" />
      <stop offset="100%" stop-color="${palette.accent}" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="160" height="160" fill="url(#bg)" />
  <rect width="160" height="160" fill="url(#glow)" />
  ${geoMarkup}
  ${watermarkMarkup}
  <rect x="0" y="0" width="5" height="160" fill="${palette.accent}" />
  <text x="15" y="24" text-anchor="start" fill="${palette.accent}" font-family="IBM Plex Mono" font-size="10.5" font-weight="700" letter-spacing="0.6">${escapeXml(kicker)}</text>
  ${lines
    .map(
      (line, idx) =>
        `<text x="15" y="${startY + idx * lineHeight}" text-anchor="start" fill="#F8FAFC" font-family="Bricolage Grotesque" font-size="${fontSize}" font-weight="800">${escapeXml(line)}</text>`
    )
    .join('\n  ')}
  <rect x="15" y="130" width="130" height="1" fill="#F8FAFC" fill-opacity="0.15" />
  <text x="15" y="146" text-anchor="start" fill="${palette.inkSub}" font-family="IBM Plex Mono" font-size="8.6" font-weight="700" letter-spacing="0.3">${escapeXml(footer)}</text>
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
  const forceAll = process.argv.includes('--force');

  // Preserve already-generated assets when running with --only-pack=<id>
  const onlyPackArg = process.argv.find((a) => a.startsWith('--only-pack='));
  const onlyPackId = onlyPackArg ? onlyPackArg.slice('--only-pack='.length) : null;
  const existingEntriesByItemId = new Map();
  if (!forceAll && fs.existsSync(ATTRIBUTION_PATH)) {
    try {
      const prev = JSON.parse(fs.readFileSync(ATTRIBUTION_PATH, 'utf8'));
      for (const entry of prev.items || []) {
        const shouldPreserve =
          (onlyPackId && entry.packId !== onlyPackId) ||
          entry.source === 'Wikimedia Commons';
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

  const itemsNeedingWikiLookup = allItems.filter(
    ({ pack, item }) => pack.artStyle !== 'editorial' && !existingEntriesByItemId.has(item.id)
  );

  console.log(
    `Checking Wikimedia Commons free licenses for ${itemsNeedingWikiLookup.length} pack items (${existingEntriesByItemId.size} verified tiles preserved)…`
  );
  const verifiedMap = await fetchFreeWikimediaCandidateBatch(itemsNeedingWikiLookup);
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
      (onlyPackId && pack.id !== onlyPackId) || pack.artStyle !== 'editorial'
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
        }
      } catch {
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
