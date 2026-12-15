import type { NapCatAdmin } from './admin.js';

export interface OneBotServerSpec {
  token: string;
  port: number;
  name?: string;
}

interface WsServer extends Record<string, unknown> {
  name?: unknown;
}

/**
 * Makes sure NapCat exposes our OneBot WebSocket server with our token, so nobody has to hand-write
 * `onebot11_<qq>.json`. Returns true when NapCat's config had to be changed.
 */
export async function ensureOneBotServer(admin: NapCatAdmin, spec: OneBotServerSpec): Promise<boolean> {
  const name = spec.name ?? 'bot';
  const cfg = await admin.getOneBotConfig();
  const network = (cfg.network ?? {}) as Record<string, unknown>;
  const servers: WsServer[] = Array.isArray(network.websocketServers) ? (network.websocketServers as WsServer[]) : [];
  const current = servers.find((s) => s.name === name);
  const ok =
    current !== undefined &&
    current.enable === true &&
    current.port === spec.port &&
    current.token === spec.token &&
    current.messagePostFormat === 'array' &&
    current.host === '0.0.0.0';
  if (ok) return false;

  const desired: WsServer = {
    ...(current ?? {}),
    enable: true,
    name,
    host: '0.0.0.0',
    port: spec.port,
    messagePostFormat: 'array',
    token: spec.token,
    enableForcePushEvent: true,
    debug: false,
    heartInterval: 30000,
    reportSelfMessage: false,
  };
  const next = { ...cfg, network: { ...network, websocketServers: [...servers.filter((s) => s.name !== name), desired] } };
  await admin.setOneBotConfig(next);
  return true;
}
