import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Gamepad2, Radio, Sparkles, Swords } from 'lucide-react';
import { STARTER_PACKS } from '../../../shared/packs';
import {
  detectDiscordActivityContext,
  exchangeDiscordActivityAuth,
  performDiscordHandshake,
  type DiscordHandshakeResult,
} from '../lib/discordActivity';

export function DiscordActivityPage() {
  const context = useMemo(() => detectDiscordActivityContext(), []);
  const [handshake, setHandshake] = useState<DiscordHandshakeResult | null>(null);
  const [authStatus, setAuthStatus] = useState<'idle' | 'exchanging' | 'ready' | 'error'>('idle');
  const [authMessage, setAuthMessage] = useState<string | null>(null);

  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Discord Activity | Tier Brawl';
    return () => {
      document.title = prevTitle;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void performDiscordHandshake(context).then((result) => {
      if (active) setHandshake(result);
    });
    return () => {
      active = false;
    };
  }, [context]);

  useEffect(() => {
    if (!context.code) return;
    let active = true;
    setAuthStatus('exchanging');
    void exchangeDiscordActivityAuth(context.code)
      .then((res) => {
        if (!active) return;
        setAuthStatus('ready');
        setAuthMessage(
          res.displayName
            ? `Signed in for Discord Voice as ${res.displayName}.`
            : `Discord Activity session active (${res.mode}).`
        );
      })
      .catch((err) => {
        if (!active) return;
        setAuthStatus('error');
        setAuthMessage(
          err instanceof Error ? err.message : 'Discord Activity token exchange unavailable.'
        );
      });
    return () => {
      active = false;
    };
  }, [context.code]);

  const statusText =
    authMessage ??
    handshake?.message ??
    (context.isEmbedded
      ? 'Connecting to Discord Voice Channel…'
      : 'Standalone web preview — launch a blind War Room or browse all packs below.');

  return (
    <div className="container page-pad">
      <section className="discord-activity-stage" data-discord-activity-stage>
        <span className="pill pill-blind" data-discord-activity-mode>
          {context.isEmbedded ? (
            <>
              <Radio size={13} aria-hidden="true" /> DISCORD VOICE ACTIVITY
            </>
          ) : (
            <>
              <Gamepad2 size={13} aria-hidden="true" /> DISCORD ACTIVITY PREVIEW
            </>
          )}
        </span>

        <h1>Tier Brawl for Discord Voice</h1>

        <p>
          Rank blind with everyone in your Discord Voice Channel, then trigger a synced F→S
          Showtime Reveal with Wildest Hot Takes, Blind Prop Bets, and instant PNG recaps.
        </p>

        <div className="mono-dim" role="status" aria-live="polite" data-discord-activity-status>
          {authStatus === 'ready' && <Check size={13} aria-hidden="true" />} {statusText}
        </div>

        {context.isEmbedded && (context.channelId || context.instanceId) && (
          <div className="mono-dim" data-discord-activity-meta>
            {context.channelId ? `VC #${context.channelId.slice(0, 10)}` : 'Voice Channel'}
            {context.instanceId ? ` · Session ${context.instanceId.slice(0, 8)}` : ''}
          </div>
        )}

        <div className="empty-state-actions">
          <Link to="/create" className="btn btn-primary">
            <Swords size={15} aria-hidden="true" />
            <span>Launch Web War Room</span>
          </Link>
          <Link to="/packs" className="btn btn-secondary">
            <Sparkles size={15} aria-hidden="true" />
            <span>Browse {STARTER_PACKS.length} Packs</span>
          </Link>
          <Link to="/templates" className="btn btn-ghost">
            <span>Community Templates</span>
          </Link>
        </div>
      </section>
    </div>
  );
}
