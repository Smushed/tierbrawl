import React, { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeftRight, Globe, Plus, Shuffle, Upload, X, Zap } from 'lucide-react';
import { matchCustomBoardToCatalog } from '../../../shared/consensus';
import {
  MAX_GUEST_ROOM_INLINE_IMAGES,
  MAX_ROOM_INLINE_IMAGES,
} from '../../../shared/imageUrl';
import { getStarterPack, STARTER_PACKS } from '../../../shared/packs';
import { SUGGESTION_CATEGORIES } from '../../../shared/suggestions';
import {
  DEFAULT_TIER_CONFIGS,
  OPTIONAL_TIER_PRESETS,
  PASS_TIER_KEY,
  TIMER_PRESETS,
  type BallotPlacements,
  type ImageFitMode,
  type StarterPack,
  type TierConfig,
  type TierItem,
  type TierKey,
  type TimerPreset,
} from '../../../shared/types';
import { ItemAutocomplete } from '../components/ItemAutocomplete';
import { ShareModal } from '../components/ShareModal';
import { TierBoardRanking } from '../components/TierBoardRanking';
import { TierEditModal } from '../components/TierEditModal';
import '../styles/create.css';

const ImageCropModal = React.lazy(() =>
  import('../components/ImageCropModal').then((m) => ({ default: m.ImageCropModal }))
);
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/authContext';
import {
  clearCreateDraft,
  getCachedWikiImages,
  loadCreateDraft,
  loadCustomSoloBoard,
  saveCachedWikiImages,
  saveCreateDraft,
  saveCustomSoloBoard,
  warmDraftDb,
  type CreateRoomDraft,
  type StoredDraftItem,
} from '../lib/draftStore';
import {
  compressTileImageFile,
  isSupportedImageFile,
  smartTitleFromFilename,
} from '../lib/imageCompression';
import { isEditorialPack, pickRandomPack } from '../lib/packHints';
import { buildCustomSoloPosterInput } from '../lib/posterCanvas';
import { useNativeDialog } from '../lib/useNativeDialog';

type DraftItem = StoredDraftItem;

interface BuilderSnapshot {
  templateValue: string;
  title: string;
  description: string;
  category: string;
  packId: string | null;
  sourcePackId: string | null;
  clonedFromCode: string | null;
  timerSeconds: TimerPreset;
  startTimerImmediately: boolean;
  autoRevealWhenAllLocked: boolean;
  autoRevealMinPlayers: number;
  isPublic: boolean;
  tiers: TierConfig[];
  items: DraftItem[];
  placements: BallotPlacements;
  placementOrder: string[];
  hasUserEdited: boolean;
  loadedFromDraft: boolean;
}

type PendingBoardReplace =
  | { kind: 'pack'; packId: string; packTitle: string }
  | { kind: 'blank' }
  | { kind: 'clear' };

interface BuilderToast {
  text: string;
  undoSnapshot?: BuilderSnapshot;
  durationMs: number;
}

const PENDING_LAUNCH_KEY = 'tb_pending_launch';
const HOST_NAME_STORAGE_KEY = 'tb_host_name';
const CUSTOM_SOLO_PLACEMENTS_KEY = 'tb_custom_solo_placements_v1';

const QUICK_PICK_PACKS = [
  { id: 'fast-food-chains', label: 'Fast Food' },
  { id: 'all-time-movies', label: 'Movies' },
  { id: 'greatest-video-games', label: 'Video Games' },
  { id: 'breakfast-foods', label: 'Breakfast' },
] as const;

const EDITORIAL_PACK_ART_PREFIXES: readonly string[] = STARTER_PACKS.filter(
  (p) => p.artStyle === 'editorial'
).map((p) => `/art/packs/${p.id}/`);

function isEditorialArtUrl(url?: string | null): boolean {
  return Boolean(url && EDITORIAL_PACK_ART_PREFIXES.some((prefix) => url.startsWith(prefix)));
}

