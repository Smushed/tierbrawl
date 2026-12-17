import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  RotateCcw,
  Share2,
  X,
} from 'lucide-react';
import type { RoomPublicResponse, SoloCrowdComparison, TierConfig } from '../../../shared/types';
import { sendTelemetry } from '../lib/api';
import {
  buildRoomPosterInput,
  buildSoloPosterInput,
  renderPosterCanvas,
  type PosterFormat,
  type PosterInput,
  type PosterTheme,
} from '../lib/posterCanvas';
import {
  buildRoomDiscordSummary,
  buildSocialShareUrls,
  buildSoloDiscordSummary,
  canNativeShareFiles,
  copyPngBlobToClipboard,
  copyTextToClipboard,
  downloadPngBlob,
  sharePosterNative,
} from '../lib/share';
import { useNativeDialog } from '../lib/useNativeDialog';

interface ShareModalProps {
  open: boolean;
  onClose: () => void;
  room?: RoomPublicResponse | null;
  soloComparison?: SoloCrowdComparison | null;
  soloCleanPosterInput?: PosterInput | null;
  soloTiers?: TierConfig[];
  customPosterInput?: PosterInput | null;
  personalPlacementOrder?: string[];
  onRematch?: () => void;
  rematchBusy?: boolean;
}

export function ShareModal({
  open,
  onClose,
  room,
  soloComparison,
  soloCleanPosterInput,
  soloTiers,
  customPosterInput,
  personalPlacementOrder,
  onRematch,
  rematchBusy = false,
}: ShareModalProps) {
  const dialogRef = useNativeDialog(open, onClose);

  const hasPersonalBallot = Boolean(
    room?.viewer.participantId && Object.keys(room.viewer.placements).length > 0
  );
  const hasSoloModeSwitch = Boolean(!room && soloComparison && soloCleanPosterInput);
  const [posterMode, setPosterMode] = useState<'consensus' | 'personal'>('consensus');
  const [soloPosterMode, setSoloPosterMode] = useState<'crowd' | 'clean'>('crowd');
  const [posterTheme, setPosterTheme] = useState<PosterTheme>('dark');
  const [posterFormat, setPosterFormat] = useState<PosterFormat>('feed');
  const [rendering, setRendering] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [posterBlob, setPosterBlob] = useState<Blob | null>(null);
  const [failedExternalCount, setFailedExternalCount] = useState(0);
  const [statusMsg, setStatusMsg] = useState<string>('');

  // Reset mode tabs cleanly whenever the modal opens so stale tabs never leak across sessions
  useEffect(() => {
    if (!open) return;
    setPosterMode('consensus');
    setSoloPosterMode('crowd');
  }, [open]);

  const roomCode = room?.code ?? null;
  const roomRevealedAt = room?.revealedAt ?? null;
  const roomVotesCast = room?.consensus?.totalVotesCast ?? 0;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setRendering(true);
    setStatusMsg('');

    async function build() {
      try {
        let input: PosterInput;
        if (room && room.consensus) {
          input = buildRoomPosterInput(
            posterMode === 'personal' && hasPersonalBallot ? 'personal' : 'consensus',
            {
              code: room.code,
              title: room.title,
              tiers: room.tiers,
              items: room.items,
              consensus: room.consensus,
            },
            {
              displayName: room.viewer.displayName ?? 'My Ballot',
              placements: room.viewer.placements,
              placementOrder: personalPlacementOrder,
              participantId: room.viewer.participantId,
            }
          );
        } else if (soloComparison) {
          input =
            soloPosterMode === 'clean' && soloCleanPosterInput
              ? soloCleanPosterInput
              : buildSoloPosterInput(soloComparison, personalPlacementOrder, {
                  tiers: soloTiers,
                });
        } else if (customPosterInput) {
          input = customPosterInput;
        } else {
          return;
        }

        const rendered = await renderPosterCanvas({
          ...input,
          theme: posterTheme,
          format: posterFormat,
        });
        if (!cancelled) {
          setPreviewUrl(rendered.dataUrl);
          setPosterBlob(rendered.blob);
          setFailedExternalCount(rendered.failedExternalImageCount);
        }
      } catch {
        if (!cancelled) setStatusMsg('Could not render PNG preview.');
      } finally {
        if (!cancelled) setRendering(false);
      }
    }

    void build();
    return () => {
      cancelled = true;
    };
    // Depend on stable fields so live reaction polls do not flicker canvas preview
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    customPosterInput,
    hasPersonalBallot,
    open,
    posterFormat,
    posterMode,
    posterTheme,
    roomCode,
    roomRevealedAt,
    roomVotesCast,
    soloCleanPosterInput,
    soloComparison,
    soloPosterMode,
    soloTiers,
  ]);

  const isCleanSoloActive = Boolean(
    !room && ((soloComparison && soloPosterMode === 'clean' && soloCleanPosterInput) || !soloComparison)
  );
  const activeCleanInput = soloCleanPosterInput ?? customPosterInput ?? null;

  const shareUrl = room
    ? `${window.location.origin}/r/${room.code}`
    : soloComparison && soloComparison.packId !== 'custom'
      ? `${window.location.origin}/solo/${soloComparison.packId}`
      : activeCleanInput?.sharePath && activeCleanInput.sharePath.startsWith('/solo/')
        ? `${window.location.origin}${activeCleanInput.sharePath}`
        : window.location.href;

  const summaryText =
    room && room.consensus
      ? buildRoomDiscordSummary(
          {
            code: room.code,
            title: room.title,
            tiers: room.tiers,
            consensus: room.consensus,
          },
          shareUrl
        )
      : soloComparison && !isCleanSoloActive
        ? buildSoloDiscordSummary(soloComparison, shareUrl)
        : `${activeCleanInput?.title ?? soloComparison?.packTitle ?? 'Tier Brawl'} (My Tier List): ${shareUrl}`;

  const headline = room
    ? `Tier Brawl Consensus: ${room.title}. See who dropped the wildest hot take`
    : soloComparison && !isCleanSoloActive
      ? `I scored ${soloComparison.contrarianScore}/100 Contrarian on ${soloComparison.packTitle} (Tier Brawl)`
      : `${activeCleanInput?.title ?? soloComparison?.packTitle ?? 'My Tier List'} (Tier Brawl)`;

  const socialUrls = buildSocialShareUrls(headline, shareUrl);
  const formatSuffix = posterFormat === 'story' ? '-story' : '';
  const soloSlug = soloComparison?.packId ?? activeCleanInput?.codeOrSlug ?? 'custom';
  const soloModeSuffix = soloComparison && isCleanSoloActive ? '-clean' : '';
  const filename = room
    ? `tierbrawl-${room.code.toLowerCase()}-${posterMode}${formatSuffix}.png`
    : `tierbrawl-solo-${soloSlug}${soloModeSuffix}${formatSuffix}.png`;

  const flashStatus = (msg: string) => {
    setStatusMsg('');
    requestAnimationFrame(() => setStatusMsg(msg));
  };

  const handleCopyPng = async () => {
    if (!posterBlob) return;
    const ok = await copyPngBlobToClipboard(posterBlob);
    sendTelemetry('share.copy_png', {
      roomCode: room?.code,
      packId: soloComparison?.packId,
      meta: { mode: posterMode, theme: posterTheme, format: posterFormat, ok },
    });
    flashStatus(
      ok
        ? 'PNG poster copied. Paste straight into Discord, X, or iMessage.'
        : 'Clipboard image copy unavailable in this browser. Use Download PNG below.'
    );
  };

  const handleDownloadPng = () => {
    if (!posterBlob) return;
    downloadPngBlob(posterBlob, filename);
    sendTelemetry('share.download_png', {
      roomCode: room?.code,
      packId: soloComparison?.packId,
      meta: { mode: posterMode, theme: posterTheme, format: posterFormat },
    });
    flashStatus(`Downloaded ${filename}`);
  };

  const handleNativeShare = async () => {
    if (!posterBlob) return;
    const ok = await sharePosterNative(posterBlob, filename, headline, summaryText, shareUrl);
    sendTelemetry('share.native', {
      roomCode: room?.code,
      packId: soloComparison?.packId,
      meta: { mode: posterMode, ok },
    });
    if (ok) flashStatus('Shared via device share sheet.');
  };

  const handleCopyText = async () => {
    const ok = await copyTextToClipboard(summaryText);
    sendTelemetry('share.copy_summary', {
      roomCode: room?.code,
      packId: soloComparison?.packId,
      meta: { ok },
    });
    flashStatus(ok ? 'Discord / iMessage text summary copied.' : 'Copy failed.');
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog share-dialog"
      aria-labelledby="share-dialog-title"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog-header">
        <div className="dialog-title-wrap">
          <span className="dialog-eyebrow">
            <Share2 size={13} aria-hidden="true" /> POSTER EXPORT
          </span>
          <h1 id="share-dialog-title">Share Poster</h1>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={onClose}
          aria-label="Close share dialog"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body share-body">
        {room && hasPersonalBallot && (
          <div className="segmented-tabs" role="tablist" aria-label="Poster export mode">
            <button
              type="button"
              role="tab"
              aria-selected={posterMode === 'consensus'}
              className={`seg-tab ${posterMode === 'consensus' ? 'is-active' : ''}`}
              onClick={() => setPosterMode('consensus')}
            >
              Group Consensus + Superlatives
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={posterMode === 'personal'}
              className={`seg-tab ${posterMode === 'personal' ? 'is-active' : ''}`}
              onClick={() => setPosterMode('personal')}
            >
              My Ballot (&ldquo;Roast My Tiers&rdquo;)
            </button>
          </div>
        )}

        {hasSoloModeSwitch && (
          <div className="segmented-tabs" role="tablist" aria-label="Solo poster export mode">
            <button
              type="button"
              role="tab"
              aria-selected={soloPosterMode === 'crowd'}
              className={`seg-tab ${soloPosterMode === 'crowd' ? 'is-active' : ''}`}
              onClick={() => setSoloPosterMode('crowd')}
            >
              My Ballot vs. Crowd
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={soloPosterMode === 'clean'}
              className={`seg-tab ${soloPosterMode === 'clean' ? 'is-active' : ''}`}
              onClick={() => setSoloPosterMode('clean')}
            >
              Clean Ballot
            </button>
          </div>
        )}

        <div className="share-options-row">
          <div className="mini-seg" role="group" aria-label="Poster format">
            <button
              type="button"
              className={`mini-seg-btn ${posterFormat === 'feed' ? 'is-active' : ''}`}
              onClick={() => setPosterFormat('feed')}
            >
              Full Board (Feed)
            </button>
            <button
              type="button"
              className={`mini-seg-btn ${posterFormat === 'story' ? 'is-active' : ''}`}
              onClick={() => setPosterFormat('story')}
            >
              Story Card (9:16)
            </button>
          </div>

          <div className="mini-seg" role="group" aria-label="Poster theme">
            <button
              type="button"
              className={`mini-seg-btn ${posterTheme === 'dark' ? 'is-active' : ''}`}
              onClick={() => setPosterTheme('dark')}
            >
              Dark Studio
            </button>
            <button
              type="button"
              className={`mini-seg-btn ${posterTheme === 'light' ? 'is-active' : ''}`}
              onClick={() => setPosterTheme('light')}
            >
              Light Print
            </button>
          </div>
        </div>

        <div className="poster-preview-box">
          {rendering ? (
            <div className="poster-loading">
              Rendering {posterFormat === 'story' ? '1080×1920 Story' : '1200px PNG'} Poster…
            </div>
          ) : previewUrl ? (
            <img src={previewUrl} alt="Generated Tier Brawl tier-list poster" />
          ) : (
            <div className="poster-loading">Preview unavailable</div>
          )}
        </div>

        {failedExternalCount > 0 && (
          <p className="field-hint" role="note">
            {failedExternalCount} external image URL{failedExternalCount === 1 ? '' : 's'} blocked
            browser PNG export. Upload or paste images directly to include them.
          </p>
        )}

        <div className="share-primary-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!posterBlob || rendering}
            onClick={() => void handleCopyPng()}
          >
            <Copy size={16} aria-hidden="true" />
            <span>Copy PNG Poster</span>
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            disabled={!posterBlob || rendering}
            onClick={handleDownloadPng}
          >
            <Download size={16} aria-hidden="true" />
            <span>Download PNG</span>
          </button>

          {canNativeShareFiles() && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!posterBlob || rendering}
              onClick={() => void handleNativeShare()}
            >
              <Share2 size={16} aria-hidden="true" />
              <span>Share Sheet</span>
            </button>
          )}
        </div>

        <div className="share-status-live" role="status" aria-live="polite">
          {statusMsg && (
            <span className="status-pill-inline">
              <Check size={14} aria-hidden="true" /> {statusMsg}
            </span>
          )}
        </div>

        <div className="share-secondary-grid">
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleCopyText()}>
            <Copy size={14} aria-hidden="true" />
            <span>Copy Discord / iMessage Summary</span>
          </button>

          {onRematch && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={rematchBusy}
              onClick={onRematch}
            >
              <RotateCcw size={14} aria-hidden="true" />
              <span>{rematchBusy ? 'Cloning…' : '1-Click Rematch / Clone'}</span>
            </button>
          )}
        </div>

        <div className="social-intents">
          <a
            href={socialUrls.x}
            target="_blank"
            rel="noopener noreferrer"
            className="social-chip"
            onClick={() => sendTelemetry('share.social_click', { roomCode: room?.code, meta: { network: 'x' } })}
          >
            <span>Post to X</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>
          <a
            href={socialUrls.whatsapp}
            target="_blank"
            rel="noopener noreferrer"
            className="social-chip"
            onClick={() => sendTelemetry('share.social_click', { roomCode: room?.code, meta: { network: 'whatsapp' } })}
          >
            <span>WhatsApp</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>
          <a
            href={socialUrls.imessage}
            className="social-chip"
            onClick={() => sendTelemetry('share.social_click', { roomCode: room?.code, meta: { network: 'imessage' } })}
          >
            <span>iMessage / SMS</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>
          <a
            href={socialUrls.reddit}
            target="_blank"
            rel="noopener noreferrer"
            className="social-chip"
            onClick={() => sendTelemetry('share.social_click', { roomCode: room?.code, meta: { network: 'reddit' } })}
          >
            <span>Reddit</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        </div>
        <p className="share-paste-tip">
          Tip: Click <strong>Copy PNG Poster</strong> first, then press <strong>Ctrl+V</strong> /{' '}
          <strong>Cmd+V</strong> directly into Discord, X, or iMessage.
        </p>
      </div>
    </dialog>
  );
}
