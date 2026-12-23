import { validateItemImageUrl } from '../../shared/imageUrl.js';
import { STARTER_PACKS } from '../../shared/packs.js';
import type {
  CatalogSuggestion,
  ImageFitMode,
  ImageSearchKind,
  ImageSearchResponse,
  ImageSearchResult,
  ResolveImageMeta,
  ResolveImagesResponse,
} from '../../shared/types.js';
import { LruCache } from './cache.js';

const WIKI_USER_AGENT = 'TierBrawl/1.0 (https://tierbrawl.com; privacy@tierbrawl.com)';
const FREE_COMMONS_LICENSE_RE =
  /^(?:public domain|cc0|cc[- ]?by(?:[- ]?sa)?|pd[- ]|gfdl|mit|bsd|apache|gpl|lgpl|free art|fal|attribution|copyrighted free use)/i;
const BLOCKED_COMMONS_LICENSE_RE = /non-free|fair use|all rights reserved|unknown|restricted/i;
const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/svg+xml',
]);
const SEARCH_STOPWORDS = new Set([
  'the',
  'of',
  'and',
  'for',
  'with',
  'from',
  'in',
  'on',
  'at',
  'to',
  'by',
  'an',
  'as',
  'is',
  'it',
  'or',
  'a',
]);

const IMAGE_SEARCH_PAGE_SIZE = 16;
const IMAGE_SEARCH_MAX_POOL = 64;

function stripHtmlTags(raw: unknown): string {
  return String(raw ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isFreeCommonsMetadata(extmetadata?: Record<string, { value?: string }>): boolean {
  if (!extmetadata) return false;
  const licenseShort = stripHtmlTags(extmetadata.LicenseShortName?.value);
  const usageTerms = stripHtmlTags(extmetadata.UsageTerms?.value);
  const nonFree = String(extmetadata.NonFree?.value ?? '').toLowerCase() === 'true';
  if (
    nonFree ||
    BLOCKED_COMMONS_LICENSE_RE.test(licenseShort) ||
    BLOCKED_COMMONS_LICENSE_RE.test(usageTerms)
  ) {
    return false;
  }
  return FREE_COMMONS_LICENSE_RE.test(licenseShort);
}

interface LocalIndexEntry {
  name: string;
  lower: string;
  subtitle: string;
  wikiTitle: string;
  wikiLower: string;
  staticImageUrl?: string;
  imageFit?: ImageFitMode;
  isEditorial: boolean;
}

const LOCAL_INDEX: LocalIndexEntry[] = [];
const seenLocal = new Set<string>();

for (const pack of STARTER_PACKS) {
  const isEditorial = pack.artStyle === 'editorial';
  for (const item of pack.items) {
    const key = item.name.toLowerCase();
    if (seenLocal.has(key)) continue;
    seenLocal.add(key);
    const wikiTitle = item.wikiTitle ?? item.name;
    LOCAL_INDEX.push({
      name: item.name,
      lower: key,
      subtitle: pack.shortTitle,
      wikiTitle,
      wikiLower: wikiTitle.toLowerCase(),
      staticImageUrl: item.imageUrl,
      imageFit: item.imageFit,
      isEditorial,
    });
  }
}

const imageCache = new LruCache<string, string | null>(800, 12 * 60 * 60 * 1000);
const suggestCache = new LruCache<string, CatalogSuggestion[]>(500, 30 * 60 * 1000);
const imageSearchPoolCache = new LruCache<string, ImageSearchResult[]>(800, 6 * 60 * 60 * 1000);
const openverseQueryCache = new LruCache<string, RawImageCandidate[]>(800, 12 * 60 * 60 * 1000);
const inflightImages = new Map<string, Promise<string | null>>();
const inflightSuggest = new Map<string, Promise<CatalogSuggestion[]>>();
const inflightImageSearch = new Map<string, Promise<ImageSearchResult[]>>();
const inflightOpenverseSearch = new Map<string, Promise<RawImageCandidate[]>>();

export class SlidingWindowRateBudget {
  private readonly maxPerMinute: number;
  private readonly maxPerDay: number;
  private minuteTimestamps: number[] = [];
  private dayKey = '';
  private dayCount = 0;
  private backoffUntil = 0;

  constructor(maxPerMinute: number, maxPerDay: number) {
    this.maxPerMinute = maxPerMinute;
    this.maxPerDay = maxPerDay;
  }

  private syncWindow(now: number): void {
    const cutoff = now - 60_000;
    if (this.minuteTimestamps.length > 0 && this.minuteTimestamps[0]! <= cutoff) {
      this.minuteTimestamps = this.minuteTimestamps.filter((ts) => ts > cutoff);
    }
    const today = new Date(now).toISOString().slice(0, 10);
    if (this.dayKey !== today) {
      this.dayKey = today;
      this.dayCount = 0;
    }
  }

  canSpend(now = Date.now()): boolean {
    this.syncWindow(now);
    if (now < this.backoffUntil) return false;
    return this.minuteTimestamps.length < this.maxPerMinute && this.dayCount < this.maxPerDay;
  }

  tryConsume(now = Date.now()): boolean {
    if (!this.canSpend(now)) return false;
    this.minuteTimestamps.push(now);
    this.dayCount += 1;
    return true;
  }

  backoff(durationMs: number, now = Date.now()): void {
    const bounded = Math.max(1_000, Math.min(24 * 60 * 60 * 1000, durationMs));
    this.backoffUntil = Math.max(this.backoffUntil, now + bounded);
  }

  getState(now = Date.now()): {
    minuteUsed: number;
    dayUsed: number;
    backedOff: boolean;
    backoffRemainingMs: number;
  } {
    this.syncWindow(now);
    return {
      minuteUsed: this.minuteTimestamps.length,
      dayUsed: this.dayCount,
      backedOff: now < this.backoffUntil,
      backoffRemainingMs: Math.max(0, this.backoffUntil - now),
    };
  }
}

// Per Cloud Run instance caps (max-instances=3 => fleet stays <= 90/min & <= 9,000/day,
// safely below Openverse's verified 100/min & 10,000/day limits)
const openverseBudget = new SlidingWindowRateBudget(30, 3_000);
let openverseTokenCache: { token: string; expiresAt: number } | null = null;
let inflightOpenverseToken: Promise<string | null> | null = null;
let openverseAuthBackoffUntil = 0;

function normalizeLookupKey(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeImageSearchQuery(raw: string): string {
  const cleaned = raw
    .trim()
    .slice(0, 80)
    // Remove MediaWiki / CirrusSearch operator punctuation that triggers errors or boolean leaks
    .replace(/["|()[\]{}*~\\:]+/g, ' ')
    // Strip leading negation/required prefixes like " -man" while preserving intra-word hyphens like "Spider-Man"
    .replace(/(?:^|\s)[-+!]+(?=\S)/g, ' ')
    // Lowercase ALL-CAPS boolean keywords so CirrusSearch matches them literally instead of as operators
    .replace(/\b(AND|OR|NOT)\b/g, (m) => m.toLowerCase())
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned;
}

export function extractSearchTokens(text: string): string[] {
  const norm = normalizeForMatch(text);
  const rawTokens = norm.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (rawTokens.length === 0) return [];
  const filtered = rawTokens.filter((t) => t.length >= 2 && !SEARCH_STOPWORDS.has(t));
  if (filtered.length > 0) return Array.from(new Set(filtered));
  const nonStop = rawTokens.filter((t) => !SEARCH_STOPWORDS.has(t));
  return Array.from(new Set(nonStop.length > 0 ? nonStop : rawTokens));
}

function cleanRemoteImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('/')) return null;
  const check = validateItemImageUrl(trimmed);
  return check.ok && !check.isInline ? trimmed : null;
}

function cleanCandidateImageUrl(raw: unknown, allowFirstParty: boolean): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') && !allowFirstParty) return null;
  const check = validateItemImageUrl(trimmed);
  return check.ok && !check.isInline ? trimmed : null;
}

export function extractCanonicalMediaKey(urlOrFilename: string): string {
  const raw = urlOrFilename.trim();
  if (!raw) return '';
  if (!/^https?:\/\//i.test(raw) && !raw.startsWith('/')) {
    return raw.replace(/^File:/i, '').replace(/ /g, '_').toLowerCase();
  }
  try {
    const u = new URL(raw, 'https://tierbrawl.com');
    const host = u.hostname.toLowerCase();
    const pathname = decodeURIComponent(u.pathname);
    if (host === 'upload.wikimedia.org' || host === 'thumb.wikimedia.org') {
      // /wikipedia/commons/thumb/a/ab/Example.jpg/330px-Example.jpg -> example.jpg
      const thumbMatch = /\/thumb\/[^/]+\/[^/]+\/([^/]+)\/[^/]+$/i.exec(pathname);
      if (thumbMatch?.[1]) {
        return `wikimedia:${thumbMatch[1].replace(/ /g, '_').toLowerCase()}`;
      }
      const directMatch = /\/[^/]+\/[^/]+\/([^/]+)$/i.exec(pathname);
      if (directMatch?.[1]) {
        return `wikimedia:${directMatch[1].replace(/ /g, '_').toLowerCase()}`;
      }
    }
    return `${host}${pathname}`.toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

export function normalizeSeriesKey(title: string): string {
  const cleaned = normalizeForMatch(title)
    .replace(/\b(?:dsc|img|pxl|p|photo|pic|image|file|view|shot|frame)\s*\d+\b/g, ' ')
    .replace(/\b(?:crop|cropped|restored|colorized|edited|retouched)\b/g, ' ')
    .replace(/\(\s*\d+\s*\)/g, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(/\b\d{2,}\b/g, ' ')
    .replace(/[^a-z0-9\p{L}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 48);
}

function splitMatchWords(normText: string): string[] {
  return normText.match(/[\p{L}\p{N}]+/gu) ?? [];
}

function tokenMatchesText(tok: string, normText: string, words: string[]): boolean {
  if (tok.length <= 3) {
    return words.some((w) => w === tok);
  }
  return words.some((w) => w === tok || w.startsWith(tok)) || (tok.length >= 5 && normText.includes(tok));
}

export function parseRetryAfterMs(headerVal: string | null, now = Date.now()): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10) * 1000;
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, parsedDate - now);
  }
  return null;
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs = 4_500,
  extraHeaders?: Record<string, string>
): Promise<{
  status: number;
  data: unknown;
  retryAfterMs: number | null;
  rateLimitRemaining: number | null;
} | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': WIKI_USER_AGENT,
        Accept: 'application/json',
        ...extraHeaders,
      },
      signal: controller.signal,
    });
    const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
    const remHeader = res.headers.get('x-ratelimit-remaining');
    const parsedRem = remHeader !== null ? Number.parseInt(remHeader, 10) : Number.NaN;
    const rateLimitRemaining = Number.isFinite(parsedRem) ? parsedRem : null;
    if (!res.ok) return { status: res.status, data: null, retryAfterMs, rateLimitRemaining };
    return { status: res.status, data: await res.json(), retryAfterMs, rateLimitRemaining };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function searchLocalCatalog(query: string, limit = 8): CatalogSuggestion[] {
  const q = normalizeLookupKey(query);
  if (!q) return [];

  const startsWith: CatalogSuggestion[] = [];
  const contains: CatalogSuggestion[] = [];

  for (const entry of LOCAL_INDEX) {
    if (entry.lower.startsWith(q)) {
      const staticImg = !entry.isEditorial ? entry.staticImageUrl : undefined;
      const cachedImg =
        staticImg ?? imageCache.get(normalizeLookupKey(entry.wikiTitle)) ?? undefined;
      startsWith.push({
        name: entry.name,
        subtitle: entry.subtitle,
        imageUrl: cachedImg ?? undefined,
        source: 'pack',
      });
    } else if (entry.lower.includes(q)) {
      const staticImg = !entry.isEditorial ? entry.staticImageUrl : undefined;
      const cachedImg =
        staticImg ?? imageCache.get(normalizeLookupKey(entry.wikiTitle)) ?? undefined;
      contains.push({
        name: entry.name,
        subtitle: entry.subtitle,
        imageUrl: cachedImg ?? undefined,
        source: 'pack',
      });
    }
    if (startsWith.length >= limit) break;
  }

  return [...startsWith, ...contains].slice(0, limit);
}

