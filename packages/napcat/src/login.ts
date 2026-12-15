import QRCode from 'qrcode';
import type { Logger } from '@rf/common';
import type { NapCatAdmin } from './admin.js';

/** Compact terminal QR (half-block characters), scannable straight from `docker compose logs`. */
export function renderQr(url: string): Promise<string> {
  return QRCode.toString(url, { type: 'terminal', small: true });
}

export interface WaitForLoginOptions {
  log: Logger;
  /** Called every time NapCat shows a new QR code. */
  onQr(url: string): void | Promise<void>;
  signal?: AbortSignal;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Blocks until QQ is logged in. Shows each (auto-refreshed) QR code once; survives NapCat restarts. */
export async function waitForLogin(admin: NapCatAdmin, opts: WaitForLoginOptions): Promise<void> {
  const sleep = opts.sleep ?? defaultSleep;
  const pollMs = opts.pollMs ?? 2000;
  let lastQr = '';
  let lastDown = false;
  while (!opts.signal?.aborted) {
    try {
      const st = await admin.status();
      lastDown = false;
      if (st.isLogin && !st.isOffline) return;
      if (st.qrcodeUrl === '') {
        await admin.refreshQr().catch(() => undefined);
      } else if (st.qrcodeUrl !== lastQr) {
        lastQr = st.qrcodeUrl;
        await opts.onQr(st.qrcodeUrl);
      }
    } catch (e) {
      if (!lastDown) opts.log.warn('waiting for NapCat WebUI', { reason: e instanceof Error ? e.message : 'unknown' });
      lastDown = true;
    }
    await sleep(pollMs);
  }
}
