import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { validateItemImageUrl } from '../../../shared/imageUrl';
import type { ImageFitMode, ImageSearchKind, ImageSearchResult } from '../../../shared/types';
import { api } from '../lib/api';
import { compressTileImageFile } from '../lib/imageCompression';
import { useNativeDialog } from '../lib/useNativeDialog';

const RAW_UPLOAD_NAME_RE = /^(IMG|DSC|PXL|Screenshot|Image|Photo)\b/i;
const ALLOWED_UPLOAD_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function isFinePointerDevice(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: fine)').matches);
}

export interface ImageCropModalProps {
  open: boolean;
  itemKey?: string;
  itemName: string;
  itemIndex?: number;
  itemCount?: number;
  currentImageUrl?: string;
  currentImageFit?: ImageFitMode;
  currentHideLabel?: boolean;
  expectedInlineCount?: number;
  isAuthenticated?: boolean;
  onSave: (
    imageUrl: string | undefined,
    imageFit?: ImageFitMode,
    nextName?: string,
    hideLabel?: boolean
  ) => void;
  onRemove?: () => void;
  onNavigate?: (delta: -1 | 1) => void;
  onClose: () => void;
}

type ModalTab = 'search' | 'upload' | 'url';

const MODAL_TABS: readonly { id: ModalTab; label: string }[] = [
  { id: 'search', label: 'Search' },
  { id: 'upload', label: 'Upload' },
  { id: 'url', label: 'URL' },
];

const SEARCH_KIND_OPTIONS: readonly { id: ImageSearchKind; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'photo', label: 'Photos' },
  { id: 'logo', label: 'Logos' },
];