export function searchLocalPackImages(
  rawQuery: string,
  kind: ImageSearchKind = 'all'
): ImageSearchResult[] {
  const sanitized = sanitizeImageSearchQuery(rawQuery);
  const tokens = extractSearchTokens(sanitized);
  const phrase = normalizeForMatch(sanitized);
  if (tokens.length === 0 && phrase.length < 2) return [];

  const scored: Array<{ score: number; item: ImageSearchResult }> = [];
  for (const entry of LOCAL_INDEX) {
    if (entry.isEditorial || !entry.staticImageUrl) continue;
    const isLogo = entry.imageFit === 'contain';
    if (kind === 'photo' && isLogo) continue;

    const nameNorm = normalizeForMatch(entry.name);
    const wikiNorm = normalizeForMatch(entry.wikiTitle);
    const combined = `${nameNorm} ${wikiNorm}`;
    const combinedWords = splitMatchWords(combined);

    let score = 0;
    if (nameNorm === phrase || wikiNorm === phrase) {
      score += 100;
    } else if (
      phrase.length >= 3 &&
      (nameNorm.startsWith(phrase) ||
        combined.includes(` ${phrase}`) ||
        combined.startsWith(phrase))
    ) {
      score += 65;
    } else {
      let matched = 0;
      for (const tok of tokens) {
        if (tokenMatchesText(tok, combined, combinedWords)) matched += 1;
      }
      if (matched === 0) continue;
      if (tokens.length >= 2 && matched < Math.ceil(tokens.length * 0.6)) continue;
      score += Math.round((matched / tokens.length) * 45);
    }

    if (kind === 'logo' && isLogo) score += 25;
    scored.push({
      score,
      item: {
        title: entry.name,
        url: entry.staticImageUrl,
        source: 'pack',
        isLogo,
      },
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 8).map((s) => s.item);
}

interface MediaWikiQueryPage {
  pageid?: number;
  index?: number;
  missing?: string | boolean;
  title?: string;
  description?: string;
  pageimage?: string;
  thumbnail?: { source?: string; width?: number; height?: number };
  images?: Array<{ title?: string }>;
  imageinfo?: Array<{
    thumburl?: string;
    url?: string;
    mime?: string;
    width?: number;
    height?: number;
    extmetadata?: Record<string, { value?: string }>;
  }>;
}

interface MediaWikiQueryResponse {
  error?: { code?: string; info?: string };
  query?: {
    normalized?: Array<{ from: string; to: string }>;
    redirects?: Array<{ from: string; to: string }>;
    pages?: Record<string, MediaWikiQueryPage> | MediaWikiQueryPage[];
  };
}

interface MediaWikiRestSearchPage {
  id?: number;
  key?: string;
  title?: string;
  excerpt?: string;
  description?: string | null;
  thumbnail?: {
    mimetype?: string;
    width?: number;
    height?: number;
    url?: string;
  } | null;
}

interface MediaWikiRestSearchResponse {
  pages?: MediaWikiRestSearchPage[];
}

export function extractSortedMediaWikiPages(
  pages: Record<string, MediaWikiQueryPage> | MediaWikiQueryPage[] | undefined
): MediaWikiQueryPage[] {
  if (!pages) return [];
  const arr = Array.isArray(pages) ? [...pages] : Object.values(pages);
  arr.sort((a, b) => (a.index ?? Number.MAX_SAFE_INTEGER) - (b.index ?? Number.MAX_SAFE_INTEGER));
  return arr;
}

export async function suggestFromCatalogAndWiki(query: string): Promise<CatalogSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return searchLocalCatalog(trimmed, 8);

  const key = normalizeLookupKey(trimmed);
  const cached = suggestCache.get(key);
  if (cached) return cached;

  const existing = inflightSuggest.get(key);
  if (existing) return existing;

  const task = (async (): Promise<CatalogSuggestion[]> => {
    const local = searchLocalCatalog(trimmed, 6);

    // Skip outbound network during automated unit tests
    if (process.env.NODE_ENV === 'test' || process.env.DISABLE_WIKI_LOOKUP === '1') {
      suggestCache.set(key, local);
      return local;
    }

    const params = new URLSearchParams({
      action: 'query',
      format: 'json',
      formatversion: '2',
      generator: 'prefixsearch',
      gpssearch: trimmed,
      gpslimit: '7',
      prop: 'pageimages|description',
      pilicense: 'free',
      piprop: 'thumbnail',
      pithumbsize: '160',
      redirects: '1',
    });

    const resp = await fetchJsonWithTimeout(
      `https://en.wikipedia.org/w/api.php?${params.toString()}`,
      3_500
    );
    const data = resp?.data as MediaWikiQueryResponse | null;

    const wikiItems: CatalogSuggestion[] = [];
    const seen = new Set(local.map((l) => l.name.toLowerCase()));
    const localWikiTitleToItem = new Map<string, CatalogSuggestion>();
    for (const l of local) {
      const idxHit = LOCAL_INDEX.find((e) => e.lower === l.name.toLowerCase());
      if (idxHit) {
        localWikiTitleToItem.set(idxHit.wikiLower, l);
      }
    }

    for (const page of extractSortedMediaWikiPages(data?.query?.pages)) {
      const title = page.title?.trim();
      if (!title) continue;
      const img = cleanRemoteImageUrl(page.thumbnail?.source);
      if (img) {
        imageCache.set(normalizeLookupKey(title), img);
      }
      const lower = title.toLowerCase();
      const wikiMatch = localWikiTitleToItem.get(lower);
      if (seen.has(lower) || wikiMatch) {
        const match = wikiMatch ?? local.find((l) => l.name.toLowerCase() === lower);
        if (match && !match.imageUrl && img) {
          match.imageUrl = img;
        }
        continue;
      }
      seen.add(lower);
      wikiItems.push({
        name: title,
        subtitle: page.description?.trim().slice(0, 60) || 'Wikipedia',
        imageUrl: img ?? undefined,
        source: 'wikipedia',
      });
    }

    const combined = [...local, ...wikiItems].slice(0, 10);
    suggestCache.set(key, combined);
    return combined;
  })();

  inflightSuggest.set(key, task);
  try {
    return await task;
  } finally {
    inflightSuggest.delete(key);
  }
}

const EXCLUDED_WIKI_FILE_RE =
  /commons-logo|creative[_\s]commons|wikiquote|wikipedia|wiktionary|wikibooks|wikinews|wikisource|wikiversity|wikivoyage|wikidata|symbol[_\s]|ambox|nuvola|crystal[_\s]|question[_\s]book|noun-|wpvg|portal|disambig|stub|folder|edit-clear|padlock|semi-protection|merge-arrows|lock-green|oojs|speaker_icon|sound-icon|blue_pencil|red_pencil|star_full|star_empty|censored[\s_-]+copyright|copyright[\s_-]+violation|placeholder|no[\s_-]+image|image[\s_-]+missing|replace[\s_-]+this[\s_-]+image/i;

const CONTEXT_NOISE_RULES: ReadonlyArray<{ noise: RegExp; allowIfQueryMatches: RegExp }> = [
  {
    noise: /\b(screenshot|screen[\s_-]?shot|webpage|web[\s_-]?page|homepage|browser[\s_-]?capture)\b/i,
    allowIfQueryMatches: /\b(screenshot|screen|ui|interface|website|webpage|browser|google|search|app|game|gameplay|software|menu)\b/i,
  },
  {
    noise: /\b(bar[\s_-]?chart|pie[\s_-]?chart|line[\s_-]?chart|histogram|flowchart|diagram|statistics|graph[\s_-]?of|chart[\s_-]?of|timeline[\s_-]?of)\b/i,
    allowIfQueryMatches: /\b(chart|graph|diagram|stat|data|plot|timeline|infographic|math|economy)\b/i,
  },
  {
    noise: /\b(locator[\s_-]?map|location[\s_-]?map|blank[\s_-]?map|distribution[\s_-]?map|range[\s_-]?map|map[\s_-]?of)\b/i,
    allowIfQueryMatches: /\b(map|geography|region|world|country|state|territory|city|atlas)\b/i,
  },
  {
    noise: /\bflag[\s_-]+of\b/i,
    allowIfQueryMatches: /\b(flag|country|nation|state|banner|olympic)\b/i,
  },
  {
    noise: /\b(signature|autograph|handwriting)\b/i,
    allowIfQueryMatches: /\b(signature|autograph|handwriting|font)\b/i,
  },
  {
    noise: /\b(gravestone|headstone|tombstone|grave[\s_-]+of|grave[\s_-]+at)\b/i,
    allowIfQueryMatches: /\b(grave|tomb|cemetery|memorial|halloween|spooky)\b/i,
  },
  {
    noise: /\b(front[\s_-]?page|title[\s_-]?page|book[\s_-]?page|page[\s_-]?scan|newspaper|certificate|diploma|patent|memorandum|letter[\s_-]+from|manuscript)\b/i,
    allowIfQueryMatches: /\b(book|page|newspaper|letter|document|certificate|patent|manuscript|comic|magazine|novel|paper)\b/i,
  },
];

function isJunkImageCandidate(title: string, filename: string | undefined, query: string): boolean {
  const combined = `${title} ${filename ?? ''}`;
  if (EXCLUDED_WIKI_FILE_RE.test(combined)) return true;
  for (const rule of CONTEXT_NOISE_RULES) {
    if (rule.noise.test(combined) && !rule.allowIfQueryMatches.test(query)) {
      return true;
    }
  }
  return false;
}

function scoreCandidateWikiFile(fileTitle: string, pageTitle: string): number {
  if (EXCLUDED_WIKI_FILE_RE.test(fileTitle)) return -1;
  if (/flag[_\s]of/i.test(fileTitle)) return -1;
  if (!/\.(png|jpg|jpeg|webp|svg)$/i.test(fileTitle)) return -1;

  const f = fileTitle.toLowerCase();
  const tokens = pageTitle
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);

  let score = 0;
  let matchedTokens = 0;
  for (const tok of tokens) {
    if (f.includes(tok)) {
      matchedTokens += 1;
      score += 12;
    }
  }
  if (matchedTokens === 0) return -1;

  if (/series[\s_-]?logo|official[\s_-]?logo|wordmark/i.test(f)) score += 30;
  else if (/logo/i.test(f)) score += 24;
  else if (/emblem|icon|crest/i.test(f)) score += 16;
  else if (/boxart|box[\s_-]?art|cover|poster/i.test(f)) score += 18;
  else if (/gameplay|screenshot|controller|console/i.test(f)) score += 4;

  // Prefer raster PNG/JPG slightly over SVG unless SVG is clearly the main logo
  if (/\.(png|webp)$/i.test(f)) score += 4;
  if (/\.svg$/i.test(f) && /logo|emblem/i.test(f)) score += 5;

  return score;
}

