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
import type { RoomPublicResponse, SoloCrowdComparison } from '../../../shared/types';
import { sendTelemetry } from '../lib/api';
import {
  buildRoomPosterInput,
  buildSoloPosterInput,
  renderPosterCanvas,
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
  onRematch?: () => void;
  rematchBusy?: boolean;
}

export function ShareModal({
  open,
  onClose,
  room,
  soloComparison,
  onRematch,
  rematchBusy = false,
}: ShareModalProps) {
  const dialogRef = useNativeDialog(open, onClose);

  const hasPersonalBallot = Boolean(
    room?.viewer.participantId && Object.keys(room.viewer.placements).length > 0
  );
  const [posterMode, setPosterMode] = useState<'consensus' | 'personal'>('consensus');
  const [rendering, setRendering] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [posterBlob, setPosterBlob] = useState<Blob | null>(null);
  const [statusMsg, setStatusMsg] = useState<string>('');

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
        let input;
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
              participantId: room.viewer.participantId,
            }
          );
        } else if (soloComparison) {
          input = buildSoloPosterInput(soloComparison);
        } else {
          return;
        }
        const rendered = await renderPosterCanvas(input);
        if (!cancelled) {
          setPreviewUrl(rendered.dataUrl);
          setPosterBlob(rendered.blob);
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
    // Depend only on stable reveal/vote fields so 10s reaction polls do NOT flicker the canvas preview
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPersonalBallot, open, posterMode, roomCode, roomRevealedAt, roomVotesCast, soloComparison]);

  const shareUrl = room
    ? `${window.location.origin}/r/${room.code}`
    : soloComparison
      ? `${window.location.origin}/solo/${soloComparison.packId}`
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
      : soloComparison
        ? buildSoloDiscordSummary(soloComparison, shareUrl)
        : shareUrl;

  const headline = room
    ? `Tier Brawl Consensus: ${room.title} — see who dropped the wildest hot take`
    : soloComparison
      ? `I scored ${soloComparison.contrarianScore}/100 Contrarian on ${soloComparison.packTitle} (Tier Brawl)`
      : 'Tier Brawl Tier List';

  const socialUrls = buildSocialShareUrls(headline, shareUrl);
  const filename = room
    ? `tierbrawl-${room.code.toLowerCase()}-${posterMode}.png`
    : `tierbrawl-solo-${soloComparison?.packId ?? 'board'}.png`;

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
      meta: { mode: posterMode, ok },
    });
    flashStatus(
      ok
        ? 'PNG poster copied to clipboard — paste straight into Discord or iMessage.'
        : 'Clipboard image copy unavailable in this browser — use Download PNG below.'
    );
  };

  const handleDownloadPng = () => {
    if (!posterBlob) return;
    downloadPngBlob(posterBlob, filename);
    sendTelemetry('share.download_png', {
      roomCode: room?.code,
      packId: soloComparison?.packId,
      meta: { mode: posterMode },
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
            <Share2 size={13} aria-hidden="true" /> BROADCAST GRAPHIC EXPORT
          </span>
          <h1 id="share-dialog-title">Share Tier-List Poster</h1>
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

        <div className="poster-preview-box">
          {rendering ? (
            <div className="poster-loading">Rendering 1200px PNG Poster…</div>
          ) : previewUrl ? (
            <img src={previewUrl} alt="Generated Tier Brawl tier-list poster" />
          ) : (
            <div className="poster-loading">Preview unavailable</div>
          )}
        </div>

        <div className="share-primary-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!posterBlob || rendering}
            onClick={() => void handleCopyPng()}
          >
            <Copy size={16} aria-hidden="true" />
            <span>COPY PNG IMAGE</span>
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            disabled={!posterBlob || rendering}
            onClick={handleDownloadPng}
          >
            <Download size={16} aria-hidden="true" />
            <span>DOWNLOAD PNG</span>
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
              className="btn btn-accent btn-sm"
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
      </div>
    </dialog>
  );
}
