import type { DiscordActivityTokenResponse } from '../../../shared/types';
import { api } from './api';

export interface DiscordActivityContext {
  isEmbedded: boolean;
  inIframe: boolean;
  frameId: string | null;
  instanceId: string | null;
  channelId: string | null;
  guildId: string | null;
  platform: string | null;
  code: string | null;
}

export interface DiscordHandshakeResult {
  status: 'connected' | 'standalone' | 'unavailable';
  message: string;
  context: DiscordActivityContext;
}

function cleanParam(params: URLSearchParams, key: string): string | null {
  const val = params.get(key)?.trim();
  return val ? val.slice(0, 128) : null;
}

export function detectDiscordActivityContext(search?: string): DiscordActivityContext {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== 'undefined'
        ? window.location.search
        : '';
  const params = new URLSearchParams(rawSearch);
  const frameId = cleanParam(params, 'frame_id');
  const instanceId = cleanParam(params, 'instance_id');
  const channelId = cleanParam(params, 'channel_id');
  const guildId = cleanParam(params, 'guild_id');
  const platform = cleanParam(params, 'platform');
  const code = cleanParam(params, 'code');

  let inIframe = false;
  if (typeof window !== 'undefined') {
    try {
      inIframe = window.self !== window.top;
    } catch {
      inIframe = true;
    }
  }

  const isEmbedded = Boolean(frameId && instanceId);
  return {
    isEmbedded,
    inIframe,
    frameId,
    instanceId,
    channelId,
    guildId,
    platform,
    code,
  };
}

/**
 * Performs a graceful Discord Embedded App SDK handshake when launched inside
 * a Discord Voice Channel iframe, falling back cleanly when opened on the open web.
 */
export async function performDiscordHandshake(
  context: DiscordActivityContext
): Promise<DiscordHandshakeResult> {
  if (!context.isEmbedded) {
    return {
      status: 'standalone',
      message: 'Running in standalone web preview mode outside Discord.',
      context,
    };
  }

  if (typeof window === 'undefined' || !context.inIframe || !window.parent) {
    return {
      status: 'connected',
      message: 'Discord Activity parameters detected.',
      context,
    };
  }

  return new Promise<DiscordHandshakeResult>((resolve) => {
    let settled = false;
    const finish = (result: DiscordHandshakeResult) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
      resolve(result);
    };

    const onMessage = (event: MessageEvent) => {
      const origin = event.origin ?? '';
      if (
        origin &&
        origin !== 'https://discord.com' &&
        !origin.endsWith('.discordsays.com') &&
        origin !== window.location.origin
      ) {
        return;
      }
      const data = event.data;
      if (Array.isArray(data) && data[0] === 1) {
        finish({
          status: 'connected',
          message: 'Connected to Discord Voice Activity frame.',
          context,
        });
      }
    };

    window.addEventListener('message', onMessage);
    const timer = window.setTimeout(() => {
      finish({
        status: 'connected',
        message: 'Discord Activity frame active (ready for voice room launch).',
        context,
      });
    }, 900);

    try {
      // Standard Discord Embedded App SDK HANDSHAKE opcode (0)
      window.parent.postMessage(
        [0, { v: 1, encoding: 'json', frame_id: context.frameId }],
        '*'
      );
    } catch {
      finish({
        status: 'unavailable',
        message: 'Could not reach Discord parent frame; web mode remains available.',
        context,
      });
    }
  });
}

export async function exchangeDiscordActivityAuth(
  code: string
): Promise<DiscordActivityTokenResponse> {
  return api.exchangeDiscordActivityCode(code);
}