export function ImageCropModal({
  open,
  itemKey,
  itemName,
  itemIndex,
  itemCount,
  currentImageUrl,
  currentImageFit = 'cover',
  currentHideLabel = false,
  expectedInlineCount = 12,
  isAuthenticated,
  onSave,
  onRemove,
  onNavigate,
  onClose,
}: ImageCropModalProps) {
  const dialogRef = useNativeDialog(open, onClose);
  const tabIdPrefix = useId();
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const tabButtonRefs = useRef<Record<ModalTab, HTMLButtonElement | null>>({
    search: null,
    upload: null,
    url: null,
  });
  const searchEpochRef = useRef(0);

  const initialLabel = currentHideLabel ? '' : itemName;
  const [nameInput, setNameInput] = useState(initialLabel);
  const [tab, setTab] = useState<ModalTab>(() => (initialLabel.trim() ? 'search' : 'upload'));
  const [urlInput, setUrlInput] = useState(
    currentImageUrl && !currentImageUrl.startsWith('data:') ? currentImageUrl : ''
  );
  const [previewUrl, setPreviewUrl] = useState<string | undefined>(currentImageUrl);
  const [fit, setFit] = useState<ImageFitMode>(currentImageFit);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [zoom, setZoom] = useState(1);
  const [focalY, setFocalY] = useState(28);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // Photo search tab state
  const [searchQuery, setSearchQuery] = useState(initialLabel);
  const [searchKind, setSearchKind] = useState<ImageSearchKind>('all');
  const [searchResults, setSearchResults] = useState<ImageSearchResult[]>([]);
  const [searchPage, setSearchPage] = useState(1);
  const [hasMoreResults, setHasMoreResults] = useState(false);
  const [brokenUrls, setBrokenUrls] = useState<Set<string>>(() => new Set());
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  const canStep = Boolean(onNavigate && itemCount && itemCount > 1 && itemIndex !== undefined);

  const acceptLocalImageFile = useCallback((file: File) => {
    if (file.type && !ALLOWED_UPLOAD_TYPES.has(file.type.toLowerCase())) {
      setError('Upload a PNG, JPEG, WebP, or GIF image.');
      return;
    }
    setError(null);
    setFit('cover');
    setZoom(1);
    setFocalY(28);
    setUploadedFile(file);
    setUrlInput('');
    setTab('upload');
  }, []);

  // Sync contender state when stepping Prev / Next while keeping active tab sticky
  useEffect(() => {
    searchEpochRef.current += 1;
    const nextLabel = currentHideLabel ? '' : itemName;
    setNameInput(nextLabel);
    setUrlInput(
      currentImageUrl && !currentImageUrl.startsWith('data:') ? currentImageUrl : ''
    );
    setPreviewUrl(currentImageUrl);
    setFit(currentImageFit);
    setUploadedFile(null);
    setZoom(1);
    setFocalY(28);
    setBusy(false);
    setError(null);
    setDragOver(false);
    setSearchQuery(nextLabel);
    setSearchKind('all');
    setSearchResults([]);
    setSearchPage(1);
    setHasMoreResults(false);
    setBrokenUrls(new Set());
    setSearching(false);
    setLoadingMore(false);
    setSearchFailed(false);
    setHasSearched(false);
    // Intentionally keyed on itemKey only so stepping preserves sticky tab and avoids clobbering edits
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemKey]);

  const runPhotoSearch = useCallback(
    async (
      q: string,
      options?: { kind?: ImageSearchKind; page?: number; append?: boolean }
    ) => {
      const clean = q.trim();
      if (clean.length < 2) return;
      const nextKind = options?.kind ?? searchKind;
      const nextPage = options?.page ?? 1;
      const append = Boolean(options?.append && nextPage > 1);
      const epoch = ++searchEpochRef.current;

      if (append) {
        setLoadingMore(true);
      } else {
        setSearching(true);
        setHasSearched(true);
        setBrokenUrls(new Set());
      }
      setSearchFailed(false);
      setError(null);

      try {
        const res = await api.searchImages(clean, { kind: nextKind, page: nextPage });
        if (epoch !== searchEpochRef.current) return;
        setSearchPage(res.page ?? nextPage);
        setHasMoreResults(Boolean(res.hasMore));
        setSearchResults((prev) => {
          if (!append) return res.images;
          const seen = new Set(prev.map((p) => p.url));
          const merged = [...prev];
          for (const img of res.images) {
            if (!seen.has(img.url)) {
              seen.add(img.url);
              merged.push(img);
            }
          }
          return merged;
        });
      } catch {
        if (epoch !== searchEpochRef.current) return;
        setSearchFailed(true);
        if (!append) {
          setSearchResults([]);
          setHasMoreResults(false);
        }
      } finally {
        if (epoch === searchEpochRef.current) {
          setSearching(false);
          setLoadingMore(false);
        }
      }
    },
    [searchKind]
  );

  useEffect(() => {
    if (!open || tab !== 'search' || hasSearched) return;
    if (searchQuery.trim().length >= 2) {
      void runPhotoSearch(searchQuery, { kind: searchKind, page: 1 });
    }
  }, [hasSearched, open, runPhotoSearch, searchKind, searchQuery, tab]);

  // Allow instant Ctrl+V / Cmd+V image paste anywhere inside the open modal
  useEffect(() => {
    if (!open) return;
    const handlePaste = (e: ClipboardEvent) => {
      const clipboard = e.clipboardData;
      if (!clipboard) return;
      for (const item of Array.from(clipboard.items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            acceptLocalImageFile(file);
            return;
          }
        }
      }
      // If not focused in a text input, pasting an HTTPS image URL directly loads it
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
      const text = clipboard.getData('text/plain').trim();
      if (/^https:\/\//i.test(text)) {
        const check = validateItemImageUrl(text);
        if (check.ok && !check.isInline) {
          e.preventDefault();
          setUploadedFile(null);
          setUrlInput(text);
          setPreviewUrl(text);
          setFit(text === currentImageUrl ? currentImageFit : 'cover');
          setError(null);
          setTab('url');
        }
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [acceptLocalImageFile, currentImageFit, currentImageUrl, open]);

  // Re-compress uploaded local file whenever fit / zoom / focalY changes
  useEffect(() => {
    if (!uploadedFile) return;
    let cancelled = false;
    setBusy(true);
    setError(null);
    void compressTileImageFile(uploadedFile, {
      fit,
      zoom,
      focalY,
      expectedInlineCount,
      isAuthenticated,
    })
      .then((res) => {
        if (cancelled) return;
        const check = validateItemImageUrl(res.dataUrl);
        if (!check.ok) throw new Error(check.reason ?? 'Image failed validation.');
        setPreviewUrl(res.dataUrl);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to compress image.');
        }
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [expectedInlineCount, fit, focalY, isAuthenticated, uploadedFile, zoom]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    acceptLocalImageFile(file);
  };

  const handleDropFile = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('image/'));
    if (file) {
      acceptLocalImageFile(file);
    }
  };

  const handleApplyUrl = () => {
    setError(null);
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setPreviewUrl(undefined);
      setUploadedFile(null);
      return;
    }
    const check = validateItemImageUrl(trimmed);
    if (!check.ok) {
      setError(check.reason ?? 'Invalid HTTPS image URL.');
      return;
    }
    setUploadedFile(null);
    setPreviewUrl(trimmed);
    setFit(trimmed === currentImageUrl ? currentImageFit : 'cover');
  };

  const commitSave = (): boolean => {
    if (previewUrl) {
      const check = validateItemImageUrl(previewUrl);
      if (!check.ok) {
        setError(check.reason ?? 'Image failed security validation.');
        return false;
      }
    }
    const cleanName = nameInput.replace(/[\r\n]+/g, ' ').trim();
    if (previewUrl) {
      onSave(previewUrl, fit, cleanName || undefined, cleanName.length === 0);
    } else {
      onSave(undefined, fit, cleanName || itemName, false);
    }
    return true;
  };

  const handleSave = () => {
    if (!commitSave()) return;
    onClose();
  };

  // Focus Name input only on fine-pointer (desktop/mouse) devices so touch keyboards don't jump open
  useEffect(() => {
    if (!open || !isFinePointerDevice()) return;
    const raf = window.requestAnimationFrame(() => {
      const input = nameInputRef.current;
      if (input) {
        input.focus();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const handleStep = (delta: -1 | 1) => {
    if (!onNavigate || busy) return;
    if (!commitSave()) return;
    onNavigate(delta);
    if (isFinePointerDevice()) {
      window.requestAnimationFrame(() => {
        const input = nameInputRef.current;
        if (input) {
          input.focus();
          input.select();
        }
      });
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, currentIdx: number) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const nextIdx =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? MODAL_TABS.length - 1
          : e.key === 'ArrowRight'
            ? (currentIdx + 1) % MODAL_TABS.length
            : (currentIdx - 1 + MODAL_TABS.length) % MODAL_TABS.length;
    const nextTab = MODAL_TABS[nextIdx]!.id;
    setTab(nextTab);
    tabButtonRefs.current[nextTab]?.focus();
  };

  const visibleResults = searchResults.filter((img) => !brokenUrls.has(img.url));
  const activeTabId = `${tabIdPrefix}-${tab}`;

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog image-dialog"
      aria-labelledby="image-dialog-title"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog-header crop-dialog-header">
        <div className="crop-header-left">
          <h2 id="image-dialog-title">Edit Contender</h2>
          {canStep && itemIndex !== undefined && (
            <div className="modal-stepper" role="group" aria-label="Step between contenders">
              <button
                type="button"
                className="modal-stepper-btn"
                disabled={busy}
                onClick={() => handleStep(-1)}
                aria-label="Save and edit previous contender"
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <span className="modal-stepper-count" aria-live="polite">
                {itemIndex + 1} / {itemCount}
              </span>
              <button
                type="button"
                className="modal-stepper-btn"
                disabled={busy}
                onClick={() => handleStep(1)}
                aria-label="Save and edit next contender"
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={onClose}
          aria-label="Close contender editor"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body crop-dialog-body">
        <div className="image-modal-preview-row">
          <div
            className={`crop-preview-box ${fit === 'contain' ? 'is-fit-contain' : ''} ${
              dragOver ? 'is-drag-over' : ''
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDropFile}
          >
            {previewUrl ? (
              <>
                <img
                  src={previewUrl}
                  alt={nameInput.trim() || itemName}
                  referrerPolicy="no-referrer"
                />
                <button
                  type="button"
                  className="crop-preview-remove"
                  onClick={() => {
                    setPreviewUrl(undefined);
                    setUploadedFile(null);
                    setUrlInput('');
                    setFit('cover');
                    setError(null);
                  }}
                  aria-label="Remove photo"
                  title="Remove photo"
                >
                  <Trash2 size={13} aria-hidden="true" />
                </button>
              </>
            ) : (
              <div className="image-preview-empty">NO ARTWORK</div>
            )}
          </div>

          <div className="image-fit-controls">
            <label className="field modal-contender-name-field" htmlFor="modal-contender-name">
              <span>Name</span>
              <input
                ref={nameInputRef}
                id="modal-contender-name"
                type="text"
                maxLength={80}
                value={nameInput}
                placeholder={previewUrl ? 'Add label (optional)…' : 'Contender name…'}
                enterKeyHint="done"
                onFocus={(e) => {
                  if (RAW_UPLOAD_NAME_RE.test(e.currentTarget.value.trim())) {
                    e.currentTarget.select();
                  }
                }}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  if (searchQuery === nameInput) {
                    setSearchQuery(nextVal);
                  }
                  setNameInput(nextVal);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    handleSave();
                  }
                }}
              />
            </label>

            {previewUrl && (
              <div className="crop-fit-toggle" role="group" aria-label="Image framing mode">
                <span className="mono-dim">Framing</span>
                <div className="mini-seg">
                  <button
                    type="button"
                    aria-pressed={fit === 'cover'}
                    className={`mini-seg-btn ${fit === 'cover' ? 'is-active' : ''}`}
                    onClick={() => setFit('cover')}
                  >
                    Fill
                  </button>
                  <button
                    type="button"
                    aria-pressed={fit === 'contain'}
                    className={`mini-seg-btn ${fit === 'contain' ? 'is-active' : ''}`}
                    onClick={() => setFit('contain')}
                  >
                    Fit
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="arcade-tabs crop-modal-tabs" role="tablist" aria-label="Artwork source">
          {MODAL_TABS.map((t, idx) => {
            const selected = tab === t.id;
            return (
              <button
                key={t.id}
                ref={(el) => {
                  tabButtonRefs.current[t.id] = el;
                }}
                id={`${tabIdPrefix}-${t.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className={`arcade-tab ${selected ? 'is-active' : ''}`}
                onClick={() => setTab(t.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        <div role="tabpanel" aria-labelledby={activeTabId} className="crop-tab-panel">
          {tab === 'search' && (
            <div className="photo-search-panel">
              <search>
                <form
                  className="inline-url-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runPhotoSearch(searchQuery, { kind: searchKind, page: 1 });
                  }}
                >
                  <label htmlFor="photo-search-input" className="sr-only">
                    Search free-licensed photos and logos
                  </label>
                  <input
                    id="photo-search-input"
                    name="q"
                    type="search"
                    enterKeyHint="search"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="Search photos or logos…"
                    value={searchQuery}
                    onChange={(e) => {
                      setHasSearched(true);
                      setSearchQuery(e.target.value);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                        e.preventDefault();
                      }
                    }}
                  />
                  <button
                    type="submit"
                    className="btn btn-secondary btn-sm"
                    disabled={searching || searchQuery.trim().length < 2}
                  >
                    {searching ? 'Searching…' : 'Search'}
                  </button>
                </form>
              </search>

              <div className="photo-search-toolbar">
                <div className="mini-seg" role="group" aria-label="Filter image type">
                  {SEARCH_KIND_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={searchKind === opt.id}
                      className={`mini-seg-btn ${searchKind === opt.id ? 'is-active' : ''}`}
                      onClick={() => {
                        setSearchKind(opt.id);
                        if (searchQuery.trim().length >= 2) {
                          void runPhotoSearch(searchQuery, { kind: opt.id, page: 1 });
                        }
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <span className="photo-search-meta mono-dim" role="status" aria-live="polite">
                  {searching
                    ? 'Searching…'
                    : visibleResults.length > 0
                      ? `${visibleResults.length}${hasMoreResults ? '+' : ''} matches`
                      : 'Free-licensed media · Ctrl+V to paste'}
                </span>
              </div>

              {searching ? (
                <p className="photo-search-status mono-dim">Searching…</p>
              ) : searchFailed ? (
                <div className="photo-search-status">
                  <p className="mono-dim">Search temporarily unavailable.</p>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      void runPhotoSearch(searchQuery, { kind: searchKind, page: 1 })
                    }
                  >
                    Try again
                  </button>
                </div>
              ) : visibleResults.length > 0 ? (
                <>
                  <div className="photo-search-grid">
                    {visibleResults.map((img) => {
                      const isPicked = previewUrl === img.url;
                      return (
                        <button
                          key={img.url}
                          type="button"
                          aria-pressed={isPicked}
                          className={`photo-search-tile ${isPicked ? 'is-selected' : ''} ${
                            img.isLogo ? 'is-logo-tile' : ''
                          }`}
                          onClick={() => {
                            setUploadedFile(null);
                            setPreviewUrl(img.url);
                            setUrlInput(img.url);
                            setFit(img.isLogo ? 'contain' : 'cover');
                            setError(null);
                          }}
                          title={img.title}
                        >
                          <img
                            src={img.url}
                            alt={img.title}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            decoding="async"
                            onError={() => {
                              setBrokenUrls((prev) => {
                                if (prev.has(img.url)) return prev;
                                const next = new Set(prev);
                                next.add(img.url);
                                return next;
                              });
                            }}
                          />
                          {isPicked && (
                            <span className="photo-search-check" aria-hidden="true">
                              <Check size={12} strokeWidth={3} />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {hasMoreResults && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm photo-search-more-btn"
                      disabled={loadingMore}
                      onClick={() =>
                        void runPhotoSearch(searchQuery, {
                          kind: searchKind,
                          page: searchPage + 1,
                          append: true,
                        })
                      }
                    >
                      {loadingMore ? 'Loading more…' : 'Load more results'}
                    </button>
                  )}
                </>
              ) : hasSearched ? (
                <p className="photo-search-status mono-dim">
                  No free-licensed matches found. Try broader terms, press Ctrl+V to paste an image,
                  or use Upload / URL.
                </p>
              ) : null}
            </div>
          )}

          {tab === 'upload' && (
            <div className="image-upload-row">
              <label
                className={`btn btn-secondary btn-full upload-label ${
                  dragOver ? 'is-drag-over' : ''
                }`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDropFile}
              >
                <Upload size={15} aria-hidden="true" />
                <span>
                  {busy
                    ? 'Compressing…'
                    : uploadedFile
                      ? `Replace "${uploadedFile.name}"`
                      : 'Choose or Drop Image'}
                </span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handleFileChange}
                  disabled={busy}
                  className="sr-only"
                />
              </label>
              <p className="photo-search-hint mono-dim">
                Tip: Copy any image and press Ctrl+V anywhere in this dialog to paste it directly.
              </p>

              {uploadedFile && (
                <div className="crop-sliders-grid">
                  <label className="crop-slider-field">
                    <span>Zoom ({zoom.toFixed(1)}×)</span>
                    <input
                      type="range"
                      min={1}
                      max={2.2}
                      step={0.1}
                      value={zoom}
                      onChange={(e) => setZoom(Number(e.target.value))}
                    />
                  </label>
                  {fit === 'cover' && (
                    <label className="crop-slider-field">
                      <span>Vertical framing ({focalY}%)</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={4}
                        value={focalY}
                        onChange={(e) => setFocalY(Number(e.target.value))}
                      />
                    </label>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'url' && (
            <div className="image-url-tab">
              <div className="inline-url-row">
                <label htmlFor="custom-img-url" className="sr-only">
                  HTTPS image URL
                </label>
                <input
                  id="custom-img-url"
                  type="url"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="https://…"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      handleApplyUrl();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleApplyUrl}
                >
                  Preview
                </button>
              </div>
            </div>
          )}
        </div>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <div className="crop-footer">
          {onRemove && (
            <button
              type="button"
              className="btn btn-ghost btn-sm crop-footer-delete"
              onClick={onRemove}
              aria-label="Remove contender"
              title="Remove contender from board"
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Remove</span>
            </button>
          )}
          <div className="crop-footer-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={handleSave}
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