function readStoredHostName(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(HOST_NAME_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStoredHostName(value: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (value) {
      window.localStorage.setItem(HOST_NAME_STORAGE_KEY, value);
    } else {
      window.localStorage.removeItem(HOST_NAME_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode failures
  }
}

function formatTimerPreset(seconds: TimerPreset): string {
  if (seconds === 0) return 'Untimed';
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

function splitCsvRow(line: string, delimiter: ',' | '\t'): string[] {
  if (delimiter === '\t') {
    return line.split('\t').map((cell) => cell.trim().replace(/^"(.*)"$/, '$1').trim());
  }
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

const CSV_HEADER_FIRST_COL_RE = /^(name|item|title|contender|entry|label|tier[\s_-]*item)$/i;
const CSV_INDEX_COL_RE = /^(#|id|no\.?|num|rank|index|position)$/i;

function parseSmartListImport(raw: string): { items: string[]; formatLabel: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { items: [], formatLabel: '' };

  const dedupeClean = (candidates: string[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const c of candidates) {
      const cleaned = c.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!cleaned) continue;
      const lower = cleaned.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(cleaned);
    }
    return out;
  };

  // 1. JSON array: ["A", "B"] or [{"name": "A"}, {"title": "B"}]
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const extracted: string[] = [];
        for (const el of parsed) {
          if (typeof el === 'string') {
            extracted.push(el);
          } else if (el && typeof el === 'object') {
            const rec = el as Record<string, unknown>;
            const val = rec.name ?? rec.title ?? rec.label ?? rec.item;
            if (typeof val === 'string') extracted.push(val);
          }
        }
        const items = dedupeClean(extracted);
        if (items.length > 0) return { items, formatLabel: 'JSON array' };
      }
    } catch {
      // Fall through to text parsers
    }
  }

  const rawLines = trimmed
    .split(/[\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // 2. Single-line comma-separated list: "Mario, Zelda, Metroid"
  if (rawLines.length === 1 && rawLines[0]!.includes(',')) {
    const items = dedupeClean(splitCsvRow(rawLines[0]!, ','));
    return { items, formatLabel: 'comma-separated list' };
  }

  // 3. Multi-line TSV / CSV table
  const tabLines = rawLines.filter((l) => l.includes('\t')).length;
  const commaLines = rawLines.filter((l) => splitCsvRow(l, ',').length >= 2).length;
  if (rawLines.length >= 2 && (tabLines >= Math.ceil(rawLines.length * 0.6) || commaLines >= Math.ceil(rawLines.length * 0.6))) {
    const delimiter: ',' | '\t' = tabLines >= commaLines ? '\t' : ',';
    const rows = rawLines.map((l) => splitCsvRow(l, delimiter));
    const firstRow = rows[0] ?? [];
    const firstCol = firstRow[0] ?? '';
    const secondCol = firstRow[1] ?? '';
    let colIdx = 0;
    let startRow = 0;
    if (CSV_INDEX_COL_RE.test(firstCol) && CSV_HEADER_FIRST_COL_RE.test(secondCol)) {
      colIdx = 1;
      startRow = 1;
    } else if (CSV_HEADER_FIRST_COL_RE.test(firstCol)) {
      startRow = 1;
    }
    const items = dedupeClean(rows.slice(startRow).map((r) => r[colIdx] ?? ''));
    return { items, formatLabel: delimiter === '\t' ? 'TSV table' : 'CSV table' };
  }

  // 4. Numbered lists, Markdown bullets / checkboxes, or plain lines
  let numberedCount = 0;
  let bulletCount = 0;
  const cleanedLines = rawLines.map((line) => {
    let s = line;
    if (/^(?:[-*+•▪–—]\s*\[[ xX]\]\s+|[-*+•▪–—]\s+)/.test(s)) {
      bulletCount += 1;
      s = s.replace(/^(?:[-*+•▪–—]\s*\[[ xX]\]\s+|[-*+•▪–—]\s+)/, '');
    } else if (/^(?:#?\d+[.):-]\s+)/.test(s)) {
      numberedCount += 1;
      s = s.replace(/^(?:#?\d+[.):-]\s+)/, '');
    }
    return s;
  });

  const formatLabel =
    bulletCount >= Math.max(1, Math.ceil(rawLines.length * 0.5))
      ? 'Markdown bullets'
      : numberedCount >= Math.max(1, Math.ceil(rawLines.length * 0.5))
        ? 'numbered list'
        : 'plain list';
  return { items: dedupeClean(cleanedLines), formatLabel };
}

function slugItemId(name: string, idx: number): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return `item-${slug || 'entry'}-${idx + 1}`;
}

function areTiersModified(tiers: readonly TierConfig[] | undefined): boolean {
  if (!tiers || tiers.length === 0) return false;
  if (tiers.length !== DEFAULT_TIER_CONFIGS.length) return true;
  return tiers.some((t, idx) => {
    const def = DEFAULT_TIER_CONFIGS[idx];
    return (
      !def ||
      t.key !== def.key ||
      t.label !== def.label ||
      t.subtitle !== def.subtitle ||
      t.color.toUpperCase() !== def.color.toUpperCase()
    );
  });
}

function hasMeaningfulDraftContent(draft: {
  title: string;
  items: readonly StoredDraftItem[];
  tiers?: readonly TierConfig[];
}): boolean {
  return draft.items.length > 0 || draft.title.trim().length > 0 || areTiersModified(draft.tiers);
}

function isUnmodifiedPack(
  pack: StarterPack | undefined,
  items: readonly DraftItem[],
  tiersModified: boolean
): boolean {
  if (!pack || tiersModified || items.length !== pack.items.length) return false;
  return pack.items.every((seed, idx) => {
    const it = items[idx];
    return Boolean(it && it.id === seed.id && it.name.trim() === seed.name);
  });
}

function sanitizeDraftPlacements(
  draft: CreateRoomDraft,
  activeTiers: readonly TierConfig[]
): { placements: BallotPlacements; placementOrder: string[] } {
  const validLocalIds = new Set(draft.items.map((it) => it.localId));
  const validTierKeys = new Set<string>(activeTiers.map((t) => t.key));
  const nextPlacements: BallotPlacements = {};
  if (draft.placements && typeof draft.placements === 'object') {
    for (const [k, v] of Object.entries(draft.placements)) {
      if (validLocalIds.has(k) && (v === PASS_TIER_KEY || validTierKeys.has(v))) {
        nextPlacements[k] = v;
      }
    }
  }
  const nextOrder = Array.isArray(draft.placementOrder)
    ? draft.placementOrder.filter(
        (id) => validLocalIds.has(id) && nextPlacements[id] && nextPlacements[id] !== PASS_TIER_KEY
      )
    : [];
  return { placements: nextPlacements, placementOrder: nextOrder };
}

export function CreateRoomPage() {
  const { isAuthenticated, openAuthModal } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const carryNoteId = useId();

  const [templateValue, setTemplateValue] = useState<string>('custom');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Custom');
  const [packId, setPackId] = useState<string | null>(null);
  const [sourcePackId, setSourcePackId] = useState<string | null>(null);
  const [clonedFromCode, setClonedFromCode] = useState<string | null>(null);
  const [guestHostName, setGuestHostName] = useState<string>(() => readStoredHostName());
  const [timerSeconds, setTimerSeconds] = useState<TimerPreset>(180);
  const [startTimerImmediately, setStartTimerImmediately] = useState(false);
  const [autoRevealWhenAllLocked, setAutoRevealWhenAllLocked] = useState(false);
  const [autoRevealMinPlayers, setAutoRevealMinPlayers] = useState(2);
  const [allowLateJoin, setAllowLateJoin] = useState(true);
  const [isPublic, setIsPublic] = useState(false);
  const [streamerMode, setStreamerMode] = useState(false);
  const [quickBrawl, setQuickBrawl] = useState(false);
  const [tiers, setTiers] = useState<TierConfig[]>(() => structuredClone(DEFAULT_TIER_CONFIGS));
  const [items, setItems] = useState<DraftItem[]>([]);
  const [placements, setPlacements] = useState<BallotPlacements>({});
  const [placementOrder, setPlacementOrder] = useState<string[]>([]);
  const [autoPhotos, setAutoPhotos] = useState(true);
  const [draftReady, setDraftReady] = useState(false);
  const [hasUserEdited, setHasUserEdited] = useState(false);
  const [pendingDraftBanner, setPendingDraftBanner] = useState<CreateRoomDraft | null>(null);
  const [dismissingDraft, setDismissingDraft] = useState(false);

  const hasUserEditedRef = useRef(false);
  const loadedFromDraftRef = useRef(false);
  const pendingSaveRef = useRef(false);

  const markDirty = useCallback(() => {
    hasUserEditedRef.current = true;
    pendingSaveRef.current = true;
    setHasUserEdited(true);
    setPendingDraftBanner(null);
    setTopicPickerOpen(false);
  }, []);

  // Direct-click tier stamp modal state
  const [editingTierKey, setEditingTierKey] = useState<TierKey | null>(null);

  // Builder UI states
  const [topicPickerOpen, setTopicPickerOpen] = useState(false);
  const [pendingReplace, setPendingReplace] = useState<PendingBoardReplace | null>(null);
  const topicToggleRef = useRef<HTMLButtonElement | null>(null);
  const replaceDialogRef = useNativeDialog(Boolean(pendingReplace), () => setPendingReplace(null));
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [editingImageIdx, setEditingImageIdx] = useState<number | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [isDragHovering, setIsDragHovering] = useState(false);
  const dragDepthRef = useRef(0);
  const [submitting, setSubmitting] = useState(false);
  const [publishingTemplate, setPublishingTemplate] = useState(false);
  const [publishedTemplate, setPublishedTemplate] = useState<{
    slug: string;
    title: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<BuilderToast | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastHoverRef = useRef(false);
  const toastFocusRef = useRef(false);
  const autoLaunchTriggeredRef = useRef(false);
  const resolvingEpochRef = useRef(0);
  const autoPhotosRef = useRef(autoPhotos);
  autoPhotosRef.current = autoPhotos;

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }, []);

  const scheduleToastDismiss = useCallback(
    (durationMs: number) => {
      clearToastTimer();
      if (toastHoverRef.current || toastFocusRef.current) return;
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, durationMs);
    },
    [clearToastTimer]
  );

  const dismissToast = useCallback(() => {
    clearToastTimer();
    toastHoverRef.current = false;
    toastFocusRef.current = false;
    setToast(null);
  }, [clearToastTimer]);

  const showToast = useCallback(
    (msg: string, options?: { undoSnapshot?: BuilderSnapshot; durationMs?: number }) => {
      const durationMs = options?.durationMs ?? (options?.undoSnapshot ? 8000 : 2500);
      toastHoverRef.current = false;
      toastFocusRef.current = false;
      setToast({ text: msg, undoSnapshot: options?.undoSnapshot, durationMs });
      scheduleToastDismiss(durationMs);
    },
    [scheduleToastDismiss]
  );

  useEffect(() => {
    const clean = title.trim();
    document.title = clean ? `${clean} — Builder | Tier Brawl` : 'Create a Tier List | Tier Brawl';
  }, [title]);

  useEffect(() => {
    return () => {
      clearToastTimer();
    };
  }, [clearToastTimer]);

  const inlineImageCount = useMemo(
    () => items.filter((it) => Boolean(it.imageUrl?.startsWith('data:image/'))).length,
    [items]
  );

  const tiersModified = useMemo(() => areTiersModified(tiers), [tiers]);

  const placedCount = useMemo(
    () => Object.values(placements).filter((v) => v && v !== PASS_TIER_KEY).length,
    [placements]
  );
  const matchedActivePack = useMemo(
    () => (packId ? getStarterPack(packId) : undefined),
    [packId]
  );
  const canQuickBrawl = useMemo(
    () =>
      Boolean(
        matchedActivePack &&
          matchedActivePack.items.length >= 18 &&
          isUnmodifiedPack(matchedActivePack, items, tiersModified)
      ),
    [items, matchedActivePack, tiersModified]
  );
  const effectiveQuickBrawl = canQuickBrawl && quickBrawl;
  const isUnmodifiedStockPack = useMemo(
    () =>
      Boolean(
        matchedActivePack &&
          isUnmodifiedPack(matchedActivePack, items, tiersModified) &&
          title.trim() === matchedActivePack.title &&
          placedCount === 0
      ),
    [items, matchedActivePack, placedCount, tiersModified, title]
  );
  const hasBoardContent = useMemo(
    () => hasMeaningfulDraftContent({ title, items, tiers }) || placedCount > 0,
    [items, placedCount, tiers, title]
  );
  const hasInvestedWork = hasBoardContent && (hasUserEdited || !isUnmodifiedStockPack);

  const currentBoardSummary = useMemo(() => {
    const label = title.trim() ? `"${title.trim()}"` : 'your current board';
    const parts: string[] = [];
    if (items.length > 0) {
      parts.push(`${items.length} ${items.length === 1 ? 'item' : 'items'}`);
    }
    if (inlineImageCount > 0) {
      parts.push(`${inlineImageCount} uploaded ${inlineImageCount === 1 ? 'photo' : 'photos'}`);
    }
    if (placedCount > 0) {
      parts.push(`${placedCount} ranked`);
    }
    if (tiersModified) {
      parts.push('custom tiers');
    }
    return parts.length > 0 ? `${label} (${parts.join(', ')})` : label;
  }, [inlineImageCount, items.length, placedCount, tiersModified, title]);

  // Stable board items keyed by localId so renaming never breaks placements
  const boardItems = useMemo<TierItem[]>(
    () =>
      items.map((it) => ({
        id: it.localId,
        name: it.name,
        subtitle: it.subtitle,
        imageUrl: it.imageUrl,
        imageFit: it.imageFit,
        hideLabel: it.hideLabel,
      })),
    [items]
  );

  const itemIndexByLocalId = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((it, idx) => map.set(it.localId, idx));
    return map;
  }, [items]);

  // Catalog matching preserves catalog `it.id` when present so Compare vs. Crowd works accurately
  const catalogCheckItems = useMemo<TierItem[]>(
    () =>
      items.map((it) => ({
        id: it.id || it.localId,
        name: it.name,
        subtitle: it.subtitle,
        imageUrl: it.imageUrl,
        imageFit: it.imageFit,
        hideLabel: it.hideLabel,
      })),
    [items]
  );

  const crowdMatchCount = useMemo(() => {
    if (catalogCheckItems.length === 0) return 0;
    return matchCustomBoardToCatalog(catalogCheckItems, STARTER_PACKS, sourcePackId).matched.length;
  }, [catalogCheckItems, sourcePackId]);

  const customPosterInput = useMemo(() => {
    if (boardItems.length === 0) return null;
    const validIds = new Set(boardItems.map((it) => it.id));
    const validPlacements: BallotPlacements = {};
    for (const [k, v] of Object.entries(placements)) {
      if (validIds.has(k)) validPlacements[k] = v;
    }
    const validOrder = placementOrder.filter((id) => validIds.has(id));
    const scoredPosterCount = Object.values(validPlacements).filter(
      (v) => v && v !== PASS_TIER_KEY
    ).length;
    return buildCustomSoloPosterInput({
      title: title.trim() || 'Untitled Tier List',
      tiers,
      items: boardItems,
      placements: validPlacements,
      placementOrder: validOrder,
      packId,
      editorialArt: isEditorialPack(packId),
      subtitle:
        scoredPosterCount > 0
          ? `${scoredPosterCount}/${boardItems.length} Ranked Contenders`
          : `${boardItems.length} Contenders · Custom Tier List`,
      codeOrSlug: packId ?? sourcePackId ?? 'custom',
      sharePath: '/create',
      footerRight: 'tierbrawl.com/create',
    });
  }, [boardItems, packId, placementOrder, placements, sourcePackId, tiers, title]);

  const hydrateMissingPhotos = useCallback((targetItems: DraftItem[]) => {
    const missing = targetItems.filter((it) => !it.imageUrl);
    if (missing.length === 0) return;

    const cached = getCachedWikiImages(missing.map((m) => m.name));
    if (Object.keys(cached).length > 0) {
      setItems((prev) =>
        prev.map((it) => {
          if (it.imageUrl) return it;
          const found = cached[it.name];
          if (!found) return it;
          return {
            ...it,
            imageUrl: found,
            ...(isEditorialArtUrl(found) ? { hideLabel: true } : {}),
          };
        })
      );
    }

    const stillMissing = missing.filter((m) => !cached[m.name]).map((m) => m.name);
    if (stillMissing.length === 0) return;

    const epoch = ++resolvingEpochRef.current;
    void api
      .resolveImages(stillMissing.slice(0, 40))
      .then((res) => {
        saveCachedWikiImages(res.images);
        if (epoch !== resolvingEpochRef.current) return;
        setItems((prev) =>
          prev.map((it) => {
            if (it.imageUrl) return it;
            const found = res.images[it.name];
            if (!found) return it;
            const meta = res.meta?.[it.name];
            const editorial = Boolean(meta?.isEditorial || isEditorialArtUrl(found));
            return {
              ...it,
              imageUrl: found,
              ...(meta?.imageFit ? { imageFit: meta.imageFit } : {}),
              ...(editorial ? { hideLabel: true } : {}),
            };
          })
        );
      })
      .catch(() => {
        // Non-blocking background hydration
      });
  }, []);

  const packsByCategory = useMemo(
    () =>
      SUGGESTION_CATEGORIES.map((cat) => ({
        category: cat,
        packs: STARTER_PACKS.filter((p) => p.category === cat),
      })).filter((g) => g.packs.length > 0),
    []
  );

  const loadPack = useCallback(
    (id: string, options?: { silent?: boolean }) => {
      const pack = getStarterPack(id);
      if (!pack) return;
      const nextItems: DraftItem[] = pack.items.map((it, idx) => ({
        localId: `seed-${idx}-${it.id}`,
        id: it.id,
        name: it.name,
        subtitle: it.subtitle,
        imageUrl: it.imageUrl,
        imageFit: it.imageFit,
      }));
      setTemplateValue(`pack:${pack.id}`);
      setTitle(pack.title);
      setDescription(pack.tagline);
      setCategory(pack.category);
      setPackId(pack.id);
      setSourcePackId(pack.id);
      setClonedFromCode(null);
      setTimerSeconds(pack.defaultTimerSeconds ?? 180);
      setStartTimerImmediately(false);
      setAutoRevealWhenAllLocked(false);
      setAutoRevealMinPlayers(2);
      setAllowLateJoin(true);
      setIsPublic(false);
      setQuickBrawl(false);
      setTiers(structuredClone(DEFAULT_TIER_CONFIGS));
      setItems(nextItems);
      setPlacements({});
      setPlacementOrder([]);
      setEditingImageIdx(null);
      setEditingTierKey(null);
      setPublishedTemplate(null);
      setError(null);
      pendingSaveRef.current = false;
      hasUserEditedRef.current = false;
      loadedFromDraftRef.current = false;
      setHasUserEdited(false);
      if (!options?.silent) {
        showToast(`Loaded ${pack.title}`);
      }
      if (autoPhotosRef.current) {
        hydrateMissingPhotos(nextItems);
      }
    },
    [hydrateMissingPhotos, showToast]
  );

  const loadBlankCanvas = useCallback((initialTitle = '') => {
    setTemplateValue('custom');
    setTitle(initialTitle.trim().slice(0, 90));
    setDescription('');
    setCategory('Custom');
    setPackId(null);
    setSourcePackId(null);
    setClonedFromCode(null);
    setTimerSeconds(180);
    setStartTimerImmediately(false);
    setAutoRevealWhenAllLocked(false);
    setAutoRevealMinPlayers(2);
    setAllowLateJoin(true);
    setIsPublic(false);
    setQuickBrawl(false);
    setTiers(structuredClone(DEFAULT_TIER_CONFIGS));
    setItems([]);
    setPlacements({});
    setPlacementOrder([]);
    setEditingImageIdx(null);
    setEditingTierKey(null);
    setPublishedTemplate(null);
    setError(null);
    pendingSaveRef.current = false;
    hasUserEditedRef.current = false;
    loadedFromDraftRef.current = false;
    setHasUserEdited(false);
  }, []);

  const restoreDraft = useCallback((draft: CreateRoomDraft) => {
    const nextTiers =
      draft.tiers && draft.tiers.length >= 3 && draft.tiers.length <= 8
        ? structuredClone(draft.tiers)
        : structuredClone(DEFAULT_TIER_CONFIGS);
    const { placements: restoredPlacements, placementOrder: restoredOrder } =
      sanitizeDraftPlacements(draft, nextTiers);
    setTitle(draft.title);
    setDescription(draft.description);
    setCategory(draft.category || 'Custom');
    setPackId(draft.packId);
    setSourcePackId(draft.packId);
    setTemplateValue(draft.packId ? `pack:${draft.packId}` : 'custom');
    setClonedFromCode(draft.clonedFromCode);
    setTimerSeconds(draft.timerSeconds);
    setStartTimerImmediately(draft.startTimerImmediately);
    setAutoRevealWhenAllLocked(draft.autoRevealWhenAllLocked);
    setAutoRevealMinPlayers(draft.autoRevealMinPlayers ?? 2);
    setIsPublic(draft.isPublic);
    setQuickBrawl(false);
    setTiers(nextTiers);
    setItems(draft.items);
    setPlacements(restoredPlacements);
    setPlacementOrder(restoredOrder);
    setEditingImageIdx(null);
    setEditingTierKey(null);
    setPublishedTemplate(null);
    setError(null);
    pendingSaveRef.current = false;
    hasUserEditedRef.current = false;
    loadedFromDraftRef.current = true;
    setHasUserEdited(false);
  }, []);

  const latestDraftSnapshotRef = useRef<Omit<CreateRoomDraft, 'updatedAt'>>({
    title,
    description,
    category,
    packId,
    clonedFromCode,
    timerSeconds,
    startTimerImmediately,
    autoRevealWhenAllLocked,
    autoRevealMinPlayers,
    isPublic,
    tiers,
    items,
    placements,
    placementOrder,
  });
  latestDraftSnapshotRef.current = {
    title,
    description,
    category,
    packId,
    clonedFromCode,
    timerSeconds,
    startTimerImmediately,
    autoRevealWhenAllLocked,
    autoRevealMinPlayers,
    isPublic,
    tiers,
    items,
    placements,
    placementOrder,
  };

  const flushPendingDraft = useCallback((): Promise<void> => {
    if (!pendingSaveRef.current || !hasUserEditedRef.current) {
      return Promise.resolve();
    }
    pendingSaveRef.current = false;
    const snapshot = latestDraftSnapshotRef.current;
    if (hasMeaningfulDraftContent(snapshot)) {
      loadedFromDraftRef.current = true;
      return saveCreateDraft(snapshot);
    }
    if (loadedFromDraftRef.current) {
      loadedFromDraftRef.current = false;
      return clearCreateDraft();
    }
    return Promise.resolve();
  }, []);

  const captureBoardSnapshot = useCallback(
    (): BuilderSnapshot => ({
      templateValue,
      title,
      description,
      category,
      packId,
      sourcePackId,
      clonedFromCode,
      timerSeconds,
      startTimerImmediately,
      autoRevealWhenAllLocked,
      autoRevealMinPlayers,
      isPublic,
      tiers: structuredClone(tiers),
      items: items.map((it) => ({ ...it })),
      placements: { ...placements },
      placementOrder: [...placementOrder],
      hasUserEdited: hasUserEditedRef.current,
      loadedFromDraft: loadedFromDraftRef.current,
    }),
    [
      autoRevealMinPlayers,
      autoRevealWhenAllLocked,
      category,
      clonedFromCode,
      description,
      isPublic,
      items,
      packId,
      placementOrder,
      placements,
      sourcePackId,
      startTimerImmediately,
      templateValue,
      tiers,
      timerSeconds,
      title,
    ]
  );

  const restoreBoardSnapshot = useCallback((snap: BuilderSnapshot) => {
    setTemplateValue(snap.templateValue);
    setTitle(snap.title);
    setDescription(snap.description);
    setCategory(snap.category);
    setPackId(snap.packId);
    setSourcePackId(snap.sourcePackId);
    setClonedFromCode(snap.clonedFromCode);
    setTimerSeconds(snap.timerSeconds);
    setStartTimerImmediately(snap.startTimerImmediately);
    setAutoRevealWhenAllLocked(snap.autoRevealWhenAllLocked);
    setAutoRevealMinPlayers(snap.autoRevealMinPlayers);
    setIsPublic(snap.isPublic);
    setTiers(structuredClone(snap.tiers));
    setItems(snap.items.map((it) => ({ ...it })));
    setPlacements({ ...snap.placements });
    setPlacementOrder([...snap.placementOrder]);
    setEditingImageIdx(null);
    setEditingTierKey(null);
    setTopicPickerOpen(false);
    setError(null);
    loadedFromDraftRef.current = snap.loadedFromDraft;
    hasUserEditedRef.current = snap.hasUserEdited;
    pendingSaveRef.current = snap.hasUserEdited;
    setHasUserEdited(snap.hasUserEdited);
  }, []);

  const executeBoardReplace = useCallback(
    (action: PendingBoardReplace, withUndo: boolean) => {
      const snapshot = withUndo ? captureBoardSnapshot() : undefined;
      setTopicPickerOpen(false);
      if (action.kind === 'pack') {
        loadPack(action.packId, { silent: true });
        showToast(
          withUndo ? `Switched to ${action.packTitle}` : `Loaded ${action.packTitle}`,
          withUndo ? { undoSnapshot: snapshot, durationMs: 8000 } : undefined
        );
        return;
      }
      if (action.kind === 'blank') {
        loadBlankCanvas();
        if (withUndo) {
          showToast('Started blank board', { undoSnapshot: snapshot, durationMs: 8000 });
        }
        return;
      }
      const clearedCount = items.length;
      setItems([]);
      setDescription('');
      setPlacements({});
      setPlacementOrder([]);
      setPackId(null);
      setSourcePackId(null);
      setTemplateValue('custom');
      setEditingImageIdx(null);
      setError(null);
      markDirty();
      showToast(`Cleared ${clearedCount} ${clearedCount === 1 ? 'item' : 'items'}`, {
        undoSnapshot: snapshot,
        durationMs: 8000,
      });
    },
    [captureBoardSnapshot, items.length, loadBlankCanvas, loadPack, markDirty, showToast]
  );

  const requestBoardReplace = useCallback(
    (action: PendingBoardReplace) => {
      if (action.kind === 'blank' && !hasBoardContent) return;
      if (
        action.kind === 'pack' &&
        !hasInvestedWork &&
        templateValue === `pack:${action.packId}`
      ) {
        return;
      }
      if (hasInvestedWork) {
        setPendingReplace(action);
        return;
      }
      executeBoardReplace(action, action.kind === 'clear');
    },
    [executeBoardReplace, hasBoardContent, hasInvestedWork, templateValue]
  );

  const handleUnifiedTemplateChange = (value: string) => {
    if (value === 'custom') {
      requestBoardReplace({ kind: 'blank' });
      return;
    }
    if (value.startsWith('pack:')) {
      const targetId = value.slice(5);
      const pack = getStarterPack(targetId);
      if (pack) {
        requestBoardReplace({ kind: 'pack', packId: pack.id, packTitle: pack.title });
      }
    }
  };

  // Load initial draft, custom blank canvas, pack (?pack / ?suggestion), ?resume=1 handoff, or cloned room
  useEffect(() => {
    let cancelled = false;
    const paramPack = searchParams.get('pack') || searchParams.get('suggestion');
    const paramClone = searchParams.get('clone');
    const paramCustom = searchParams.get('custom');
    const paramResume = searchParams.get('resume');
    const paramTitle = searchParams.get('title') || '';
    const hasPendingLaunch =
      typeof window !== 'undefined' && window.sessionStorage.getItem(PENDING_LAUNCH_KEY) === '1';

    // Flush any pending dirty edits synchronously before switching query modes on /create
    const pendingFlush = flushPendingDraft();
    warmDraftDb();

    setDraftReady(false);
    pendingSaveRef.current = false;
    hasUserEditedRef.current = false;
    loadedFromDraftRef.current = false;
    setHasUserEdited(false);
    setPendingDraftBanner(null);
    setTopicPickerOpen(false);
    setPendingReplace(null);

    if (!hasPendingLaunch && paramResume !== '1' && !paramClone) {
      if (paramCustom === '1') {
        loadBlankCanvas(paramTitle);
        setDraftReady(true);
        return;
      }

      if (paramPack && getStarterPack(paramPack)) {
        loadPack(paramPack, { silent: true });
        setDraftReady(true);
        return;
      }

      // Cold /create visit (no query params): open clean immediately and check for unsaved draft asynchronously
      loadBlankCanvas();
    }

    async function init() {
      await pendingFlush;
      if (cancelled) return;

      if (hasPendingLaunch) {
        const draft = await loadCreateDraft();
        if (cancelled) return;
        if (draft) {
          restoreDraft(draft);
          setDraftReady(true);
          return;
        }
      }

      if (paramResume === '1') {
        const draft = await loadCreateDraft();
        if (cancelled) return;
        if (draft && hasMeaningfulDraftContent(draft)) {
          restoreDraft(draft);
          setDraftReady(true);
          return;
        }
        loadBlankCanvas();
        setDraftReady(true);
        return;
      }

      if (paramClone) {
        try {
          const { room } = await api.getRoom(paramClone, false);
          if (cancelled) return;
          setTitle(room.title);
          setDescription(room.description);
          setCategory(room.category || 'Custom');
          setPackId(room.packId);
          setSourcePackId(room.packId);
          setTemplateValue(room.packId ? `pack:${room.packId}` : 'custom');
          setClonedFromCode(room.code);
          setTiers(structuredClone(room.tiers));
          setTimerSeconds(
            (TIMER_PRESETS.includes(room.timerSeconds as TimerPreset)
              ? room.timerSeconds
              : 0) as TimerPreset
          );
          setStartTimerImmediately(false);
          setAutoRevealWhenAllLocked(false);
          setAutoRevealMinPlayers(2);
          setAllowLateJoin(room.allowLateJoin ?? true);
          setIsPublic(room.isPublic);
          setQuickBrawl(false);
          setItems(
            room.items.map((it, idx) => ({
              localId: `clone-${idx}-${it.id}`,
              id: it.id,
              name: it.name,
              subtitle: it.subtitle,
              imageUrl: it.imageUrl,
              imageFit: it.imageFit,
              hideLabel: it.hideLabel,
            }))
          );
          setPlacements({});
          setPlacementOrder([]);
          setEditingImageIdx(null);
          setEditingTierKey(null);
          pendingSaveRef.current = false;
          hasUserEditedRef.current = false;
          loadedFromDraftRef.current = false;
          setHasUserEdited(false);
        } catch {
          if (!cancelled) loadBlankCanvas();
        }
        if (!cancelled) setDraftReady(true);
        return;
      }

      if (paramCustom === '1') {
        loadBlankCanvas(paramTitle);
        setDraftReady(true);
        return;
      }

      if (paramPack && getStarterPack(paramPack)) {
        loadPack(paramPack, { silent: true });
        setDraftReady(true);
        return;
      }

      const savedDraft = await loadCreateDraft();
      if (cancelled) return;
      if (!hasUserEditedRef.current && savedDraft && hasMeaningfulDraftContent(savedDraft)) {
        setPendingDraftBanner(savedDraft);
      }
      setDraftReady(true);
    }

    void init();
    return () => {
      cancelled = true;
    };
  }, [flushPendingDraft, loadBlankCanvas, loadPack, restoreDraft, searchParams]);

  // Debounced auto-save draft (gated strictly behind explicit real user edits)
  useEffect(() => {
    if (!draftReady || !hasUserEdited) return;
    pendingSaveRef.current = true;
    const timer = window.setTimeout(() => {
      void flushPendingDraft();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    allowLateJoin,
    autoRevealMinPlayers,
    autoRevealWhenAllLocked,
    category,
    clonedFromCode,
    description,
    draftReady,
    flushPendingDraft,
    hasUserEdited,
    isPublic,
    items,
    packId,
    placementOrder,
    placements,
    startTimerImmediately,
    tiers,
    timerSeconds,
    title,
  ]);

  // Flush pending dirty draft immediately on unmount or pagehide so rapid navigation never drops edits
  useEffect(() => {
    const onPageHide = () => {
      void flushPendingDraft();
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      void flushPendingDraft();
    };
  }, [flushPendingDraft]);

  const existingNames = useMemo(
    () => new Set(items.map((it) => it.name.trim().toLowerCase())),
    [items]
  );

  const smartImportPreview = useMemo(() => {
    if (!bulkText.trim()) return null;
    const { items: parsed, formatLabel } = parseSmartListImport(bulkText);
    const fresh = parsed.filter((name) => !existingNames.has(name.toLowerCase()));
    const dupes = parsed.length - fresh.length;
    const slotsLeft = Math.max(0, 40 - items.length);
    return {
      formatLabel,
      totalParsed: parsed.length,
      newItems: fresh.slice(0, slotsLeft),
      dupes,
      capped: fresh.length > slotsLeft,
    };
  }, [bulkText, existingNames, items.length]);

  const removeItemByLocalId = useCallback(
    (localId: string) => {
      setItems((prev) => prev.filter((it) => it.localId !== localId));
      setPlacements((prev) => {
        if (!(localId in prev)) return prev;
        const next = { ...prev };
        delete next[localId];
        return next;
      });
      setPlacementOrder((prev) =>
        prev.includes(localId) ? prev.filter((id) => id !== localId) : prev
      );
      setPackId(null);
      setTemplateValue('custom');
      setEditingImageIdx(null);
      markDirty();
    },
    [markDirty]
  );

  // Batch multi-file image compression & ingest (drag-drop, file picker, or clipboard paste)
  const ingestImageFiles = useCallback(
    async (rawFiles: File[]) => {
      const validFiles = rawFiles.filter(isSupportedImageFile);
      if (validFiles.length === 0) {
        setError('Drop or select PNG, JPG, WebP, or GIF image files (SVG blocked).');
        return;
      }

      // Allow up to 40 photos locally for Solo / PNG export regardless of auth state
      const slotsRemaining = Math.max(0, 40 - items.length);
      if (slotsRemaining === 0) {
        setError('Maximum 40 items per board reached.');
        return;
      }

      const toProcess = validFiles.slice(0, slotsRemaining);
      const expectedTotalInline = Math.min(
        MAX_ROOM_INLINE_IMAGES,
        inlineImageCount + toProcess.length
      );

      setError(null);
      setBatchProgress({ done: 0, total: toProcess.length });

      const added: DraftItem[] = [];
      const takenNames = new Set(items.map((i) => i.name.trim().toLowerCase()));
      let skipped = 0;

      for (let i = 0; i < toProcess.length; i += 1) {
        const file = toProcess[i]!;
        const nextIdx = items.length + added.length + 1;
        try {
          const compressed = await compressTileImageFile(file, {
            fit: 'cover',
            expectedInlineCount: expectedTotalInline,
            isAuthenticated,
          });
          let baseName = file.name
            ? smartTitleFromFilename(file.name, nextIdx)
            : `Photo ${nextIdx}`;
          if (!baseName) baseName = `Photo ${nextIdx}`;
          let finalName = baseName;
          let suffix = 2;
          while (takenNames.has(finalName.toLowerCase())) {
            finalName = `${baseName} ${suffix}`;
            suffix += 1;
          }
          takenNames.add(finalName.toLowerCase());
          added.push({
            localId: `img-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            name: finalName,
            imageUrl: compressed.dataUrl,
            imageFit: compressed.fit,
            hideLabel: true,
          });
        } catch {
          skipped += 1;
        }
        setBatchProgress({ done: i + 1, total: toProcess.length });
      }

      setBatchProgress(null);

      if (added.length > 0) {
        setItems((prev) => [...prev, ...added].slice(0, 40));
        setPackId(null);
        setTemplateValue('custom');
        markDirty();
        showToast(
          skipped > 0
            ? `Added ${added.length} ${added.length === 1 ? 'photo' : 'photos'} (${skipped} skipped)`
            : `Added ${added.length} ${added.length === 1 ? 'photo' : 'photos'}`
        );
      } else if (skipped > 0) {
        setError('Could not process the dropped images. Use PNG, JPG, WebP, or GIF.');
      }
    },
    [inlineImageCount, isAuthenticated, items, markDirty, showToast]
  );

  // Silent global clipboard paste handler (images OR multi-line text list outside inputs)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (
        editingImageIdx !== null ||
        editingTierKey !== null ||
        shareOpen ||
        pendingReplace !== null
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      const isFormField =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      const dt = e.clipboardData;
      if (!dt) return;

      const imageFiles: File[] = [];
      for (const item of Array.from(dt.items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }

      if (imageFiles.length > 0) {
        e.preventDefault();
        void ingestImageFiles(imageFiles);
        return;
      }

      if (!isFormField) {
        const pastedText = dt.getData('text/plain');
        if (pastedText && /[\n\r]/.test(pastedText)) {
          const lines = pastedText
            .split(/[\n\r]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (lines.length >= 2) {
            e.preventDefault();
            const existing = new Set(items.map((i) => i.name.toLowerCase()));
            const added: DraftItem[] = [];
            for (const line of lines) {
              if (items.length + added.length >= 40) break;
              const lower = line.toLowerCase();
              if (existing.has(lower)) continue;
              existing.add(lower);
              added.push({
                localId: `paste-${Date.now()}-${added.length}`,
                name: line.slice(0, 80),
              });
            }
            if (added.length > 0) {
              const next = [...items, ...added];
              setItems(next);
              setPackId(null);
              setTemplateValue('custom');
              markDirty();
              showToast(`Pasted ${added.length} contenders`);
              if (autoPhotosRef.current) hydrateMissingPhotos(next);
            }
          }
        }
      }
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [
    editingImageIdx,
    editingTierKey,
    hydrateMissingPhotos,
    ingestImageFiles,
    items,
    markDirty,
    pendingReplace,
    shareOpen,
    showToast,
  ]);

  // Whole-page OS file drag-and-drop overlay handlers (does not conflict with @dnd-kit pointer events)
  const handlePageDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragHovering(true);
  };

  const handlePageDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handlePageDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragHovering(false);
    }
  };

  const handlePageDrop = (e: React.DragEvent) => {
    dragDepthRef.current = 0;
    setIsDragHovering(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    e.preventDefault();
    void ingestImageFiles(files);
  };

  const handleAddItem = (entry: {
    name: string;
    subtitle?: string;
    imageUrl?: string;
    imageFit?: ImageFitMode;
  }) => {
    const clean = entry.name.trim();
    if (!clean) return;
    if (items.length >= 40) {
      setError('Maximum 40 items per board.');
      return;
    }
    if (existingNames.has(clean.toLowerCase())) {
      setError(`"${clean}" is already on this board.`);
      return;
    }
    setError(null);
    setPackId(null);
    setTemplateValue('custom');
    const newItem: DraftItem = {
      localId: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: clean,
      subtitle: entry.subtitle,
      imageUrl: entry.imageUrl,
      imageFit: entry.imageFit,
      ...(isEditorialArtUrl(entry.imageUrl) ? { hideLabel: true } : {}),
    };
    const next = [...items, newItem];
    setItems(next);
    markDirty();
    if (autoPhotosRef.current && !entry.imageUrl) {
      hydrateMissingPhotos([newItem]);
    }
  };

  const handleBulkImport = () => {
    const { items: parsed } = parseSmartListImport(bulkText);
    if (parsed.length === 0) return;

    const existing = new Set(items.map((i) => i.name.toLowerCase()));
    const added: DraftItem[] = [];
    for (const entryName of parsed) {
      if (items.length + added.length >= 40) break;
      const lower = entryName.toLowerCase();
      if (existing.has(lower)) continue;
      existing.add(lower);
      added.push({
        localId: `bulk-${Date.now()}-${added.length}`,
        name: entryName.slice(0, 80),
      });
    }
    if (added.length > 0) {
      const next = [...items, ...added];
      setItems(next);
      setPackId(null);
      setTemplateValue('custom');
      setBulkText('');
      setShowBulkPaste(false);
      markDirty();
      showToast(`Imported ${added.length} contenders`);
      if (autoPhotosRef.current) {
        hydrateMissingPhotos(next);
      }
    }
  };

  const handlePublishTemplate = async () => {
    setError(null);
    if (items.length < 4) {
      setError('Add at least 4 contenders to publish a community template.');
      return;
    }
    if (!isAuthenticated) {
      openAuthModal('Sign in free to publish your tier list as a shareable community template.');
      return;
    }
    setPublishingTemplate(true);
    setPublishedTemplate(null);
    try {
      const trimmedTitle = title.trim();
      const safeTitle = trimmedTitle.length >= 2 ? trimmedTitle : 'Untitled Tier List';
      const seenIds = new Set<string>();
      const payloadItems = items.map((it, idx) => {
        const cleanName = it.name.trim() || 'Item';
        let resolvedId = (it.id?.trim() || slugItemId(cleanName, idx)).slice(0, 80);
        let suffix = 2;
        while (seenIds.has(resolvedId)) {
          const tag = `-${suffix}`;
          resolvedId = `${resolvedId.slice(0, 80 - tag.length)}${tag}`;
          suffix += 1;
        }
        seenIds.add(resolvedId);
        return {
          id: resolvedId,
          name: cleanName,
          ...(it.subtitle ? { subtitle: it.subtitle } : {}),
          ...(it.imageUrl ? { imageUrl: it.imageUrl } : {}),
          ...(it.imageFit ? { imageFit: it.imageFit } : {}),
          ...(it.hideLabel ? { hideLabel: true } : {}),
        };
      });

      const res = await api.createTemplate({
        title: safeTitle,
        description: description.trim(),
        category: category.trim() || 'Custom',
        tiers,
        items: payloadItems,
      });
      setPublishedTemplate({ slug: res.template.slug, title: res.template.title });
      showToast(`Published template: ${res.template.title}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        openAuthModal(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Could not publish community template.');
      }
    } finally {
      setPublishingTemplate(false);
    }
  };

  const handleSurpriseTopic = () => {
    const pick = pickRandomPack(STARTER_PACKS, sourcePackId);
    if (pick) {
      requestBoardReplace({ kind: 'pack', packId: pick.id, packTitle: pick.title });
    }
  };

  const launchRoomNow = useCallback(async () => {
    setError(null);
    if (items.length < 4) {
      setError('Add at least 4 contenders to launch a room.');
      return;
    }

    const clampedMinPlayers = Math.max(2, Math.min(20, Math.round(autoRevealMinPlayers || 2)));

    // Check guest inline upload cap before round-trip so draft saves cleanly & prompts sign-in
    if (!isAuthenticated && inlineImageCount > MAX_GUEST_ROOM_INLINE_IMAGES) {
      await saveCreateDraft({
        title,
        description,
        category,
        packId,
        clonedFromCode,
        timerSeconds,
        startTimerImmediately,
        autoRevealWhenAllLocked,
        autoRevealMinPlayers: clampedMinPlayers,
        isPublic,
        tiers,
        items,
        placements,
        placementOrder,
      });
      window.sessionStorage.setItem(PENDING_LAUNCH_KEY, '1');
      openAuthModal(
        `Your ${items.length} contenders (${inlineImageCount} uploaded photos) are saved. Sign in free to host rooms with up to ${MAX_ROOM_INLINE_IMAGES} uploaded photos.`
      );
      return;
    }

    const cleanGuestName = guestHostName.trim();
    if (!isAuthenticated) {
      writeStoredHostName(cleanGuestName);
    }

    setSubmitting(true);
    try {
      const seenItemIds = new Set<string>();
      const localToPayloadId = new Map<string, string>();
      const payloadItems: Array<
        Pick<TierItem, 'name' | 'subtitle' | 'imageUrl' | 'imageFit' | 'hideLabel'> & {
          id?: string;
        }
      > = items.map((it, idx) => {
        const cleanName = it.name.trim() || 'Item';
        let resolvedId = (it.id?.trim() || slugItemId(cleanName, idx)).slice(0, 80);
        let suffix = 2;
        while (seenItemIds.has(resolvedId)) {
          const tag = `-${suffix}`;
          resolvedId = `${resolvedId.slice(0, 80 - tag.length)}${tag}`;
          suffix += 1;
        }
        seenItemIds.add(resolvedId);
        localToPayloadId.set(it.localId, resolvedId);
        return {
          id: resolvedId,
          name: cleanName,
          ...(it.subtitle ? { subtitle: it.subtitle } : {}),
          ...(it.imageUrl ? { imageUrl: it.imageUrl } : {}),
          ...(it.imageFit ? { imageFit: it.imageFit } : {}),
          ...(it.hideLabel ? { hideLabel: true } : {}),
        };
      });

      const hostPlacements: BallotPlacements = {};
      for (const [localId, tier] of Object.entries(placements)) {
        const mappedId = localToPayloadId.get(localId);
        if (mappedId) hostPlacements[mappedId] = tier;
      }
      const hostPlacementOrder = placementOrder
        .map((localId) => localToPayloadId.get(localId))
        .filter((id): id is string => Boolean(id && hostPlacements[id] && hostPlacements[id] !== PASS_TIER_KEY));

      const resolvedPack = sourcePackId ? getStarterPack(sourcePackId) : undefined;
      const effectivePackId =
        sourcePackId && isUnmodifiedPack(resolvedPack, items, tiersModified)
          ? sourcePackId
          : null;
      const useQuickBrawl = Boolean(
        effectivePackId && resolvedPack && resolvedPack.items.length >= 18 && quickBrawl
      );

      const trimmedTitle = title.trim();
      const safeTitle = trimmedTitle.length >= 2 ? trimmedTitle : 'Untitled Tier List';

      const { room } = await api.createRoom({
        title: safeTitle,
        description: description.trim(),
        category: category.trim() || 'Custom',
        packId: effectivePackId,
        ...(useQuickBrawl ? { quickBrawl: true } : {}),
        isPublic: isAuthenticated ? isPublic : false,
        allowLateJoin,
        ...(streamerMode ? { streamerMode: true } : {}),
        hostDisplayName: isAuthenticated ? undefined : cleanGuestName || undefined,
        timerSeconds,
        startTimerImmediately,
        autoRevealWhenAllLocked,
        autoRevealMinPlayers: clampedMinPlayers,
        tiers,
        items: payloadItems,
        ...(!useQuickBrawl && Object.keys(hostPlacements).length > 0
          ? {
              hostPlacements,
              ...(hostPlacementOrder.length > 0 ? { hostPlacementOrder } : {}),
            }
          : {}),
        clonedFromCode,
      });

      window.sessionStorage.removeItem(PENDING_LAUNCH_KEY);
      const shouldClearDraft = hasUserEditedRef.current || loadedFromDraftRef.current;
      pendingSaveRef.current = false;
      hasUserEditedRef.current = false;
      loadedFromDraftRef.current = false;
      setHasUserEdited(false);
      if (shouldClearDraft) {
        await clearCreateDraft();
      }
      navigate(`/r/${room.code}`, streamerMode ? { state: { streamerMode: true } } : undefined);
    } catch (err) {
      window.sessionStorage.removeItem(PENDING_LAUNCH_KEY);
      if (err instanceof ApiError && err.status === 401) {
        await saveCreateDraft({
          title,
          description,
          category,
          packId,
          clonedFromCode,
          timerSeconds,
          startTimerImmediately,
          autoRevealWhenAllLocked,
          autoRevealMinPlayers: clampedMinPlayers,
          isPublic,
          tiers,
          items,
          placements,
          placementOrder,
        });
        window.sessionStorage.setItem(PENDING_LAUNCH_KEY, '1');
        openAuthModal(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Could not create room.');
      }
    } finally {
      setSubmitting(false);
    }
  }, [
    allowLateJoin,
    autoRevealMinPlayers,
    autoRevealWhenAllLocked,
    category,
    clonedFromCode,
    description,
    guestHostName,
    inlineImageCount,
    isAuthenticated,
    isPublic,
    items,
    navigate,
    openAuthModal,
    packId,
    placementOrder,
    placements,
    quickBrawl,
    sourcePackId,
    startTimerImmediately,
    streamerMode,
    tiers,
    tiersModified,
    timerSeconds,
    title,
  ]);

  // 1-Click Post-Auth Auto-Launch across Google popup & Discord full-page redirect
  useEffect(() => {
    if (!draftReady || !isAuthenticated || submitting || autoLaunchTriggeredRef.current) return;
    const pending =
      typeof window !== 'undefined' && window.sessionStorage.getItem(PENDING_LAUNCH_KEY) === '1';
    if (!pending || items.length < 4) return;
    autoLaunchTriggeredRef.current = true;
    window.sessionStorage.removeItem(PENDING_LAUNCH_KEY);
    void launchRoomNow();
  }, [draftReady, isAuthenticated, items.length, launchRoomNow, submitting]);

  const handleCompareVsCrowd = async () => {
    setError(null);
    if (items.length < 4) {
      setError('Add at least 4 contenders to compare against the crowd.');
      return;
    }

    const matchedPack = sourcePackId ? getStarterPack(sourcePackId) : undefined;
    if (matchedPack && isUnmodifiedPack(matchedPack, items, tiersModified)) {
      // Carry current placements/order into /solo/:slug via its localStorage draft key
      const mappedPlacements: BallotPlacements = {};
      const localToPackId = new Map<string, string>();
      for (const it of items) {
        if (it.id) {
          localToPackId.set(it.localId, it.id);
          const tier = placements[it.localId];
          if (tier) mappedPlacements[it.id] = tier;
        }
      }
      const mappedOrder = placementOrder
        .map((lid) => localToPackId.get(lid))
        .filter((id): id is string => Boolean(id));
      if (Object.keys(mappedPlacements).length > 0) {
        try {
          window.localStorage.setItem(
            `tb_solo_draft_${matchedPack.id}`,
            JSON.stringify({ placements: mappedPlacements, order: mappedOrder })
          );
        } catch {
          // Ignore storage quota errors
        }
      }
      navigate(`/solo/${matchedPack.slug}`);
      return;
    }

    await saveCustomSoloBoard({
      title: title.trim() || 'Untitled Tier List',
      category: category.trim() || 'Custom',
      sourcePackId,
      tiers,
      items,
    });

    // Map localId placements/order onto CustomSoloPage's item IDs (`it.id || it.localId || custom-N`)
    const saved = await loadCustomSoloBoard();
    if (saved) {
      const localToSoloId = new Map<string, string>();
      const mappedPlacements: BallotPlacements = {};
      items.forEach((it, idx) => {
        const soloId = it.id || it.localId || `custom-${idx + 1}`;
        localToSoloId.set(it.localId, soloId);
        const tier = placements[it.localId];
        if (tier) mappedPlacements[soloId] = tier;
      });
      const mappedOrder = placementOrder
        .map((lid) => localToSoloId.get(lid))
        .filter((id): id is string => Boolean(id));
      if (Object.keys(mappedPlacements).length > 0) {
        try {
          window.localStorage.setItem(
            CUSTOM_SOLO_PLACEMENTS_KEY,
            JSON.stringify({
              updatedAt: saved.updatedAt,
              placements: mappedPlacements,
              order: mappedOrder,
            })
          );
        } catch {
          // Ignore storage quota errors
        }
      }
    }

    navigate('/solo/custom');
  };

  const existingTierKeys = useMemo(() => tiers.map((t) => t.key), [tiers]);

  const handleAddTier = useCallback(
    (tier: TierConfig, position: 'top' | 'bottom') => {
      setTiers((prev) => {
        if (prev.length >= 8 || prev.some((t) => t.key === tier.key)) return prev;
        if (position === 'top') {
          return [{ ...tier }, ...prev];
        }
        const fIdx = prev.findIndex((t) => t.key === 'F');
        if (tier.key === 'E' && fIdx >= 0) {
          return [...prev.slice(0, fIdx), { ...tier }, ...prev.slice(fIdx)];
        }
        return [...prev, { ...tier }];
      });
      setQuickBrawl(false);
      markDirty();
    },
    [markDirty]
  );

  const handleRemoveTier = useCallback(
    (tierKey: TierKey) => {
      if (tiers.length <= 3) return;
      const removedIds = new Set(
        Object.entries(placements)
          .filter(([, val]) => val === tierKey)
          .map(([id]) => id)
      );
      setTiers((prev) => (prev.length <= 3 ? prev : prev.filter((t) => t.key !== tierKey)));
      if (removedIds.size > 0) {
        setPlacements((prev) => {
          const next: BallotPlacements = {};
          for (const [id, val] of Object.entries(prev)) {
            if (val !== tierKey) next[id] = val;
          }
          return next;
        });
        setPlacementOrder((prev) => prev.filter((id) => !removedIds.has(id)));
      }
      setEditingTierKey((prev) => (prev === tierKey ? null : prev));
      setQuickBrawl(false);
      markDirty();
    },
    [markDirty, placements, tiers.length]
  );

  const editingItem = editingImageIdx !== null ? (items[editingImageIdx] ?? null) : null;
  const activeTierObj = editingTierKey
    ? (tiers.find((t) => t.key === editingTierKey) ?? null)
    : null;
  const activeTierIdx = editingTierKey ? tiers.findIndex((t) => t.key === editingTierKey) : -1;
  const timerLabel = formatTimerPreset(timerSeconds);

  const tierManageBar = (
    <div className="tier-manage-bar" role="group" aria-label="Customize board tiers" data-tier-manage-bar>
      <span className="tier-manage-label">Tiers ({tiers.length}/8)</span>
      {tiers.length < 8 && !existingTierKeys.includes('SP') && (
        <button
          type="button"
          className="btn btn-secondary btn-xs"
          onClick={() => handleAddTier(OPTIONAL_TIER_PRESETS.SP, 'top')}
          data-add-tier-sp
        >
          <Plus size={12} aria-hidden="true" />
          <span>Add S+ (GOAT)</span>
        </button>
      )}
      {tiers.length < 8 && !existingTierKeys.includes('E') && (
        <button
          type="button"
          className="btn btn-secondary btn-xs"
          onClick={() => handleAddTier(OPTIONAL_TIER_PRESETS.E, 'bottom')}
          data-add-tier-e
        >
          <Plus size={12} aria-hidden="true" />
          <span>Add E (Meh)</span>
        </button>
      )}
      <span className="mono-dim">Click any tier stamp to rename, recolor, or remove</span>
    </div>
  );

  const showExpandedTopicBar = !hasInvestedWork || topicPickerOpen;

  const topicBar = (
    <div
      className={`builder-topic-bar ${showExpandedTopicBar ? 'is-expanded' : 'is-collapsed'}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && hasInvestedWork && topicPickerOpen && !pendingReplace) {
          e.stopPropagation();
          setTopicPickerOpen(false);
          window.requestAnimationFrame(() => topicToggleRef.current?.focus());
        }
      }}
    >
      {showExpandedTopicBar ? (
        <div
          className="builder-template-strip"
          role="group"
          aria-label={hasInvestedWork ? 'Switch topic' : 'Starter templates'}
        >
          <span className="builder-topic-label">
            {hasInvestedWork ? 'Switch topic' : 'Start from'}
          </span>

          <button
            type="button"
            className={`builder-template-btn ${
              templateValue === 'custom' && items.length === 0 ? 'is-active' : ''
            }`}
            aria-pressed={templateValue === 'custom' && items.length === 0}
            onClick={() => requestBoardReplace({ kind: 'blank' })}
          >
            {items.length > 0 ? 'Start Blank' : 'Blank'}
          </button>

          {QUICK_PICK_PACKS.map((qp) => {
            const active = !hasInvestedWork && templateValue === `pack:${qp.id}`;
            return (
              <button
                key={qp.id}
                type="button"
                className={`builder-template-btn ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                onClick={() => {
                  const pack = getStarterPack(qp.id);
                  requestBoardReplace({
                    kind: 'pack',
                    packId: qp.id,
                    packTitle: pack?.title ?? qp.label,
                  });
                }}
              >
                {qp.label}
              </button>
            );
          })}

          <select
            className="builder-pack-select"
            aria-label="Choose a starter pack"
            value={!hasInvestedWork && templateValue.startsWith('pack:') ? templateValue : ''}
            onChange={(e) => {
              if (e.target.value) handleUnifiedTemplateChange(e.target.value);
            }}
          >
            <option value="" disabled>
              All {STARTER_PACKS.length} Packs
            </option>
            {packsByCategory.map((group) => (
              <optgroup key={group.category} label={group.category}>
                {group.packs.map((p) => (
                  <option key={p.id} value={`pack:${p.id}`}>
                    {p.title} ({p.items.length})
                  </option>
                ))}
              </optgroup>
            ))}
          </select>

          <button
            type="button"
            className="btn btn-ghost btn-icon builder-shuffle-btn"
            title="Random pack"
            aria-label="Random pack"
            onClick={handleSurpriseTopic}
          >
            <Shuffle size={15} aria-hidden="true" />
          </button>

          {hasInvestedWork && (
            <button
              type="button"
              className="btn btn-ghost btn-icon builder-topic-close"
              aria-label="Hide topic switcher"
              title="Close"
              onClick={() => {
                setTopicPickerOpen(false);
                window.requestAnimationFrame(() => topicToggleRef.current?.focus());
              }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <button
          ref={topicToggleRef}
          type="button"
          className="builder-topic-toggle"
          aria-expanded={false}
          onClick={() => setTopicPickerOpen(true)}
        >
          <ArrowLeftRight size={13} aria-hidden="true" />
          <span>Switch topic</span>
        </button>
      )}
    </div>
  );

  const openEditorForLocalId = useCallback(
    (localId: string) => {
      const idx = itemIndexByLocalId.get(localId);
      if (idx !== undefined) {
        setEditingImageIdx(idx);
      }
    },
    [itemIndexByLocalId]
  );

  const ingestZone = (
    <div className="builder-ingest-zone">
      <label className={`builder-drop-box ${items.length === 0 ? 'is-empty-canvas' : ''}`}>
        <Upload size={16} aria-hidden="true" />
        <span>
          {batchProgress
            ? `Adding photos (${batchProgress.done}/${batchProgress.total})…`
            : 'Drop images here or Choose Files'}
        </span>
        <input
          type="file"
          multiple
          accept="image/*"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) void ingestImageFiles(files);
            e.target.value = '';
          }}
          className="sr-only"
        />
      </label>

      <div className="builder-add-row">
        <ItemAutocomplete
          onSelect={handleAddItem}
          existingNames={existingNames}
          placeholder="Add contender…"
        />
        <button
          type="button"
          className={`btn btn-sm ${showBulkPaste ? 'btn-secondary' : 'btn-ghost'}`}
          aria-expanded={showBulkPaste}
          onClick={() => setShowBulkPaste((v) => !v)}
        >
          Paste List
        </button>
        {items.length > 0 && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => requestBoardReplace({ kind: 'clear' })}
          >
            Clear
          </button>
        )}
      </div>

      {showBulkPaste && (
        <div className="bulk-paste-box">
          <label className="field">
            <span>Paste lines, numbered list, Markdown bullets, CSV/TSV, or JSON array</span>
            <textarea
              rows={4}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={'1. Mario Kart\n2. Zelda\n- Super Smash Bros.\n["Metroid", "Kirby"]'}
              data-smart-import-textarea
            />
          </label>
          {smartImportPreview && (
            <p className="smart-import-hint" role="status" aria-live="polite" data-smart-import-hint>
              {smartImportPreview.newItems.length > 0
                ? `Detected ${smartImportPreview.newItems.length} new ${
                    smartImportPreview.newItems.length === 1 ? 'contender' : 'contenders'
                  } (${smartImportPreview.formatLabel})${
                    smartImportPreview.dupes > 0
                      ? ` · ${smartImportPreview.dupes} duplicate${smartImportPreview.dupes === 1 ? '' : 's'} skipped`
                      : ''
                  }${smartImportPreview.capped ? ' · capped at 40' : ''}`
                : smartImportPreview.totalParsed > 0
                  ? 'All detected items are already on this board.'
                  : 'No contenders detected yet.'}
            </p>
          )}
          <div className="bulk-paste-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!smartImportPreview || smartImportPreview.newItems.length === 0}
              onClick={handleBulkImport}
              data-smart-import-btn
            >
              {smartImportPreview && smartImportPreview.newItems.length > 0
                ? `Import ${smartImportPreview.newItems.length} Items`
                : 'Import Items'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowBulkPaste(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div
      className={`container page-pad create-page builder-page ${
        isDragHovering ? 'is-drag-hovering' : ''
      }`}
      onDragEnter={handlePageDragEnter}
      onDragOver={handlePageDragOver}
      onDragLeave={handlePageDragLeave}
      onDrop={handlePageDrop}
    >
      <h1
        style={{
          fontFamily: 'var(--font-mono)',
          fontSize: '0.76rem',
          fontWeight: 700,
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
          color: 'var(--ink-muted)',
          margin: '0 0 0.35rem',
        }}
      >
        Build a Tier List
      </h1>

      {isDragHovering && (
        <div className="page-drop-overlay" aria-live="polite">
          <div className="page-drop-card">
            <Upload size={32} aria-hidden="true" />
            <strong>Drop images to add to board</strong>
          </div>
        </div>
      )}

      {/* Top Builder Bar: Inline Title + Countdown + Desktop Share PNG / Launch Room */}
      <header className="builder-top-bar">
        <div className="builder-title-wrap">
          <input
            type="text"
            className="builder-title-input"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              markDirty();
            }}
            placeholder="Untitled Tier List"
            aria-label="Board title"
            maxLength={90}
          />
        </div>

        <div className="builder-timer-group">
          <div className="timer-pill-row" role="group" aria-label="Countdown timer">
            {TIMER_PRESETS.map((sec) => {
              const active = timerSeconds === sec;
              return (
                <button
                  key={sec}
                  type="button"
                  className={`timer-pill ${active ? 'is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    setTimerSeconds(sec);
                    markDirty();
                  }}
                >
                  {formatTimerPreset(sec)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="builder-top-actions">
          {!isAuthenticated && inlineImageCount > MAX_GUEST_ROOM_INLINE_IMAGES && (
            <button
              type="button"
              className="text-link-btn builder-guest-cap-note"
              onClick={() =>
                openAuthModal(
                  `Sign in free to host rooms with up to ${MAX_ROOM_INLINE_IMAGES} uploaded photos.`
                )
              }
            >
              Sign in free to host &gt;{MAX_GUEST_ROOM_INLINE_IMAGES} uploaded photos
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm publish-template-btn"
            disabled={items.length < 4 || publishingTemplate}
            onClick={() => void handlePublishTemplate()}
            data-publish-template-btn
          >
            <Globe size={14} aria-hidden="true" />
            <span>{publishingTemplate ? 'Publishing…' : 'Publish Template'}</span>
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={items.length === 0}
            onClick={() => setShareOpen(true)}
          >
            Share PNG
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={items.length < 4 || submitting}
            aria-describedby={items.length > 0 && placedCount > 0 ? carryNoteId : undefined}
            onClick={() => void launchRoomNow()}
          >
            {submitting ? 'Launching…' : 'Launch Room'}
          </button>
        </div>
      </header>

      {/* Non-blocking unsaved draft banner on cold /create visits */}
      {pendingDraftBanner && (
        <div className="builder-draft-banner" role="region" aria-label="Unsaved draft">
          <span className="builder-draft-banner-text">
            Resume unsaved draft:{' '}
            <strong>{pendingDraftBanner.title.trim() || 'Untitled Tier List'}</strong>
            {pendingDraftBanner.items.length > 0 ? (
              <span className="mono-dim"> · {pendingDraftBanner.items.length} items</span>
            ) : areTiersModified(pendingDraftBanner.tiers) ? (
              <span className="mono-dim"> · Custom tiers</span>
            ) : null}
          </span>
          <div className="builder-draft-banner-actions">
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={dismissingDraft}
              onClick={() => {
                restoreDraft(pendingDraftBanner);
                setPendingDraftBanner(null);
              }}
            >
              Resume
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              disabled={dismissingDraft}
              onClick={() => {
                if (dismissingDraft) return;
                setDismissingDraft(true);
                void clearCreateDraft().finally(() => {
                  setDismissingDraft(false);
                  setPendingDraftBanner(null);
                });
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Collapsed Native Disclosure: Secondary Room & Tier Options */}
      <details className="builder-options-drawer">
        <summary className="builder-options-summary">
          <span className="builder-options-label">Room &amp; Tier Options</span>
          <span className="builder-options-status mono-dim">
            {timerLabel} · {autoRevealWhenAllLocked ? 'Auto-reveal' : 'Manual reveal'}
            {effectiveQuickBrawl ? ' · Quick Brawl (12)' : ''}
            {streamerMode ? ' · Streamer' : ''}
            {tiersModified ? ` · ${tiers.length} custom tiers` : ''}
          </span>
        </summary>

        <div className="builder-options-body">
          <div className="builder-options-fields">
            {!isAuthenticated && (
              <label className="field builder-opt-field">
                <span>Your Name</span>
                <input
                  type="text"
                  maxLength={32}
                  autoComplete="nickname"
                  value={guestHostName}
                  onChange={(e) => {
                    const val = e.target.value.slice(0, 32);
                    setGuestHostName(val);
                    writeStoredHostName(val);
                  }}
                  placeholder="Host"
                />
              </label>
            )}

            <label className="field builder-opt-field">
              <span>Category</span>
              <select
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                  markDirty();
                }}
              >
                <option value="Custom">Custom</option>
                {SUGGESTION_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
                {category &&
                  category !== 'Custom' &&
                  !(SUGGESTION_CATEGORIES as readonly string[]).includes(category) && (
                    <option value={category}>{category}</option>
                  )}
              </select>
            </label>
          </div>

          <div className="builder-options-toggles">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={autoPhotos}
                onChange={(e) => {
                  const next = e.target.checked;
                  setAutoPhotos(next);
                  if (next) hydrateMissingPhotos(items);
                }}
              />
              <span>Auto-fetch photos for typed items</span>
            </label>

            {timerSeconds > 0 && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={startTimerImmediately}
                  onChange={(e) => {
                    setStartTimerImmediately(e.target.checked);
                    markDirty();
                  }}
                />
                <span>Start clock immediately</span>
              </label>
            )}

            <div className="builder-autoreveal-row">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={autoRevealWhenAllLocked}
                  onChange={(e) => {
                    setAutoRevealWhenAllLocked(e.target.checked);
                    markDirty();
                  }}
                />
                <span>Auto-reveal once everyone locks in</span>
              </label>

              {autoRevealWhenAllLocked && (
                <label className="builder-min-players-field">
                  <span className="mono-dim">Min players</span>
                  <input
                    type="number"
                    className="builder-min-players-input"
                    min={2}
                    max={20}
                    value={autoRevealMinPlayers}
                    onChange={(e) => {
                      const num = Number(e.target.value);
                      if (!Number.isNaN(num)) {
                        setAutoRevealMinPlayers(Math.max(1, Math.min(20, Math.round(num))));
                        markDirty();
                      }
                    }}
                    onBlur={() =>
                      setAutoRevealMinPlayers((v) => Math.max(2, Math.min(20, v || 2)))
                    }
                  />
                </label>
              )}
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={allowLateJoin}
                onChange={(e) => {
                  setAllowLateJoin(e.target.checked);
                  markDirty();
                }}
              />
              <span>Allow late joiners to rank blind after reveal</span>
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={streamerMode}
                onChange={(e) => {
                  setStreamerMode(e.target.checked);
                  markDirty();
                }}
              />
              <span>Launch in Streamer Mode (hide room code)</span>
            </label>

            {isAuthenticated && (
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={isPublic}
                  onChange={(e) => {
                    setIsPublic(e.target.checked);
                    markDirty();
                  }}
                />
                <span>List publicly after reveal</span>
              </label>
            )}
          </div>

          {crowdMatchCount > 0 && (
            <div className="builder-options-crowd">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={items.length < 4}
                onClick={() => void handleCompareVsCrowd()}
              >
                Compare vs. Crowd →
              </button>
            </div>
          )}
        </div>
      </details>

      {canQuickBrawl && matchedActivePack && (
        <div
          className="quick-brawl-toggle"
          role="group"
          aria-label="Round length"
          style={{ maxWidth: 380, marginBottom: '0.55rem' }}
          data-quick-brawl-toggle
        >
          <button
            type="button"
            className={`quick-brawl-pill ${!quickBrawl ? 'is-active' : ''}`}
            aria-pressed={!quickBrawl}
            onClick={() => setQuickBrawl(false)}
            data-quick-brawl-full
          >
            Full Pack ({matchedActivePack.items.length})
          </button>
          <button
            type="button"
            className={`quick-brawl-pill ${quickBrawl ? 'is-active' : ''}`}
            aria-pressed={quickBrawl}
            onClick={() => setQuickBrawl(true)}
            data-quick-brawl-blitz
          >
            <Zap size={13} aria-hidden="true" />
            <span>Quick Brawl (12)</span>
          </button>
        </div>
      )}

      {publishedTemplate && (
        <div className="publish-template-result" role="status" aria-live="polite" data-published-template>
          <span>
            Published community template <strong>{publishedTemplate.title}</strong>!
          </span>
          <Link to={`/tier-list/${encodeURIComponent(publishedTemplate.slug)}`}>
            View Template →
          </Link>
        </div>
      )}

      {error && (
        <p className="form-error builder-error" role="alert">
          {error}
        </p>
      )}

      {/* Live Interactive S–F Board */}
      <div className="builder-board-stage">
        <TierBoardRanking
          items={boardItems}
          tiers={tiers}
          placements={placements}
          placementOrder={placementOrder}
          onChangePlacements={(next) => {
            setPlacements(next);
            markDirty();
          }}
          onChangePlacementOrder={(next) => {
            setPlacementOrder(next);
            markDirty();
          }}
          allowEmptyBoard={true}
          hideMobileDock={true}
          editorialArt={isEditorialPack(packId)}
          onClickTierStamp={(tierKey) => setEditingTierKey(tierKey)}
          onRemoveItem={removeItemByLocalId}
          onEditItem={openEditorForLocalId}
          actionSlot={
            <span
              id={carryNoteId}
              className={`builder-carry-note ${placedCount > 0 || effectiveQuickBrawl ? 'is-active' : ''}`}
              role="note"
              data-builder-carry-note
            >
              {effectiveQuickBrawl
                ? 'Quick Brawl samples 12 contenders'
                : placedCount > 0
                  ? `${placedCount} ${placedCount === 1 ? 'pick carries' : 'picks carry'} into the room`
                  : 'Picks carry into the room'}
            </span>
          }
          beforeUnrankedSlot={
            <>
              {tierManageBar}
              {topicBar}
            </>
          }
          unrankedFooterSlot={ingestZone}
        />
      </div>

      {/* Persistent live region for crisp screen-reader toast announcements */}
      <div className="sr-only" role="status" aria-live="polite">
        {toast && !pendingReplace
          ? toast.undoSnapshot
            ? `${toast.text}. Undo available.`
            : toast.text
          : ''}
      </div>

      {/* Ephemeral feedback / Undo toast */}
      {toast && !pendingReplace && (
        <div
          className="builder-toast"
          role="region"
          aria-label="Notification"
          onMouseEnter={() => {
            toastHoverRef.current = true;
            clearToastTimer();
          }}
          onMouseLeave={() => {
            toastHoverRef.current = false;
            scheduleToastDismiss(toast.undoSnapshot ? 3500 : toast.durationMs);
          }}
          onFocusCapture={() => {
            toastFocusRef.current = true;
            clearToastTimer();
          }}
          onBlurCapture={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              toastFocusRef.current = false;
              scheduleToastDismiss(toast.undoSnapshot ? 3500 : toast.durationMs);
            }
          }}
        >
          <span className="builder-toast-text">{toast.text}</span>
          {toast.undoSnapshot && (
            <button
              type="button"
              className="btn btn-primary btn-xs"
              onClick={() => {
                const snap = toast.undoSnapshot!;
                dismissToast();
                restoreBoardSnapshot(snap);
              }}
            >
              Undo
            </button>
          )}
          {toast.undoSnapshot && (
            <button
              type="button"
              className="btn btn-ghost btn-icon builder-toast-dismiss"
              aria-label="Dismiss notification"
              onClick={dismissToast}
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {/* Destructive topic-switch / clear confirmation dialog (only when board has invested work) */}
      <dialog
        ref={replaceDialogRef}
        className="native-dialog confirm-dialog"
        aria-labelledby="replace-confirm-title"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        {pendingReplace && (
          <>
            <div className="dialog-header">
              <div className="dialog-title-wrap">
                <h2 id="replace-confirm-title">
                  {pendingReplace.kind === 'pack'
                    ? 'Replace current board?'
                    : pendingReplace.kind === 'blank'
                      ? 'Start a blank board?'
                      : 'Clear all items?'}
                </h2>
              </div>
            </div>
            <div className="dialog-body">
              <p className="confirm-copy">
                {pendingReplace.kind === 'pack' ? (
                  <>
                    Switching to <strong>{pendingReplace.packTitle}</strong> will replace{' '}
                    <strong>{currentBoardSummary}</strong>. You can undo right after switching.
                  </>
                ) : pendingReplace.kind === 'blank' ? (
                  <>
                    Starting blank will clear <strong>{currentBoardSummary}</strong>. You can undo
                    right after.
                  </>
                ) : (
                  <>
                    This removes all items from <strong>{currentBoardSummary}</strong>. You can undo
                    right after.
                  </>
                )}
              </p>
              <div className="confirm-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  autoFocus
                  onClick={() => setPendingReplace(null)}
                >
                  {pendingReplace.kind === 'clear' ? 'Keep Items' : 'Keep Editing'}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    const action = pendingReplace;
                    setPendingReplace(null);
                    executeBoardReplace(action, true);
                  }}
                  data-confirm-replace-btn
                >
                  {pendingReplace.kind === 'pack'
                    ? 'Replace Board'
                    : pendingReplace.kind === 'blank'
                      ? 'Start Blank'
                      : 'Clear Items'}
                </button>
              </div>
            </div>
          </>
        )}
      </dialog>

      {/* Mobile sticky bottom action bar (shown via CSS on <640px) */}
      <div className="builder-mobile-bar" role="region" aria-label="Board actions">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={items.length === 0}
          onClick={() => setShareOpen(true)}
        >
          Share PNG
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={items.length < 4 || submitting}
          aria-describedby={items.length > 0 && placedCount > 0 ? carryNoteId : undefined}
          onClick={() => void launchRoomNow()}
        >
          {submitting ? 'Launching…' : 'Launch Room'}
        </button>
      </div>

      {editingItem && editingImageIdx !== null && (
        <Suspense fallback={null}>
          <ImageCropModal
            open={true}
            itemKey={editingItem.localId}
            itemName={editingItem.name}
            itemIndex={editingImageIdx}
            itemCount={items.length}
            currentImageUrl={editingItem.imageUrl}
            currentImageFit={editingItem.imageFit}
            currentHideLabel={Boolean(editingItem.hideLabel)}
            expectedInlineCount={Math.max(inlineImageCount, 12)}
            isAuthenticated={isAuthenticated}
            onSave={(imageUrl, imageFit, nextName, hideLabel) => {
              const targetIdx = editingImageIdx;
              const trimmedNext = nextName?.trim();
              let renamed = false;
              setItems((prev) =>
                prev.map((row, idx) => {
                  if (idx !== targetIdx) return row;
                  if (hideLabel && imageUrl) {
                    if (!row.hideLabel) renamed = true;
                    return {
                      ...row,
                      ...(row.hideLabel ? {} : { id: undefined }),
                      name: row.name.trim() || `Photo ${idx + 1}`,
                      imageUrl,
                      imageFit,
                      hideLabel: true,
                    };
                  }
                  const nameChanged = Boolean(trimmedNext && trimmedNext !== row.name);
                  const unhidLabel = Boolean(row.hideLabel && trimmedNext);
                  if (nameChanged || unhidLabel) renamed = true;
                  return {
                    ...row,
                    ...(nameChanged || unhidLabel
                      ? { id: undefined, name: trimmedNext!, hideLabel: false }
                      : {}),
                    imageUrl,
                    imageFit,
                    ...(!imageUrl ? { hideLabel: false } : {}),
                  };
                })
              );
              if (renamed) setPackId(null);
              markDirty();
            }}
            onRemove={() => removeItemByLocalId(editingItem.localId)}
            onNavigate={(delta) => {
              setEditingImageIdx((prev) => {
                if (prev === null || items.length === 0) return null;
                return (prev + delta + items.length) % items.length;
              });
            }}
            onClose={() => setEditingImageIdx(null)}
          />
        </Suspense>
      )}

      <TierEditModal
        open={Boolean(activeTierObj)}
        tier={activeTierObj}
        tierIndex={activeTierIdx}
        tierCount={tiers.length}
        existingTierKeys={existingTierKeys}
        onSave={(tierKey, updates) => {
          setTiers((prev) =>
            prev.map((row) => (row.key === tierKey ? { ...row, ...updates } : row))
          );
          markDirty();
        }}
        onAddTier={handleAddTier}
        onRemoveTier={handleRemoveTier}
        onResetAll={() => {
          const wasModified = areTiersModified(tiers);
          const defaultKeySet = new Set<string>(DEFAULT_TIER_CONFIGS.map((t) => t.key));
          const orphanedIds = new Set(
            Object.entries(placements)
              .filter(([, val]) => val !== PASS_TIER_KEY && !defaultKeySet.has(val))
              .map(([id]) => id)
          );
          setTiers(structuredClone(DEFAULT_TIER_CONFIGS));
          if (orphanedIds.size > 0) {
            setPlacements((prev) => {
              const next: BallotPlacements = {};
              for (const [id, val] of Object.entries(prev)) {
                if (val === PASS_TIER_KEY || defaultKeySet.has(val)) next[id] = val;
              }
              return next;
            });
            setPlacementOrder((prev) => prev.filter((id) => !orphanedIds.has(id)));
          }
          setEditingTierKey(null);
          if (wasModified) {
            markDirty();
          }
        }}
        onNavigate={(delta) => {
          setEditingTierKey((prev) => {
            if (!prev || tiers.length === 0) return null;
            const cur = tiers.findIndex((t) => t.key === prev);
            if (cur < 0) return null;
            return tiers[(cur + delta + tiers.length) % tiers.length]?.key ?? null;
          });
        }}
        onClose={() => setEditingTierKey(null)}
      />

      <ShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        customPosterInput={customPosterInput}
        personalPlacementOrder={placementOrder}
      />
    </div>
  );
}
