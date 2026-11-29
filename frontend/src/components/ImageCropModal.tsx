import React, { useState } from 'react';
import { Image as ImageIcon, Link2, Trash2, Upload, X } from 'lucide-react';
import { validateItemImageUrl } from '../../../shared/imageUrl';
import { cropImageFileToWebpDataUri } from '../lib/posterCanvas';
import { useNativeDialog } from '../lib/useNativeDialog';

interface ImageCropModalProps {
  open: boolean;
  itemName: string;
  currentImageUrl?: string;
  onSave: (imageUrl: string | undefined) => void;
  onClose: () => void;
}

export function ImageCropModal({
  open,
  itemName,
  currentImageUrl,
  onSave,
  onClose,
}: ImageCropModalProps) {
  const dialogRef = useNativeDialog(open, onClose);
  const [urlInput, setUrlInput] = useState(
    currentImageUrl && !currentImageUrl.startsWith('data:') ? currentImageUrl : ''
  );
  const [previewUrl, setPreviewUrl] = useState<string | undefined>(currentImageUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const dataUri = await cropImageFileToWebpDataUri(file);
      const check = validateItemImageUrl(dataUri);
      if (!check.ok) {
        throw new Error(check.reason ?? 'Image failed validation.');
      }
      setPreviewUrl(dataUri);
      setUrlInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process image.');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyUrl = () => {
    setError(null);
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setPreviewUrl(undefined);
      return;
    }
    const check = validateItemImageUrl(trimmed);
    if (!check.ok) {
      setError(check.reason ?? 'Invalid HTTPS image URL.');
      return;
    }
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
    onSave(previewUrl);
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
          <h1 id="image-dialog-title">{itemName}</h1>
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
        <div className="image-preview-stage">
          {previewUrl ? (
            <img src={previewUrl} alt={itemName} referrerPolicy="no-referrer" />
          ) : (
            <div className="image-preview-empty">NO IMAGE SET</div>
          )}
        </div>

        <div className="image-upload-row">
          <label className="btn btn-secondary btn-full upload-label">
            <Upload size={15} aria-hidden="true" />
            <span>{busy ? 'Cropping to 112×112 WebP…' : 'Upload & Auto-Crop (112×112 WebP)'}</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => void handleFileChange(e)}
              disabled={busy}
              className="sr-only"
            />
          </label>
          <p className="field-hint">
            Auto-cropped to 112×112 WebP under 16 KB (SVG blocked for security).
          </p>
        </div>

        <div className="divider-label">
          <span>OR PASTE HTTPS IMAGE URL</span>
        </div>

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
          />
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleApplyUrl}>
            <Link2 size={14} aria-hidden="true" />
            <span>Preview</span>
          </button>
        </div>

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
            <button type="button" className="btn btn-primary btn-sm" onClick={handleSave}>
              Save Image
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
