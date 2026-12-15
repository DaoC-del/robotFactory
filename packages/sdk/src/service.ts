import { randomUUID } from 'node:crypto';
import type { Bus, Unsubscribe } from '@rf/bus';
import { handleError, type ChatTarget, type Env, type Logger } from '@rf/common';
import {
  ANNOUNCE_INTERVAL_MS,
  SUBJECTS,
  parseHandleRequest,
  parseManifest,
  type Endpoint,
  type HandleRequest,
  type HandleResponse,
  type OutMessage,
  type ServiceManifest,
  type Trigger,
} from './protocol.js';

/** What a service can do. It never sees QQ, NapCat, tokens or the bus wiring. */
export interface ServiceContext {
  readonly name: string;
  readonly log: Logger;
  /** Process environment (secrets: use `<NAME>_FILE`). Each service reads only its own keys. */
  readonly env: Env;
  /** Send a QQ message later/proactively. Durable: survives a QQ reconnect or core restart. */
  send(target: ChatTarget, text: string): Promise<void>;
  /** Ask the platform which hosts it talks to (already resolved to IPs), e.g. for network allow-lists. */
  platformEndpoints(): Promise<Endpoint[]>;
}

export type ServiceCall = HandleRequest;
export type ServiceResult = string | { reply?: string } | undefined | void;

export interface ServiceDefinition {
  name: string;
  version: string;
  description: string;
  triggers: Trigger[];
  network?: Endpoint[];
  /** Runs once before the service starts answering. May start timers/background jobs. */
  start?(ctx: ServiceContext): void | Promise<void>;
  stop?(): void | Promise<void>;
  /**
   * Answer a matched trigger. Return a string (or `{reply}`) to reply, nothing to stay silent.
   * Long jobs: reply "accepted" now and report later with `ctx.send`.
   */
  handle(call: ServiceCall, ctx: ServiceContext): ServiceResult | Promise<ServiceResult>;
}

/** Identity helper: gives services type checking and a single, obvious export shape. */
export function defineService(def: ServiceDefinition): ServiceDefinition {
  return def;
}

export interface RunningService {
  readonly manifest: ServiceManifest;
  stop(): Promise<void>;
}

export interface RunOptions {
  bus: Bus;
  logger: Logger;
  env: Env;
}

/** Runs a service on a bus. Same code path in-process (core) and as a standalone worker. */
export async function runService(def: ServiceDefinition, opts: RunOptions): Promise<RunningService> {
  const manifest = parseManifest({
    name: def.name,
    version: def.version,
    description: def.description,
    triggers: def.triggers,
    network: def.network ?? [],
  });
  const log = opts.logger;
  const ctx: ServiceContext = {
    name: manifest.name,
    log,
    env: opts.env,
    send: async (target, text) => {
      const msg: OutMessage = { id: randomUUID(), source: manifest.name, target, text };
      await opts.bus.enqueue(SUBJECTS.outSend, msg);
    },
    platformEndpoints: async () => {
      const r = (await opts.bus.request(SUBJECTS.endpoints, {}, 5000)) as { endpoints?: Endpoint[] };
      return Array.isArray(r.endpoints) ? r.endpoints : [];
    },
  };

  const unsubs: Unsubscribe[] = [];
  unsubs.push(
    await opts.bus.respond(SUBJECTS.handle(manifest.name), async (raw): Promise<HandleResponse> => {
      const req = parseHandleRequest(raw);
      try {
        const out = await def.handle(req, ctx);
        const reply = typeof out === 'string' ? out : out?.reply;
        return reply === undefined ? {} : { reply };
      } catch (e) {
        handleError(e, { logger: log, scope: `service:${manifest.name}`, correlationId: req.cid });
        throw e;
      }
    }),
  );

  const announce = (): void => {
    opts.bus.publish(SUBJECTS.announce, manifest).catch((e) => handleError(e, { logger: log, scope: `service:${manifest.name}:announce` }));
  };
  unsubs.push(await opts.bus.subscribe(SUBJECTS.discover, announce));

  await def.start?.(ctx);
  announce();
  const timer = setInterval(announce, ANNOUNCE_INTERVAL_MS);
  timer.unref();
  log.info('service started', { service: manifest.name, version: manifest.version });

  return {
    manifest,
    stop: async () => {
      clearInterval(timer);
      for (const u of unsubs) await u().catch(() => undefined);
      await def.stop?.();
      log.info('service stopped', { service: manifest.name });
    },
  };
}