/**
 * Secondary fallback for Wikipedia articles whose infobox logo/emblem fails MediaWiki's
 * strict prop=pageimages heuristics (common on Nintendo / gaming / franchise pages).
 */
async function resolveWikiFallbackLogoImages(
  missingPageTitles: string[]
): Promise<Map<string, { url: string; fileTitle: string; mime?: string; width?: number; height?: number }>> {
  const out = new Map<
    string,
    { url: string; fileTitle: string; mime?: string; width?: number; height?: number }
  >();
  if (missingPageTitles.length === 0) return out;

  const imgParams = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    titles: missingPageTitles.join('|'),
    prop: 'images',
    imlimit: 'max',
    redirects: '1',
  });

  const imgResp = await fetchJsonWithTimeout(
    `https://en.wikipedia.org/w/api.php?${imgParams.toString()}`,
    4_000
  );
  const imgData = imgResp?.data as MediaWikiQueryResponse | null;

  const pages = extractSortedMediaWikiPages(imgData?.query?.pages);
  if (pages.length === 0) return out;

  const pageToBestFile = new Map<string, string>();
  const uniqueFiles = new Set<string>();

  for (const page of pages) {
    const pTitle = page.title;
    if (!pTitle || !page.images || page.images.length === 0) continue;

    let bestFile: string | null = null;
    let bestScore = -1;
    for (const imgEntry of page.images) {
      const fTitle = imgEntry.title;
      if (!fTitle) continue;
      const sc = scoreCandidateWikiFile(fTitle, pTitle);
      if (sc > bestScore) {
        bestScore = sc;
        bestFile = fTitle;
      }
    }

    if (bestFile && bestScore >= 16) {
      pageToBestFile.set(pTitle, bestFile);
      uniqueFiles.add(bestFile);
    }
  }

  if (uniqueFiles.size === 0) return out;

  const infoParams = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    titles: Array.from(uniqueFiles).join('|'),
    prop: 'imageinfo',
    iiprop: 'url|mime|size|extmetadata',
    iiurlwidth: '330',
  });

  // Strictly verify against Wikimedia Commons free-license metadata (zero fair-use leaks)
  const infoResp = await fetchJsonWithTimeout(
    `https://commons.wikimedia.org/w/api.php?${infoParams.toString()}`,
    4_000
  );
  const infoData = infoResp?.data as MediaWikiQueryResponse | null;

  const fileMetaMap = new Map<
    string,
    { url: string; fileTitle: string; mime?: string; width?: number; height?: number }
  >();
  for (const page of extractSortedMediaWikiPages(infoData?.query?.pages)) {
    const fTitle = page.title;
    const info = page.imageinfo?.[0];
    if (!fTitle || page.missing || !info) continue;
    if (!isFreeCommonsMetadata(info.extmetadata)) continue;
    // Prefer rasterized thumburl (especially for File:*.svg so browsers & canvas receive crisp PNG!)
    const candidate = cleanRemoteImageUrl(info.thumburl) ?? cleanRemoteImageUrl(info.url);
    if (candidate) {
      fileMetaMap.set(fTitle, {
        url: candidate,
        fileTitle: fTitle,
        mime: info.mime,
        width: info.width,
        height: info.height,
      });
    }
  }

  for (const [pTitle, fTitle] of pageToBestFile.entries()) {
    const meta = fileMetaMap.get(fTitle);
    if (meta) out.set(pTitle, meta);
  }

  return out;
}

