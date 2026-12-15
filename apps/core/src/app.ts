import { randomUUID } from 'node:crypto';
import { createBus } from '@rf/bus';
import { handleError, newCorrelationId, registerSecret, type Env, type Logger } from '@rf/common';
import { NapCatAdmin, OneBotClient, ensureOneBotServer, renderQr, waitForLogin } from '@rf/napcat';
import { SUBJECTS, parseManifest, parseOutMessage, runService, type Endpoint, type RunningService } from '@rf/sdk';
import { Authorizer, RateLimiter } from './authz.js';
import type { CoreConfig } from './config.js';
import { Dispatcher } from './dispatcher.js';
import { EndpointResolver, hostPortOf } from './endpoints.js';
import { loadService } from './loader.js';
import { ServiceRegistry } from './registry.js';

const SEND_GAP_MS = 400;
const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });

export interface RunningCore {
  stop(): Promise<void>;
}

/** Keeps outgoing QQ messages from bursting (QQ throttles/flags bursts). */
function makePacer(gapMs: number): () => Promise<void> {
  let next = 0;
  return async () => {
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + gapMs;
    if (at > now) await sleep(at - now);
  };
}

export async function startCore(cfg: CoreConfig, env: Env, log: Logger): Promise<RunningCore> {
  registerSecret(cfg.onebotToken);
  registerSecret(cfg.napcatWebuiToken);
  registerSecret(cfg.natsToken);

  const bus = await createBus({ natsUrl: cfg.natsUrl, natsToken: cfg.natsToken, onError: (e) => handleError(e, { logger: log, scope: 'bus' }) });
  const registry = new ServiceRegistry(log, Date.now, (e) => handleError(e, { logger: log, scope: 'registry' }));
  await bus.subscribe(SUBJECTS.announce, (raw) => registry.register(parseManifest(raw)));

  const platformHosts: Endpoint[] = [hostPortOf(cfg.onebotUrl, 3001), hostPortOf(cfg.napcatUrl, 6099), cfg.natsUrl ? hostPortOf(cfg.natsUrl, 4222) : undefined].filter(
    (e): e is Endpoint => e !== undefined,
  );
  const resolver = new EndpointResolver(() => [...platformHosts, ...registry.networkNeeds()]);
  await bus.respond(SUBJECTS.endpoints, async () => ({ endpoints: await resolver.resolve() }));

  const dispatcher = new Dispatcher(registry, new Authorizer(cfg.allowedUsers, cfg.allowedGroups), new RateLimiter(), bus);

  // QQ side
  const client: OneBotClient = new OneBotClient(cfg.onebotUrl, cfg.onebotToken, {
    onOpen: () => log.info('onebot connected'),
    onError: (e) => {
      handleError(e, { logger: log, scope: 'onebot' });
    },
    onMessage: async (msg) => {
      const cid = newCorrelationId();
      try {
        const reply = await dispatcher.handle(msg, cid);
        if (reply !== null) client.send(msg, reply);
      } catch (e) {
        const h = handleError(e, { logger: log, scope: 'dispatch', correlationId: cid });
        // Unauthorized senders get no response at all.
        if (!(e instanceof Error && 'code' in e && e.code === 'AUTH_FORBIDDEN')) client.send(msg, h.userMessage);
      }
    },
  });

  // Durable outbound queue: survives QQ reconnects and core restarts. Malformed items are dropped, not retried.
  const pace = makePacer(SEND_GAP_MS);
  const stopOut = await bus.consume(SUBJECTS.outSend, 'core-out', async (raw) => {
    let msg;
    try {
      msg = parseOutMessage(raw);
    } catch (e) {
      handleError(e, { logger: log, scope: 'outbound' });
      return;
    }
    await pace();
    client.send(msg.target, msg.text);
  });

  // Services that run inside this process (everything else attaches over NATS as a worker).
  const running: RunningService[] = [];
  for (const name of cfg.services) {
    try {
      running.push(await runService(await loadService(name), { bus, logger: log, env }));
    } catch (e) {
      handleError(e, { logger: log, scope: `service:${name}` });
    }
  }
  await bus.publish(SUBJECTS.discover, {});

  // NapCat side: QR login, OneBot provisioning, and re-login if QQ gets logged out.
  const ac = new AbortController();
  const admin = new NapCatAdmin(cfg.napcatUrl, cfg.napcatWebuiToken);
  const supervisor = superviseNapCat({ admin, client, cfg, log, signal: ac.signal });

  log.info('core started', { services: cfg.services, bus: cfg.natsUrl ? 'nats' : 'memory', run: randomUUID().slice(0, 8) });

  return {
    stop: async () => {
      ac.abort();
      await supervisor.catch(() => undefined);
      client.close();
      for (const s of running) await s.stop().catch(() => undefined);
      await stopOut().catch(() => undefined);
      await bus.close().catch(() => undefined);
    },
  };
}

async function superviseNapCat(o: { admin: NapCatAdmin; client: OneBotClient; cfg: CoreConfig; log: Logger; signal: AbortSignal }): Promise<void> {
  const { admin, client, cfg, log, signal } = o;
  let connected = false;
  while (!signal.aborted) {
    await waitForLogin(admin, {
      log,
      signal,
      onQr: async (url) => {
        const qr = await renderQr(url);
        process.stdout.write(`\n=== Scan with mobile QQ to log in (refreshes automatically) ===\n${qr}\n${url}\n\n`);
        log.info('qq login qr shown');
      },
    });
    if (signal.aborted) return;
    try {
      if (await ensureOneBotServer(admin, { token: cfg.onebotToken, port: cfg.onebotPort })) log.info('NapCat OneBot server configured');
    } catch (e) {
      handleError(e, { logger: log, scope: 'napcat:provision' });
    }
    log.info('qq logged in');
    if (!connected) {
      client.connect();
      connected = true;
    }
    while (!signal.aborted) {
      await sleep(cfg.statusIntervalMs, signal);
      try {
        const st = await admin.status();
        if (!st.isLogin || st.isOffline) {
          log.warn('qq session lost, scan again');
          break;
        }
      } catch {
        // NapCat restarting; the next poll or waitForLogin deals with it.
      }
    }
  }
}
