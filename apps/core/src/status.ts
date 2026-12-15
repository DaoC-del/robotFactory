import { createBus } from '@rf/bus';
import { NapCatAdmin } from '@rf/napcat';
import { handleError, type Logger } from '@rf/common';
import type { CoreConfig } from './config.js';

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

/** One-shot health report for the whole chain. Exit code 1 if anything needed is not ready. */
export async function runStatus(cfg: CoreConfig, log: Logger, out: (l: string) => void = (l) => process.stdout.write(`${l}\n`)): Promise<boolean> {
  const checks: Check[] = [];
  const admin = new NapCatAdmin(cfg.napcatUrl, cfg.napcatWebuiToken);
  try {
    const st = await admin.status();
    checks.push({ name: 'NapCat WebUI', ok: true, detail: 'reachable' });
    checks.push({ name: 'QQ login', ok: st.isLogin && !st.isOffline, detail: st.isLogin && !st.isOffline ? 'logged in' : `not logged in (${st.phase || 'waiting for QR'}); start the core and scan` });
    if (st.isLogin) {
      const net = ((await admin.getOneBotConfig()).network ?? {}) as { websocketServers?: { name?: unknown; token?: unknown; port?: unknown; enable?: unknown }[] };
      const s = net.websocketServers?.find((x) => x.name === 'bot');
      const ok = s?.enable === true && s.token === cfg.onebotToken && s.port === cfg.onebotPort;
      checks.push({ name: 'OneBot server', ok, detail: ok ? `ws :${cfg.onebotPort}, token matches` : 'missing or token mismatch (the core fixes this on start)' });
    }
  } catch (e) {
    handleError(e, { logger: log, scope: 'status' });
    checks.push({ name: 'NapCat WebUI', ok: false, detail: 'unreachable or rejected credentials' });
  }
  if (cfg.natsUrl) {
    try {
      const bus = await createBus({ natsUrl: cfg.natsUrl, natsToken: cfg.natsToken });
      await bus.close();
      checks.push({ name: 'NATS', ok: true, detail: 'connected, JetStream ready' });
    } catch (e) {
      handleError(e, { logger: log, scope: 'status' });
      checks.push({ name: 'NATS', ok: false, detail: 'cannot connect' });
    }
  } else {
    checks.push({ name: 'NATS', ok: true, detail: 'not configured (in-process bus)' });
  }
  for (const c of checks) out(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name}: ${c.detail}`);
  return checks.every((c) => c.ok);
}
