import { useEffect, useState, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import {
  PASS_TIER_KEY,
  type RoomPublicResponse,
  type SoloCrowdComparison,
  type TierConfig,
} from '../../../shared/types';
import '../styles/reveal.css';
import { sendTelemetry } from '../lib/api';
import type { PosterFormat, PosterInput } from '../lib/posterCanvas';
import {
  buildRoomDiscordSummary,
  buildSoloDiscordSummary,
  canNativeShareFiles,
  copyPngBlobToClipboard,
  copyTextToClipboard,
  downloadPngBlob,
  sharePosterNative,
  stripDiscordMarkdown,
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
  shareUrlOverride?: string;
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
  shareUrlOverride,
  onRematch,
  rematchBusy = false,
}: ShareModalProps) {
  const dialogRef = useNativeDialog(open, onClose);

  const hasPersonalBallot = Boolean(
    room?.viewer.participantId &&
      Object.values(room.viewer.placements).some((v) => Boolean(v) && v !== PASS_TIER_KEY)
  );
  const hostParticipant = room?.participants.find((p) => p.isHost) ?? null;
  const hasNonHostBallot = Boolean(
    hostParticipant &&
      room?.participants.some(
        (p) =>
          p.id !== hostParticipant.id &&
          p.placements &&
          Object.values(p.placements).some((v) => Boolean(v) && v !== PASS_TIER_KEY)
      )
  );
  const hasSharedHostChatItem = Boolean(
    room?.consensus &&
      hostParticipant?.placements &&
      Object.entries(hostParticipant.placements).some(([itemId, val]) => {
        if (!val || val === PASS_TIER_KEY) return false;
        const consItem = room.consensus?.itemsById[itemId];
        return Boolean(
          consItem && consItem.votes.some((v) => v.participantId !== hostParticipant.id)
        );
      })
  );
  const hasHostVsChat = Boolean(hasNonHostBallot && hasSharedHostChatItem);
  const hasSoloModeSwitch = Boolean(!room && soloComparison && soloCleanPosterInput);
  const [posterMode, setPosterMode] = useState<'consensus' | 'personal' | 'host-vs-chat'>(
    'consensus'
  );
  const [soloPosterMode, setSoloPosterMode] = useState<'crowd' | 'clean'>('crowd');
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
  const roomPackId = room?.packId ?? null;
  const roomRevealedAt = room?.revealedAt ?? null;
  const roomVotesCast = room?.consensus?.totalVotesCast ?? 0;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setRendering(true);
    setStatusMsg('');

    async function build() {
      try {
        const posterMod = await import('../lib/posterCanvas');
        if (cancelled) return;
        let input: PosterInput;
        if (room && room.consensus) {
          const effectiveRoomMode: 'consensus' | 'personal' | 'host-vs-chat' =
            posterMode === 'host-vs-chat' && hasHostVsChat
              ? 'host-vs-chat'
              : posterMode === 'personal' && hasPersonalBallot
                ? 'personal'
                : 'consensus';
          input = posterMod.buildRoomPosterInput(
            effectiveRoomMode,
            {
              code: room.code,
              title: room.title,
              packId: room.packId,
              tiers: room.tiers,
              items: room.items,
              consensus: room.consensus,
            },
            {
              displayName: room.viewer.displayName ?? 'My Ballot',
              placements: room.viewer.placements,
              placementOrder: personalPlacementOrder,
              participantId: room.viewer.participantId,
            },
            hostParticipant?.placements
              ? {
                  displayName: hostParticipant.displayName,
                  placements: hostParticipant.placements,
                  placementOrder: hostParticipant.placementOrder,
                  participantId: hostParticipant.id,
                }
              : undefined
          );
        } else if (soloComparison) {
          input =
            soloPosterMode === 'clean' && soloCleanPosterInput
              ? soloCleanPosterInput
              : posterMod.buildSoloPosterInput(soloComparison, personalPlacementOrder, {
                  tiers: soloTiers,
                });
        } else if (customPosterInput) {
          input = customPosterInput;
        } else {
          return;
        }

        const rendered = await posterMod.renderPosterCanvas({
          ...input,
          theme: 'dark',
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
    hasHostVsChat,
    hasPersonalBallot,
    open,
    posterFormat,
    posterMode,
    roomCode,
    roomPackId,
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

  const normalizedOverride = shareUrlOverride?.trim()
    ? /^https?:\/\//i.test(shareUrlOverride.trim())
      ? shareUrlOverride.trim()
      : `${window.location.origin}${shareUrlOverride.trim().startsWith('/') ? '' : '/'}${shareUrlOverride.trim()}`
    : null;

  const shareUrl =
    normalizedOverride ??
    (room
      ? `${window.location.origin}/r/${room.code}`
      : soloComparison && soloComparison.packId !== 'custom'
        ? `${window.location.origin}/solo/${soloComparison.packId}`
        : activeCleanInput?.sharePath && activeCleanInput.sharePath.startsWith('/solo/')
          ? `${window.location.origin}${activeCleanInput.sharePath}`
          : window.location.href);

  const rawSummaryText =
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

  const summaryText = stripDiscordMarkdown(rawSummaryText);
  const supportsNativeShare = canNativeShareFiles();
  const preferNativeShare =
    supportsNativeShare &&
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(pointer: coarse)').matches);

  const headline = room
    ? `Tier Brawl Consensus: ${room.title}. See who dropped the wildest hot take`
    : soloComparison && !isCleanSoloActive
      ? `I scored ${soloComparison.contrarianScore}/100 Contrarian on ${soloComparison.packTitle} (Tier Brawl)`
      : `${activeCleanInput?.title ?? soloComparison?.packTitle ?? 'My Tier List'} (Tier Brawl)`;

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
      meta: { mode: posterMode, theme: 'dark', format: posterFormat, ok },
    });
    flashStatus(ok ? 'PNG copied.' : 'Clipboard image copy unavailable — use Download PNG.');
  };

  const handleDownloadPng = () => {
    if (!posterBlob) return;
    downloadPngBlob(posterBlob, filename);
    sendTelemetry('share.download_png', {
      roomCode: room?.code,
      packId: soloComparison?.packId,
      meta: { mode: posterMode, theme: 'dark', format: posterFormat },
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
    if (ok) flashStatus('Shared.');
  };

  const handleCopyText = async () => {
    const ok = await copyTextToClipboard(summaryText);
    sendTelemetry('share.copy_summary', {
      roomCode: room?.code,
      packId: soloComparison?.packId,
      meta: { ok },
    });
    flashStatus(ok ? 'Text summary copied.' : 'Copy failed.');
  };

  const handleTabListKeyDown = <T extends string>(
    event: KeyboardEvent<HTMLButtonElement>,
    options: readonly T[],
    current: T,
    setter: (next: T) => void
  ) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || options.length < 2) {
      return;
    }
    event.preventDefault();
    const curIdx = Math.max(0, options.indexOf(current));
    const nextIdx =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? options.length - 1
          : (curIdx + (event.key === 'ArrowLeft' ? -1 : 1) + options.length) % options.length;
    const next = options[nextIdx]!;
    setter(next);
    const siblings = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
      '[role="tab"]'
    );
    siblings?.[nextIdx]?.focus();
  };

  const roomModeTabs: Array<{ id: 'consensus' | 'personal' | 'host-vs-chat'; label: string }> = [
    { id: 'consensus', label: 'Group Consensus' },
    ...(hasPersonalBallot ? [{ id: 'personal' as const, label: 'My Ballot' }] : []),
    ...(hasHostVsChat ? [{ id: 'host-vs-chat' as const, label: 'Host vs. Chat' }] : []),
  ];
  const roomModeIds = roomModeTabs.map((t) => t.id);

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog share-dialog"
      aria-labelledby="share-dialog-title"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog-header">
        <h2 id="share-dialog-title">Share Poster</h2>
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
        {room && roomModeTabs.length >= 2 && (
          <div
            className="segmented-tabs share-mode-tabs"
            role="tablist"
            aria-label="Poster export mode"
            style={
              roomModeTabs.length > 2
                ? { gridTemplateColumns: `repeat(${roomModeTabs.length}, minmax(0, 1fr))` }
                : undefined
            }
          >
            {roomModeTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={posterMode === tab.id}
                tabIndex={posterMode === tab.id ? 0 : -1}
                className={`seg-tab share-mode-tab ${posterMode === tab.id ? 'is-active' : ''}`}
                onClick={() => setPosterMode(tab.id)}
                onKeyDown={(e) => handleTabListKeyDown(e, roomModeIds, posterMode, setPosterMode)}
                data-share-mode={tab.id}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {hasSoloModeSwitch && (
          <div
            className="segmented-tabs share-mode-tabs"
            role="tablist"
            aria-label="Solo poster export mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={soloPosterMode === 'crowd'}
              tabIndex={soloPosterMode === 'crowd' ? 0 : -1}
              className={`seg-tab share-mode-tab ${soloPosterMode === 'crowd' ? 'is-active' : ''}`}
              onClick={() => setSoloPosterMode('crowd')}
              onKeyDown={(e) =>
                handleTabListKeyDown(e, ['crowd', 'clean'], soloPosterMode, setSoloPosterMode)
              }
            >
              My Ballot vs. Crowd
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={soloPosterMode === 'clean'}
              tabIndex={soloPosterMode === 'clean' ? 0 : -1}
              className={`seg-tab share-mode-tab ${soloPosterMode === 'clean' ? 'is-active' : ''}`}
              onClick={() => setSoloPosterMode('clean')}
              onKeyDown={(e) =>
                handleTabListKeyDown(e, ['crowd', 'clean'], soloPosterMode, setSoloPosterMode)
              }
            >
              Clean Ballot
            </button>
          </div>
        )}

        <div className="share-options-row">
          <div className="mini-seg share-format-switch" role="group" aria-label="Poster format">
            <button
              type="button"
              aria-pressed={posterFormat === 'feed'}
              className={`mini-seg-btn ${posterFormat === 'feed' ? 'is-active' : ''}`}
              onClick={() => setPosterFormat('feed')}
            >
              Full Board (Feed)
            </button>
            <button
              type="button"
              aria-pressed={posterFormat === 'story'}
              className={`mini-seg-btn ${posterFormat === 'story' ? 'is-active' : ''}`}
              onClick={() => setPosterFormat('story')}
            >
              Story Card (9:16)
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
            PNG export.
          </p>
        )}

        <div className="share-primary-actions">
          {preferNativeShare ? (
            <>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!posterBlob || rendering}
                onClick={() => void handleNativeShare()}
              >
                {rendering ? 'Rendering…' : 'Share Sheet'}
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                disabled={!posterBlob || rendering}
                onClick={handleDownloadPng}
              >
                Download PNG
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                disabled={!posterBlob || rendering}
                onClick={() => void handleCopyPng()}
              >
                Copy PNG
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!posterBlob || rendering}
                onClick={() => void handleCopyPng()}
              >
                {rendering ? 'Rendering…' : 'Copy PNG'}
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                disabled={!posterBlob || rendering}
                onClick={handleDownloadPng}
              >
                Download PNG
              </button>

              {supportsNativeShare && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!posterBlob || rendering}
                  onClick={() => void handleNativeShare()}
                >
                  Share Sheet
                </button>
              )}
            </>
          )}
        </div>

        <div className="share-secondary-row">
          <button
            type="button"
            className="btn btn-ghost btn-sm share-copy-text-btn"
            onClick={() => void handleCopyText()}
          >
            Copy Text Summary
          </button>

          <div className="share-status-live" role="status" aria-live="polite">
            {statusMsg && <span className="share-status-text">{statusMsg}</span>}
          </div>
        </div>

        {onRematch && (
          <div className="rematch-footer-bar">
            <span className="mono-dim">Run it back with a fresh room code?</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={rematchBusy}
              onClick={onRematch}
            >
              {rematchBusy ? 'Cloning…' : 'Start Rematch'}
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
}
