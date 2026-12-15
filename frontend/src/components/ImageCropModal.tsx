import React, { useEffect, useState } from 'react';
import {
  Check,
  Image as ImageIcon,
  Link2,
  Maximize2,
  Minimize2,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { validateItemImageUrl } from '../../../shared/imageUrl';
import type { ImageFitMode } from '../../../shared/types';
import { api } from '../lib/api';
import { compressTileImageFile } from '../lib/imageCompression';
import { useNativeDialog } from '../lib/useNativeDialog';

interface ImageCropModalProps {
  open: boolean;
  itemName: string;
  currentImageUrl?: string;
  currentImageFit?: ImageFitMode;
  expectedInlineCount?: number;
  onSave: (imageUrl: string | undefined, imageFit?: ImageFitMode) => void;
  onClose: () => void;
}

type ModalTab = 'search' | 'upload' | 'url';

export function ImageCropModal({
  open,
  itemName,
  currentImageUrl,
  currentImageFit = 'cover',
  expectedInlineCount = 12,
  onSave,
  onClose,
}: ImageCropModalProps) {
  const dialogRef = useNativeDialog(open, onClose);
  const [tab, setTab] = useState<ModalTab>(currentImageUrl ? 'upload' : 'search');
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

  // Photo search tab state
  const [searchQuery, setSearchQuery] = useState(itemName);
  const [searchResults, setSearchResults] = useState<Array<{ title: string; url: string }>>([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  const runPhotoSearch = async (q: string) => {
    const clean = q.trim();
    if (clean.length < 2) return;
    setSearching(true);
    setError(null);
    try {
      const res = await api.searchImages(clean);
      setSearchResults(res.images);
      setHasSearched(true);
    } catch {
      setSearchResults([]);
      setHasSearched(true);
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    if (!open || tab !== 'search' || hasSearched) return;
    if (itemName.trim().length >= 2) {
      void runPhotoSearch(itemName);
    }
  }, [hasSearched, itemName, open, tab]);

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
  }, [expectedInlineCount, fit, focalY, uploadedFile, zoom]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setZoom(1);
    setFocalY(28);
    setUploadedFile(file);
    setUrlInput('');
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
  };

  const handleSave = () => {
    if (previewUrl) {
      const check = validateItemImageUrl(previewUrl);
      if (!check.ok) {
        setError(check.reason ?? 'Image failed security validation.');
        return;
      }
    }
    onSave(previewUrl, fit);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog image-dialog"
      aria-labelledby="image-dialog-title"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog-header">
        <div className="dialog-title-wrap">
          <span className="dialog-eyebrow">
            <ImageIcon size={13} aria-hidden="true" /> ITEM ARTWORK
          </span>
          <h1 id="image-dialog-title">{itemName || 'Untitled Item'}</h1>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={onClose}
          aria-label="Close image dialog"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body">
        <div className="image-modal-preview-row">
          <div className={`image-preview-stage ${fit === 'contain' ? 'is-fit-contain' : ''}`}>
            {previewUrl ? (
              <img src={previewUrl} alt={itemName} referrerPolicy="no-referrer" />
            ) : (
              <div className="image-preview-empty">NO ARTWORK</div>
            )}
          </div>

          <div className="image-fit-controls">
            <span className="mono-dim">Tile framing</span>
            <div className="mini-seg" role="group" aria-label="Tile image fit">
              <button
                type="button"
                className={`mini-seg-btn ${fit === 'cover' ? 'is-active' : ''}`}
                onClick={() => setFit('cover')}
              >
                <Maximize2 size={12} aria-hidden="true" /> Fill
              </button>
              <button
                type="button"
                className={`mini-seg-btn ${fit === 'contain' ? 'is-active' : ''}`}
                onClick={() => setFit('contain')}
              >
                <Minimize2 size={12} aria-hidden="true" /> Logo Fit
              </button>
            </div>
            <p className="field-hint">
              Use <strong>Fill</strong> for photos &amp; portraits, or <strong>Logo Fit</strong> for
              transparent emblems.
            </p>
          </div>
        </div>

        <div className="image-modal-tabs" role="tablist" aria-label="Artwork source">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'search'}
            className={`seg-tab ${tab === 'search' ? 'is-active' : ''}`}
            onClick={() => setTab('search')}
          >
            <Search size={14} aria-hidden="true" /> Search Photos
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'upload'}
            className={`seg-tab ${tab === 'upload' ? 'is-active' : ''}`}
            onClick={() => setTab('upload')}
          >
            <Upload size={14} aria-hidden="true" /> Upload &amp; Crop
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'url'}
            className={`seg-tab ${tab === 'url' ? 'is-active' : ''}`}
            onClick={() => setTab('url')}
          >
            <Link2 size={14} aria-hidden="true" /> Image URL
          </button>
        </div>

        {tab === 'search' && (
          <div className="photo-search-panel">
            <div className="inline-url-row">
              <label htmlFor="photo-search-input" className="sr-only">
                Search photos
              </label>
              <input
                id="photo-search-input"
                type="text"
                placeholder="Search Wikimedia & Commons photos or logos…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void runPhotoSearch(searchQuery);
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={searching || searchQuery.trim().length < 2}
                onClick={() => void runPhotoSearch(searchQuery)}
              >
                <Search size={14} aria-hidden="true" />
                <span>{searching ? 'Searching…' : 'Search'}</span>
              </button>
            </div>

            {searching ? (
              <p className="field-hint photo-search-status">Searching Wikimedia &amp; Commons…</p>
            ) : searchResults.length > 0 ? (
              <div className="photo-search-grid">
                {searchResults.map((img) => {
                  const isPicked = previewUrl === img.url;
                  return (
                    <button
                      key={img.url}
                      type="button"
                      className={`photo-search-tile ${isPicked ? 'is-selected' : ''}`}
                      onClick={() => {
                        setUploadedFile(null);
                        setPreviewUrl(img.url);
                        setUrlInput(img.url);
                        setError(null);
                      }}
                      title={img.title}
                    >
                      <img src={img.url} alt={img.title} referrerPolicy="no-referrer" loading="lazy" />
                      {isPicked && (
                        <span className="photo-search-check" aria-hidden="true">
                          <Check size={12} strokeWidth={3} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : hasSearched ? (
              <p className="field-hint photo-search-status">
                No matches found — try a shorter keyword, upload from disk, or paste an image URL.
              </p>
            ) : null}
          </div>
        )}

        {tab === 'upload' && (
          <div className="image-upload-row">
            <label className="btn btn-secondary btn-full upload-label">
              <Upload size={15} aria-hidden="true" />
              <span>
                {busy
                  ? 'Compressing to 160×160 WebP…'
                  : uploadedFile
                    ? `Replace "${uploadedFile.name}"`
                    : 'Choose PNG, JPG, WebP, or GIF'}
              </span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={handleFileChange}
                disabled={busy}
                className="sr-only"
              />
            </label>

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

            <p className="field-hint">
              Auto-compressed to crisp 160×160 WebP under 16 KB (SVG blocked for security).
            </p>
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
                placeholder="https://upload.wikimedia.org/..."
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleApplyUrl();
                  }
                }}
              />
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleApplyUrl}>
                <Link2 size={14} aria-hidden="true" />
                <span>Preview</span>
              </button>
            </div>
            <p className="field-hint">
              Paste any direct HTTPS PNG, JPEG, or WebP link (SVG and private network URLs blocked).
            </p>
          </div>
        )}

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <div className="dialog-actions">
          {previewUrl && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setPreviewUrl(undefined);
                setUploadedFile(null);
                setUrlInput('');
                setError(null);
              }}
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Remove</span>
            </button>
          )}
          <div className="dialog-actions-right">
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={handleSave}
            >
              Save Image
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