async function resolveWikiBatchTitles(
  titles: string[]
): Promise<{ ok: boolean; map: Map<string, string | null> }> {
  const result = new Map<string, string | null>();
  if (titles.length === 0) return { ok: true, map: result };

  if (process.env.NODE_ENV === 'test' || process.env.DISABLE_WIKI_LOOKUP === '1') {
    for (const t of titles) result.set(t, null);
    return { ok: true, map: result };
  }

  const sanitizedPairs = titles.map((orig) => ({
    orig,
    safe: orig.replace(/\|/g, ' ').trim(),
  }));

  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    titles: sanitizedPairs.map((p) => p.safe).join('|'),
    prop: 'pageimages',
    pilicense: 'free',
    piprop: 'thumbnail',
    pithumbsize: '250',
    redirects: '1',
  });

  const resp = await fetchJsonWithTimeout(
    `https://en.wikipedia.org/w/api.php?${params.toString()}`,
    4_500
  );
  const data = resp?.data as MediaWikiQueryResponse | null;

  if (!data?.query?.pages) {
    for (const t of titles) result.set(t, null);
    return { ok: false, map: result };
  }

  const normMap = new Map<string, string>();
  for (const n of data.query.normalized ?? []) {
    normMap.set(n.from, n.to);
  }
  const redirectMap = new Map<string, string>();
  for (const r of data.query.redirects ?? []) {
    redirectMap.set(r.from, r.to);
  }

  const pageImgByTitle = new Map<string, string>();
  const existingWithoutThumb: string[] = [];
  for (const page of extractSortedMediaWikiPages(data.query.pages)) {
    const title = page.title;
    const img = cleanRemoteImageUrl(page.thumbnail?.source);
    if (title && img) {
      pageImgByTitle.set(title, img);
    } else if (title && !page.missing && page.pageid && page.pageid > 0) {
      existingWithoutThumb.push(title);
    }
  }

  // Fallback for valid Wikipedia pages that lacked prop=pageimages (e.g. Nintendo franchise logos)
  if (existingWithoutThumb.length > 0) {
    const fallbackUrls = await resolveWikiFallbackLogoImages(existingWithoutThumb.slice(0, 18));
    for (const [title, meta] of fallbackUrls.entries()) {
      pageImgByTitle.set(title, meta.url);
    }
  }

  for (const { orig, safe } of sanitizedPairs) {
    let cur = normMap.get(safe) ?? safe;
    cur = redirectMap.get(cur) ?? cur;
    const img = pageImgByTitle.get(cur) ?? null;
    result.set(orig, img);
  }

  return { ok: true, map: result };
}

