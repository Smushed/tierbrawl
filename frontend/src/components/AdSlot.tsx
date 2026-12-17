import { useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { getDailySpotlight } from '../../../shared/suggestions';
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
  const dailySoloHref = useMemo(() => `/solo/${getDailySpotlight().pack.slug}`, []);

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
  const showCustomBuilder =
    variant === 'rectangle' ||
    placement.startsWith('home') ||
    placement.startsWith('packs') ||
    placement.startsWith('solo');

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
            <span className="house-sponsor-kicker">
              {showCustomBuilder ? 'CUSTOM BOARD' : 'SOLO BENCHMARK'}
            </span>
            <strong className="house-sponsor-headline">
              {showCustomBuilder
                ? 'Paste any list to rank inside jokes, coworkers, or group-chat chaos.'
                : 'See how far your taste drifts from the global crowd.'}
            </strong>
          </div>
          <Link
            to={showCustomBuilder ? '/create?custom=1' : dailySoloHref}
            className="btn btn-primary btn-sm house-sponsor-cta"
          >
            <span>{showCustomBuilder ? 'Build Custom Board' : 'Play Solo'}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </div>
      )}
    </aside>
  );
}
