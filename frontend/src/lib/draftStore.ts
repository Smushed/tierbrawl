import type { ImageFitMode, TierConfig, TimerPreset } from '../../../shared/types';

export interface StoredDraftItem {
  localId: string;
  id?: string;
  name: string;
  subtitle?: string;
  imageUrl?: string;
  imageFit?: ImageFitMode;
}

export interface CreateRoomDraft {
  title: string;
  description: string;
  category: string;
  packId: string | null;
  clonedFromCode: string | null;
  timerSeconds: TimerPreset;
  startTimerImmediately: boolean;
  autoRevealWhenAllLocked: boolean;
  autoRevealMinPlayers: number;
  isPublic: boolean;
  tiers: TierConfig[];
  items: StoredDraftItem[];
  updatedAt: number;
}

const DB_NAME = 'tierbrawl_drafts';
const STORE_NAME = 'kv';
const CREATE_DRAFT_KEY = 'create_room_v1';
const CUSTOM_SOLO_KEY = 'custom_solo_v1';
const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

let memoryFallbackDrafts = new Map<string, unknown>();

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(key: string, value: unknown): Promise<void> {
  memoryFallbackDrafts.set(key, value);
  const db = await openDraftDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openDraftDb();
  if (!db) {
    return (memoryFallbackDrafts.get(key) as T | undefined) ?? null;
  }
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as T | undefined) ?? (memoryFallbackDrafts.get(key) as T | undefined) ?? null);
      };
      req.onerror = () => {
        db.close();
        resolve((memoryFallbackDrafts.get(key) as T | undefined) ?? null);
      };
    } catch {
      db.close();
      resolve((memoryFallbackDrafts.get(key) as T | undefined) ?? null);
    }
  });
}

async function idbDelete(key: string): Promise<void> {
  memoryFallbackDrafts.delete(key);
  const db = await openDraftDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function saveCreateDraft(draft: Omit<CreateRoomDraft, 'updatedAt'>): Promise<void> {
  await idbPut(CREATE_DRAFT_KEY, { ...draft, updatedAt: Date.now() } satisfies CreateRoomDraft);
}

export async function loadCreateDraft(): Promise<CreateRoomDraft | null> {
  const raw = await idbGet<CreateRoomDraft>(CREATE_DRAFT_KEY);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return null;
  if (typeof raw.updatedAt === 'number' && Date.now() - raw.updatedAt > DRAFT_MAX_AGE_MS) {
    await idbDelete(CREATE_DRAFT_KEY);
    return null;
  }
  return raw;
}

export async function clearCreateDraft(): Promise<void> {
  await idbDelete(CREATE_DRAFT_KEY);
}

export interface CustomSoloBoardDraft {
  title: string;
  category: string;
  sourcePackId?: string | null;
  tiers: TierConfig[];
  items: StoredDraftItem[];
  updatedAt: number;
}

export async function saveCustomSoloBoard(
  board: Omit<CustomSoloBoardDraft, 'updatedAt'>
): Promise<void> {
  await idbPut(CUSTOM_SOLO_KEY, { ...board, updatedAt: Date.now() } satisfies CustomSoloBoardDraft);
}

export async function loadCustomSoloBoard(): Promise<CustomSoloBoardDraft | null> {
  const raw = await idbGet<CustomSoloBoardDraft>(CUSTOM_SOLO_KEY);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return null;
  return raw;
}

// 24h localStorage cache for resolved Wikimedia URLs (prevents monogram flash on repeat loads)
const WIKI_IMG_CACHE_KEY = 'tb_wiki_img_cache_v1';
const WIKI_IMG_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const WIKI_IMG_CACHE_MAX = 400;

interface WikiCacheEntry {
  url: string;
  ts: number;
}

export function getCachedWikiImages(names: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof window === 'undefined') return out;
  try {
    const raw = window.localStorage.getItem(WIKI_IMG_CACHE_KEY);
    if (!raw) return out;
    const map = JSON.parse(raw) as Record<string, WikiCacheEntry>;
    const now = Date.now();
    for (const name of names) {
      const key = name.trim().toLowerCase();
      const hit = map[key];
      if (hit && typeof hit.url === 'string' && now - hit.ts < WIKI_IMG_CACHE_TTL_MS) {
        out[name] = hit.url;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return out;
}

export function saveCachedWikiImages(entries: Record<string, string | null>): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(WIKI_IMG_CACHE_KEY);
    const map: Record<string, WikiCacheEntry> = raw
      ? (JSON.parse(raw) as Record<string, WikiCacheEntry>)
      : {};
    const now = Date.now();
    let changed = false;
    for (const [name, url] of Object.entries(entries)) {
      if (!url) continue;
      map[name.trim().toLowerCase()] = { url, ts: now };
      changed = true;
    }
    if (!changed) return;
    const keys = Object.keys(map);
    if (keys.length > WIKI_IMG_CACHE_MAX) {
      keys
        .sort((a, b) => (map[a]?.ts ?? 0) - (map[b]?.ts ?? 0))
        .slice(0, keys.length - WIKI_IMG_CACHE_MAX)
        .forEach((k) => delete map[k]);
    }
    window.localStorage.setItem(WIKI_IMG_CACHE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}