export async function resolveImagesBatch(
  rawQueries: string[]
): Promise<ResolveImagesResponse> {
  const images: Record<string, string | null> = {};
  const meta: Record<string, ResolveImageMeta> = {};
  const toResolve: Array<{
    orig: string;
    lookupTitle: string;
    cacheKey: string;
    wasEditorialPackHit: boolean;
  }> = [];

  for (const raw of rawQueries.slice(0, 40)) {
    const orig = raw.trim();
    if (!orig) continue;
    const lower = normalizeLookupKey(orig);
    const localHit = LOCAL_INDEX.find((e) => e.lower === lower);
    if (localHit?.staticImageUrl && !localHit.isEditorial) {
      images[orig] = localHit.staticImageUrl;
      meta[orig] = {
        imageFit: localHit.imageFit ?? 'cover',
        isEditorial: false,
      };
      continue;
    }

    const wasEditorialPackHit = Boolean(localHit?.isEditorial);
    if (wasEditorialPackHit) {
      meta[orig] = { isEditorial: true };
    }

    const lookupTitle = localHit?.wikiTitle ?? orig;
    const cacheKey = normalizeLookupKey(lookupTitle);

    const cached = imageCache.get(cacheKey);
    if (cached !== undefined) {
      images[orig] = cached;
      if (cached) {
        meta[orig] = { imageFit: 'cover', isEditorial: false };
      }
      continue;
    }

    const inflight = inflightImages.get(cacheKey);
    if (inflight) {
      const found = await inflight;
      images[orig] = found;
      if (found) {
        meta[orig] = { imageFit: 'cover', isEditorial: false };
      }
      continue;
    }

    toResolve.push({ orig, lookupTitle, cacheKey, wasEditorialPackHit });
  }

  if (toResolve.length === 0) return { images, meta };

  // Deduplicate by cacheKey and dispatch 18-item MediaWiki chunks in parallel!
  const uniqueEntries = new Map<string, { lookupTitle: string; origs: string[] }>();
  for (const item of toResolve) {
    const existing = uniqueEntries.get(item.cacheKey);
    if (existing) {
      existing.origs.push(item.orig);
    } else {
      uniqueEntries.set(item.cacheKey, { lookupTitle: item.lookupTitle, origs: [item.orig] });
    }
  }

  const entriesArr = Array.from(uniqueEntries.entries());
  const chunkSize = 18;
  const chunks: Array<typeof entriesArr> = [];
  for (let i = 0; i < entriesArr.length; i += chunkSize) {
    chunks.push(entriesArr.slice(i, i + chunkSize));
  }

  await Promise.all(
    chunks.map(async (chunk) => {
      const titles = chunk.map(([, v]) => v.lookupTitle);
      const batchPromise = resolveWikiBatchTitles(titles);

      for (const [cacheKey, info] of chunk) {
        inflightImages.set(
          cacheKey,
          batchPromise.then((res) => res.map.get(info.lookupTitle) ?? null)
        );
      }

      try {
        const resolved = await batchPromise;
        for (const [cacheKey, info] of chunk) {
          const img = resolved.map.get(info.lookupTitle) ?? null;
          if (img) {
            imageCache.set(cacheKey, img, 12 * 60 * 60 * 1000);
          } else if (resolved.ok) {
            imageCache.set(cacheKey, null, 10 * 60 * 1000);
          }
          for (const orig of info.origs) {
            images[orig] = img;
            if (img) {
              meta[orig] = { imageFit: 'cover', isEditorial: false };
            }
          }
        }
      } finally {
        for (const [cacheKey] of chunk) {
          inflightImages.delete(cacheKey);
        }
      }
    })
  );

  return { images, meta };
}

export interface RawImageCandidate {
  title: string;
  url: string;
  source: 'pack' | 'wikipedia' | 'commons' | 'openverse';
  /** Underlying Openverse provider slug (e.g. 'stocksnap', 'wordpress', 'rawpixel', 'nappy', 'flickr') */
  openverseSource?: string;
  rank: number;
  mime?: string;
  width?: number;
  height?: number;
  description?: string;
  isLogo?: boolean;
  fromTitleSearch?: boolean;
  creatorKey?: string;
  filename?: string;
}

export interface SearchCatalogImagesOptions {
  kind?: ImageSearchKind;
  page?: number;
  openverseClientId?: string | null;
  openverseClientSecret?: string | null;
}

