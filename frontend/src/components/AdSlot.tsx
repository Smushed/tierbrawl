import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Crosshair, Flame } from 'lucide-react';
import { useAuth } from '../lib/authContext';

interface AdSlotProps {
  variant: 'leaderboard' | 'rectangle';
  placement: string;
}

declare global {
  interface Window {
    adsbygoogle?: unknown[];
  }
}

export function AdSlot({ variant, placement }: AdSlotProps) {
  const { config, loading, privacy } = useAuth();
  const pushedRef = useRef(false);

  const clientId = config?.adsense.clientId ?? null;
  const slotId =
    variant === 'leaderboard'
      ? config?.adsense.leaderboardSlot ?? null
      : config?.adsense.rectangleSlot ?? null;

  const browserGpc =
    typeof navigator !== 'undefined' &&
    Boolean((navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl);

  // Honor CCPA/CPRA/GPC Do Not Sell opt-out and wait until privacy state loads before rendering AdSense
  const isLiveAd = Boolean(
    !loading &&
      config?.adsense.enabled &&
      clientId &&
      slotId &&
      !privacy.doNotSell &&
      !browserGpc
  );
  const showHostPromo = variant === 'rectangle' || placement.startsWith('solo');

  useEffect(() => {
    if (!isLiveAd || pushedRef.current) return;
    pushedRef.current = true;
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch {
      // AdSense script not ready or blocked
    }
  }, [isLiveAd]);

  return (
    <aside
      className={`ad-slot ad-slot-${variant}`}
      aria-label="Sponsored placement"
      data-placement={placement}
    >
      {isLiveAd ? (
        <ins
          className="adsbygoogle"
          style={{ display: 'block', width: '100%', height: '100%' }}
          data-ad-client={clientId!}
          data-ad-slot={slotId!}
          data-ad-format={variant === 'leaderboard' ? 'horizontal' : 'rectangle'}
          data-full-width-responsive="true"
        />
      ) : (
        <div className="house-sponsor">
          <div className="house-sponsor-copy">
            <span className="house-badge">TIER BRAWL STUDIO</span>
            {!showHostPromo ? (
              <p>
                <strong>Test your takes solo right now.</strong> Rank 25+ curated contenders and see
                your Contrarian Index vs. the global crowd.
              </p>
            ) : (
              <p>
                <strong>Run a live war room for your group chat.</strong> Zero signup for invited
                friends — 100% blind until reveal.
              </p>
            )}
          </div>
          <Link
            to={!showHostPromo ? '/solo/fast-food-chains' : '/create'}
            className="btn btn-secondary btn-sm house-sponsor-cta"
          >
            {!showHostPromo ? (
              <>
                <Crosshair size={14} aria-hidden="true" />
                <span>Play Solo vs Crowd</span>
              </>
            ) : (
              <>
                <Flame size={14} aria-hidden="true" />
                <span>Launch War Room</span>
              </>
            )}
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </div>
      )}
    </aside>
  );
}