function cleanCommonsDisplayTitle(fileTitle: string): string {
  return fileTitle
    .replace(/^File:/i, '')
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function looksLikeLogo(candidate: RawImageCandidate): boolean {
  if (candidate.isLogo) return true;
  if (candidate.mime === 'image/svg+xml') return true;
  const combined = `${candidate.title} ${candidate.filename ?? ''}`;
  if (/\.svg$/i.test(candidate.filename ?? '')) return true;
  return /\b(logo|wordmark|emblem|crest|insignia|trademark|coat of arms)\b/i.test(combined);
}

export function rankAndFilterImageCandidates(
  rawQuery: string,
  candidates: RawImageCandidate[],
  kind: ImageSearchKind = 'all'
): ImageSearchResult[] {
  const sanitized = sanitizeImageSearchQuery(rawQuery);
  const tokens = extractSearchTokens(sanitized);
  const phrase = normalizeForMatch(sanitized);
  const queryIsLatin = /^[a-z0-9\s\-&'.,!?/+]+$/i.test(sanitized);

  const scored: Array<{
    score: number;
    sourceOrder: number;
    rank: number;
    candidate: RawImageCandidate;
    isLogo: boolean;
    cleanUrl: string;
  }> = [];

  const sourceOrderMap: Record<RawImageCandidate['source'], number> = {
    pack: 0,
    wikipedia: 1,
    openverse: 2,
    commons: 3,
  };

  for (const c of candidates) {
    const cleanUrl = cleanCandidateImageUrl(c.url, c.source === 'pack');
    if (!cleanUrl) continue;

    if (c.mime && !ALLOWED_IMAGE_MIMES.has(c.mime.toLowerCase())) continue;

    const isLogo = looksLikeLogo(c);
    if (kind === 'photo' && isLogo) continue;

    if (c.source !== 'pack' && isJunkImageCandidate(c.title, c.filename, sanitized)) {
      continue;
    }

    const w = c.width ?? 0;
    const h = c.height ?? 0;
    if (w > 0 && h > 0) {
      if (!isLogo && (w < 120 || h < 120)) continue;
      const ratio = w / h;
      const maxRatio = isLogo ? 4.4 : 3.4;
      if (ratio > maxRatio || ratio < 1 / maxRatio) continue;
    }

    const titleNorm = normalizeForMatch(c.title);
    const descNorm = normalizeForMatch(c.description ?? '');
    const titleWords = splitMatchWords(titleNorm);
    const descWords = splitMatchWords(descNorm);

    let titleHits = 0;
    let descHits = 0;
    for (const tok of tokens) {
      if (tokenMatchesText(tok, titleNorm, titleWords)) {
        titleHits += 1;
      } else if (tokenMatchesText(tok, descNorm, descWords)) {
        descHits += 1;
      }
    }

    // Strict relevance gate for Wikimedia Commons so uploader-name/metadata accidents never leak in
    if (c.source === 'commons' && tokens.length > 0) {
      const totalHits = titleHits + descHits;
      if (totalHits === 0) continue;
      if (tokens.length >= 2 && titleHits === 0 && descHits < Math.min(2, tokens.length)) {
        continue;
      }
    }

    if (c.source === 'wikipedia' && tokens.length > 0 && c.rank >= 4 && titleHits === 0) {
      continue;
    }

    const phraseInTitle = phrase.length >= 3 && titleNorm.includes(phrase);
    const phraseInDesc = !phraseInTitle && phrase.length >= 3 && descNorm.includes(phrase);
    const queryAsksForLogo = /\blogo\b/i.test(sanitized);
    const isCuratedStock =
      c.source === 'openverse' &&
      !isLogo &&
      Boolean(c.openverseSource && OPENVERSE_STOCK_SOURCES.has(c.openverseSource.toLowerCase()));

    let score = 0;
    switch (c.source) {
      case 'pack':
        score = 68 - Math.min(c.rank, 8) * 2;
        break;
      case 'wikipedia':
        score = 44 - Math.min(c.rank, 18) * 1.4;
        break;
      case 'openverse':
        score = 42 - Math.min(c.rank, 20) * 1.1;
        break;
      case 'commons':
        score = c.fromTitleSearch
          ? 41 - Math.min(c.rank, 15) * 1.2
          : 31 - Math.min(c.rank, 40) * 0.6;
        break;
    }

    // Boost Openverse's curated CC0 stock-photo libraries (StockSnap, WP Photo Directory, Rawpixel, Nappy)
    // above generic Flickr/Commons hits for photo searches when the result actually matches the query
    if (
      isCuratedStock &&
      kind !== 'logo' &&
      !(kind === 'all' && queryAsksForLogo) &&
      (tokens.length === 0 || titleHits > 0 || descHits > 0)
    ) {
      score += kind === 'photo' ? 8 : 6;
    }

    if (tokens.length > 0) {
      const titleCov = titleHits / tokens.length;
      const descCov = descHits / tokens.length;
      score += titleCov * 30;
      if (phraseInTitle) score += 24;
      if (titleHits === 0) {
        score += descCov * 10 - (c.source === 'commons' ? 16 : 6);
        if (phraseInDesc) score += 8;
      }
    }

    if (kind === 'logo') {
      score += isLogo ? 36 : -22;
    } else if (kind === 'all' && isLogo && queryAsksForLogo) {
      score += 18;
    }

    // Prefer well-proportioned raster tiles
    if (w > 0 && h > 0 && !isLogo) {
      const ratio = w / h;
      if (ratio >= 0.65 && ratio <= 1.75) score += 5;
    }

    // Gently deprioritize raw camera-roll filenames when named titles exist
    if (/^(?:dsc|img|pxl|p\d{4,}|cimg)\b/i.test(c.title.trim())) {
      score -= 6;
    }

    // Tie-break in favor of Latin-labeled files when the user typed a Latin query
    if (queryIsLatin && c.title.trim().length > 0 && !/[a-z]/i.test(c.title)) {
      score -= 8;
    }

    scored.push({
      score,
      sourceOrder: sourceOrderMap[c.source],
      rank: c.rank,
      candidate: c,
      isLogo,
      cleanUrl,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.sourceOrder !== b.sourceOrder) return a.sourceOrder - b.sourceOrder;
    return a.rank - b.rank;
  });

  const results: ImageSearchResult[] = [];
  const seenUrls = new Set<string>();
  const seenMediaKeys = new Set<string>();
  const seriesCounts = new Map<string, number>();
  const creatorCounts = new Map<string, number>();
  const creatorTitleSeen = new Set<string>();

  for (const entry of scored) {
    if (results.length >= IMAGE_SEARCH_MAX_POOL) break;

    const urlKey = entry.cleanUrl.toLowerCase();
    if (seenUrls.has(urlKey)) continue;

    const mediaKey = entry.candidate.filename
      ? `wikimedia:${entry.candidate.filename.replace(/^File:/i, '').replace(/ /g, '_').toLowerCase()}`
      : extractCanonicalMediaKey(entry.cleanUrl);
    if (mediaKey && seenMediaKeys.has(mediaKey)) continue;

    if (entry.candidate.creatorKey) {
      const creatorTitleKey = `${entry.candidate.creatorKey}::${normalizeForMatch(entry.candidate.title)}`;
      if (creatorTitleSeen.has(creatorTitleKey)) continue;
      const creatorCount = creatorCounts.get(entry.candidate.creatorKey) ?? 0;
      if (creatorCount >= 2) continue;
      creatorTitleSeen.add(creatorTitleKey);
      creatorCounts.set(entry.candidate.creatorKey, creatorCount + 1);
    }

    const seriesKey = normalizeSeriesKey(entry.candidate.title);
    if (seriesKey.length >= 6) {
      const sCount = seriesCounts.get(seriesKey) ?? 0;
      if (sCount >= 2) continue;
      seriesCounts.set(seriesKey, sCount + 1);
    }

    seenUrls.add(urlKey);
    if (mediaKey) seenMediaKeys.add(mediaKey);

    results.push({
      title: entry.candidate.title,
      url: entry.cleanUrl,
      source: entry.candidate.source,
      ...(entry.isLogo ? { isLogo: true } : {}),
    });
  }

  return results;
}

async function fetchWikipediaImageCandidates(
  sanitized: string,
  kind: ImageSearchKind
): Promise<RawImageCandidate[]> {
  const wikiQuery = kind === 'logo' && !/\blogo\b/i.test(sanitized) ? `${sanitized} logo` : sanitized;
  const wikiParams = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    generator: 'search',
    gsrsearch: wikiQuery,
    gsrlimit: '18',
    prop: 'pageimages',
    pilicense: 'free',
    piprop: 'thumbnail|name',
    pithumbsize: '330',
  });

  const resp = await fetchJsonWithTimeout(
    `https://en.wikipedia.org/w/api.php?${wikiParams.toString()}`,
    3_800
  );
  const data = resp?.data as MediaWikiQueryResponse | null;
  const pages = extractSortedMediaWikiPages(data?.query?.pages);

  const candidates: RawImageCandidate[] = [];
  const topMissingTitles: string[] = [];

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i]!;
    const title = page.title?.trim();
    if (!title) continue;
    const thumb = page.thumbnail?.source;
    if (thumb) {
      candidates.push({
        title,
        url: thumb,
        source: 'wikipedia',
        rank: i,
        width: page.thumbnail?.width,
        height: page.thumbnail?.height,
        filename: page.pageimage ? `File:${page.pageimage}` : undefined,
      });
    } else if (
      topMissingTitles.length < 4 &&
      i < 7 &&
      !/\(disambiguation\)$/i.test(title) &&
      !/^list of /i.test(title)
    ) {
      topMissingTitles.push(title);
    }
  }

  if (topMissingTitles.length > 0) {
    const rescued = await resolveWikiFallbackLogoImages(topMissingTitles);
    let idx = 0;
    for (const [pageTitle, meta] of rescued.entries()) {
      candidates.push({
        title: pageTitle,
        url: meta.url,
        source: 'wikipedia',
        rank: idx,
        mime: meta.mime,
        width: meta.width,
        height: meta.height,
        filename: meta.fileTitle,
      });
      idx += 1;
    }
  }

  return candidates;
}

async function fetchCommonsImageInfoBatch(
  titles: string[],
  metaByTitle: Map<string, { rank: number; fromTitleSearch: boolean; excerpt?: string }>
): Promise<RawImageCandidate[]> {
  if (titles.length === 0) return [];

  const chunks: string[][] = [];
  for (let i = 0; i < titles.length; i += 25) {
    chunks.push(titles.slice(i, i + 25));
  }

  const chunkResults = await Promise.all(
    chunks.map(async (chunk) => {
      const infoParams = new URLSearchParams({
        action: 'query',
        format: 'json',
        formatversion: '2',
        titles: chunk.join('|'),
        prop: 'imageinfo',
        iiprop: 'url|mime|size|extmetadata',
        iiurlwidth: '330',
      });
      const resp = await fetchJsonWithTimeout(
        `https://commons.wikimedia.org/w/api.php?${infoParams.toString()}`,
        4_000
      );
      const data = resp?.data as MediaWikiQueryResponse | null;
      return extractSortedMediaWikiPages(data?.query?.pages);
    })
  );

  const out: RawImageCandidate[] = [];
  for (const pages of chunkResults) {
    for (const page of pages) {
      const fTitle = page.title ?? '';
      if (!fTitle || page.missing) continue;
      const info = page.imageinfo?.[0];
      if (!info || !isFreeCommonsMetadata(info.extmetadata)) continue;
      if (info.mime && !ALLOWED_IMAGE_MIMES.has(info.mime.toLowerCase())) continue;

      const url = cleanRemoteImageUrl(info.thumburl) ?? cleanRemoteImageUrl(info.url);
      if (!url) continue;

      const meta = metaByTitle.get(fTitle);
      const objName = stripHtmlTags(info.extmetadata?.ObjectName?.value);
      const imgDesc = stripHtmlTags(info.extmetadata?.ImageDescription?.value).slice(0, 240);
      const descParts = [meta?.excerpt, objName, imgDesc].filter(Boolean);

      out.push({
        title: cleanCommonsDisplayTitle(fTitle),
        url,
        source: 'commons',
        rank: meta?.rank ?? 50,
        mime: info.mime,
        width: info.width,
        height: info.height,
        description: descParts.join(' '),
        fromTitleSearch: meta?.fromTitleSearch ?? false,
        filename: fTitle,
      });
    }
  }

  return out;
}

async function fetchCommonsImageCandidates(
  sanitized: string,
  kind: ImageSearchKind
): Promise<RawImageCandidate[]> {
  const commonsQuery =
    kind === 'logo' && !/\blogo\b/i.test(sanitized) ? `${sanitized} logo` : sanitized;

  const [titleResp, pageResp] = await Promise.all([
    fetchJsonWithTimeout(
      `https://commons.wikimedia.org/w/rest.php/v1/search/title?q=${encodeURIComponent(
        `File:${commonsQuery}`
      )}&limit=15`,
      3_600
    ),
    fetchJsonWithTimeout(
      `https://commons.wikimedia.org/w/rest.php/v1/search/page?q=${encodeURIComponent(
        commonsQuery
      )}&limit=50`,
      3_800
    ),
  ]);

  const titlePages = ((titleResp?.data as MediaWikiRestSearchResponse | null)?.pages ?? []).filter(
    (p) => p.title?.startsWith('File:')
  );
  const searchPages = ((pageResp?.data as MediaWikiRestSearchResponse | null)?.pages ?? []).filter(
    (p) => p.title?.startsWith('File:')
  );

  const metaByTitle = new Map<
    string,
    { rank: number; fromTitleSearch: boolean; excerpt?: string }
  >();
  const orderedTitles: string[] = [];

  const registerRestPage = (p: MediaWikiRestSearchPage, rank: number, fromTitleSearch: boolean) => {
    const title = p.title?.trim();
    if (!title || !title.startsWith('File:')) return;
    const mime = p.thumbnail?.mimetype?.toLowerCase();
    if (mime && !ALLOWED_IMAGE_MIMES.has(mime)) return;
    if (metaByTitle.has(title)) {
      const existing = metaByTitle.get(title)!;
      if (fromTitleSearch) existing.fromTitleSearch = true;
      if (rank < existing.rank) existing.rank = rank;
      if (!existing.excerpt && p.excerpt) existing.excerpt = stripHtmlTags(p.excerpt);
      return;
    }
    metaByTitle.set(title, {
      rank,
      fromTitleSearch,
      excerpt: p.excerpt ? stripHtmlTags(p.excerpt) : undefined,
    });
    orderedTitles.push(title);
  };

  titlePages.forEach((p, idx) => registerRestPage(p, idx, true));
  searchPages.forEach((p, idx) => registerRestPage(p, idx, false));

  if (orderedTitles.length > 0) {
    return fetchCommonsImageInfoBatch(orderedTitles.slice(0, 50), metaByTitle);
  }

  // Fallback to Action API search only if REST endpoints yielded nothing
  const fallbackParams = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    generator: 'search',
    gsrsearch: commonsQuery,
    gsrnamespace: '6',
    gsrlimit: '25',
    prop: 'imageinfo',
    iiprop: 'url|mime|size|extmetadata',
    iiurlwidth: '330',
  });

  const fbResp = await fetchJsonWithTimeout(
    `https://commons.wikimedia.org/w/api.php?${fallbackParams.toString()}`,
    3_800
  );
  const fbData = fbResp?.data as MediaWikiQueryResponse | null;
  if (!fbData || fbData.error) return [];

  const out: RawImageCandidate[] = [];
  const pages = extractSortedMediaWikiPages(fbData.query?.pages);
  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i]!;
    const fTitle = page.title ?? '';
    const info = page.imageinfo?.[0];
    if (!fTitle || !info || !isFreeCommonsMetadata(info.extmetadata)) continue;
    if (info.mime && !ALLOWED_IMAGE_MIMES.has(info.mime.toLowerCase())) continue;
    const url = cleanRemoteImageUrl(info.thumburl) ?? cleanRemoteImageUrl(info.url);
    if (!url) continue;
    const desc = [
      stripHtmlTags(info.extmetadata?.ObjectName?.value),
      stripHtmlTags(info.extmetadata?.ImageDescription?.value).slice(0, 240),
    ]
      .filter(Boolean)
      .join(' ');
    out.push({
      title: cleanCommonsDisplayTitle(fTitle),
      url,
      source: 'commons',
      rank: i,
      mime: info.mime,
      width: info.width,
      height: info.height,
      description: desc,
      filename: fTitle,
    });
  }
  return out;
}

async function getOpenverseBearerToken(
  clientId: string,
  clientSecret: string
): Promise<string | null> {
  const now = Date.now();
  if (openverseTokenCache && openverseTokenCache.expiresAt > now + 5 * 60_000) {
    return openverseTokenCache.token;
  }
  if (now < openverseAuthBackoffUntil) return null;
  if (inflightOpenverseToken) return inflightOpenverseToken;

  const task = (async (): Promise<string | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_500);
    try {
      const body = new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
      });
      const res = await fetch('https://api.openverse.org/v1/auth_tokens/token/', {
        method: 'POST',
        headers: {
          'User-Agent': WIKI_USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
        signal: controller.signal,
      });
      if (!res.ok) {
        const retryMs = parseRetryAfterMs(res.headers.get('retry-after'));
        openverseAuthBackoffUntil = Date.now() + Math.max(60_000, retryMs ?? 5 * 60_000);
        return null;
      }
      const json = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!json.access_token) return null;
      const ttlMs = Math.max(300, json.expires_in ?? 43_200) * 1000;
      openverseTokenCache = { token: json.access_token, expiresAt: Date.now() + ttlMs };
      return json.access_token;
    } catch {
      openverseAuthBackoffUntil = Date.now() + 2 * 60_000;
      return null;
    } finally {
      clearTimeout(timer);
    }
  })();

  inflightOpenverseToken = task;
  try {
    return await task;
  } finally {
    inflightOpenverseToken = null;
  }
}

const GENERIC_OPENVERSE_TITLE_RE = /^(?:untitled|dsc[_ -]?\d+|img[_ -]?\d+|pxl[_ -]?\d+|p\d{5,}|photo|\d+)$/i;
const OPENVERSE_STOCK_SOURCES = new Set(['stocksnap', 'wordpress', 'rawpixel', 'nappy']);
const OPENVERSE_STOCK_SOURCE_PARAM = Array.from(OPENVERSE_STOCK_SOURCES).join(',');

interface OpenverseImageItem {
  title?: string;
  thumbnail?: string;
  source?: string;
  creator?: string;
  filetype?: string;
  width?: number;
  height?: number;
  mature?: boolean;
  unstable__sensitivity?: unknown[];
  tags?: Array<{ name?: string }>;
}

async function fetchOpenverseQueryPage(
  token: string,
  sanitized: string,
  params: URLSearchParams
): Promise<{ ok: boolean; items: RawImageCandidate[] }> {
  if (!openverseBudget.tryConsume()) return { ok: false, items: [] };

  const resp = await fetchJsonWithTimeout(
    `https://api.openverse.org/v1/images/?${params.toString()}`,
    3_800,
    { Authorization: `Bearer ${token}` }
  );
  if (!resp) return { ok: false, items: [] };

  if (resp.status === 429) {
    const waitMs = Math.max(60_000, resp.retryAfterMs ?? 15 * 60_000);
    openverseBudget.backoff(waitMs);
    return { ok: false, items: [] };
  }
  if (resp.status === 401 || resp.status === 403) {
    openverseTokenCache = null;
    openverseAuthBackoffUntil = Date.now() + 60_000;
    return { ok: false, items: [] };
  }
  if (resp.rateLimitRemaining !== null && resp.rateLimitRemaining <= 2) {
    openverseBudget.backoff(60_000);
  }

  const data = resp.data as { results?: OpenverseImageItem[] } | null;
  if (!data?.results) return { ok: false, items: [] };

  const out: RawImageCandidate[] = [];
  data.results.forEach((item, idx) => {
    if (item.mature) return;
    if (Array.isArray(item.unstable__sensitivity) && item.unstable__sensitivity.length > 0) {
      return;
    }
    if (item.filetype?.toLowerCase() === 'svg') return;
    const providerSlug = item.source?.trim().toLowerCase() ?? '';
    // Skip duplicate Wikimedia entries already covered directly by Commons search
    if (providerSlug === 'wikimedia') return;
    const url = cleanRemoteImageUrl(item.thumbnail);
    if (!url) return;

    const tagNames = (item.tags ?? [])
      .map((t) => t.name?.trim())
      .filter((t): t is string => Boolean(t && t.length <= 40))
      .slice(0, 12);
    const rawTitle = item.title?.trim() ?? '';
    const displayTitle =
      rawTitle && !GENERIC_OPENVERSE_TITLE_RE.test(rawTitle)
        ? rawTitle
        : tagNames.slice(0, 3).join(' ') || sanitized;

    out.push({
      title: displayTitle,
      url,
      source: 'openverse',
      openverseSource: providerSlug || undefined,
      rank: idx,
      mime: 'image/jpeg',
      width: item.width,
      height: item.height,
      description: tagNames.join(' '),
      creatorKey: item.creator
        ? `openverse:${providerSlug}:${item.creator.toLowerCase()}`
        : undefined,
    });
  });

  return { ok: true, items: out };
}

async function fetchOpenverseImageCandidates(
  sanitized: string,
  kind: ImageSearchKind,
  clientId: string,
  clientSecret: string
): Promise<RawImageCandidate[]> {
  const queryText =
    kind === 'logo' && !/\blogo\b/i.test(sanitized) ? `${sanitized} logo` : sanitized;
  const cacheKey = `${kind}:${normalizeLookupKey(queryText)}`;

  const cached = openverseQueryCache.get(cacheKey);
  if (cached) return cached;

  const existing = inflightOpenverseSearch.get(cacheKey);
  if (existing) return existing;

  if (!openverseBudget.canSpend()) return [];

  const task = (async (): Promise<RawImageCandidate[]> => {
    const token = await getOpenverseBearerToken(clientId, clientSecret);
    if (!token) return [];

    // Exclude Wikimedia upstream so Openverse never wastes result slots on Commons duplicates
    const generalParams = new URLSearchParams({
      q: queryText,
      page_size: kind === 'logo' ? '40' : '30',
      mature: 'false',
      license_type: 'commercial',
      excluded_source: 'wikimedia',
    });

    const wantCuratedStock = kind !== 'logo' && !(kind === 'all' && /\blogo\b/i.test(sanitized));

    // Reserve budget for the broad Openverse query first so tight rate windows degrade gracefully
    // to 1 broad call instead of starving named-entity queries; under normal traffic both run in parallel.
    const generalPromise = fetchOpenverseQueryPage(token, sanitized, generalParams);
    const stockPromise = wantCuratedStock
      ? fetchOpenverseQueryPage(
          token,
          sanitized,
          new URLSearchParams({
            q: queryText,
            page_size: '20',
            mature: 'false',
            license_type: 'commercial',
            source: OPENVERSE_STOCK_SOURCE_PARAM,
          })
        )
      : Promise.resolve({ ok: false, items: [] as RawImageCandidate[] });

    const [stockRes, generalRes] = await Promise.all([stockPromise, generalPromise]);
    if (!stockRes.ok && !generalRes.ok) return [];

    const out: RawImageCandidate[] = [];
    const seenUrls = new Set<string>();
    for (const batch of [stockRes, generalRes]) {
      for (const candidate of batch.items) {
        const key = candidate.url.toLowerCase();
        if (seenUrls.has(key)) continue;
        seenUrls.add(key);
        out.push(candidate);
      }
    }

    openverseQueryCache.set(cacheKey, out, out.length > 0 ? 12 * 60 * 60 * 1000 : 10 * 60 * 1000);
    return out;
  })();

  inflightOpenverseSearch.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inflightOpenverseSearch.delete(cacheKey);
  }
}

/**
 * Multi-source, free-licensed visual thumbnail search (Local Pack Art + Wikipedia + Wikimedia Commons,
 * plus optional authenticated Openverse when configured) for the Photo Picker modal.
 */
export async function searchCatalogImages(
  rawQuery: string,
  options: SearchCatalogImagesOptions = {}
): Promise<ImageSearchResponse> {
  const kind: ImageSearchKind =
    options.kind === 'photo' || options.kind === 'logo' ? options.kind : 'all';
  const page = Math.max(1, Math.min(4, Math.floor(options.page ?? 1)));
  const sanitized = sanitizeImageSearchQuery(rawQuery);
  if (sanitized.length < 2) {
    return { images: [], page, hasMore: false, total: 0 };
  }

  const cacheKey = `${kind}:${normalizeLookupKey(sanitized)}`;

  const slicePool = (pool: ImageSearchResult[]): ImageSearchResponse => {
    const start = (page - 1) * IMAGE_SEARCH_PAGE_SIZE;
    const images = pool.slice(start, start + IMAGE_SEARCH_PAGE_SIZE);
    return {
      images,
      page,
      hasMore: start + IMAGE_SEARCH_PAGE_SIZE < pool.length,
      total: pool.length,
    };
  };

  const cached = imageSearchPoolCache.get(cacheKey);
  if (cached) return slicePool(cached);

  const existing = inflightImageSearch.get(cacheKey);
  if (existing) return slicePool(await existing);

  const task = (async (): Promise<ImageSearchResult[]> => {
    const localPackCandidates: RawImageCandidate[] = searchLocalPackImages(sanitized, kind).map(
      (item, idx) => ({
        title: item.title,
        url: item.url,
        source: 'pack',
        rank: idx,
        isLogo: item.isLogo,
      })
    );

    if (process.env.NODE_ENV === 'test' || process.env.DISABLE_WIKI_LOOKUP === '1') {
      const localOnly = rankAndFilterImageCandidates(sanitized, localPackCandidates, kind);
      imageSearchPoolCache.set(cacheKey, localOnly);
      return localOnly;
    }

    const openverseId =
      options.openverseClientId ?? (process.env.OPENVERSE_CLIENT_ID?.trim() || null);
    const openverseSecret =
      options.openverseClientSecret ?? (process.env.OPENVERSE_CLIENT_SECRET?.trim() || null);

    const upstreamCalls: Array<Promise<RawImageCandidate[]>> = [
      fetchWikipediaImageCandidates(sanitized, kind),
      fetchCommonsImageCandidates(sanitized, kind),
    ];

    if (openverseId && openverseSecret) {
      upstreamCalls.push(
        fetchOpenverseImageCandidates(sanitized, kind, openverseId, openverseSecret)
      );
    }

    const settled = await Promise.all(upstreamCalls);
    const allCandidates: RawImageCandidate[] = [...localPackCandidates];
    for (const batch of settled) {
      allCandidates.push(...batch);
    }

    const ranked = rankAndFilterImageCandidates(sanitized, allCandidates, kind);
    // Cache populated pools for 6 hours to conserve upstream Openverse & Wikimedia quota
    imageSearchPoolCache.set(
      cacheKey,
      ranked,
      ranked.length > 0 ? 6 * 60 * 60 * 1000 : 2 * 60 * 1000
    );
    return ranked;
  })();

  inflightImageSearch.set(cacheKey, task);
  try {
    return slicePool(await task);
  } finally {
    inflightImageSearch.delete(cacheKey);
  }
}
