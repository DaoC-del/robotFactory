import { TimeoutError, connect, type NatsConnection, type Subscription } from '@nats-io/transport-node';
import { AckPolicy, RetentionPolicy, StorageType, jetstream, jetstreamManager, type JetStreamClient, type JetStreamManager } from '@nats-io/jetstream';
import { BusError } from '@rf/common';
import { assertQueueSubject, throwIfHandlerFailed } from './memory.js';
import { HANDLER_FAILED_KEY, type Bus, type Handler, type Responder, type Unsubscribe } from './types.js';

const STREAM = 'RF_QUEUE';
const RESPONDER_QUEUE = 'rf-responders';
const NS_PER_MS = 1_000_000;

export interface NatsBusOptions {
  url: string;
  token?: string;
  /** Delay before a failed queue message is redelivered. */
  redeliverDelayMs?: number;
  maxDeliveries?: number;
  onError?: (err: unknown) => void;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const encode = (data: unknown): Uint8Array => enc.encode(JSON.stringify(data ?? null));

function decode(raw: Uint8Array): unknown {
  try {
    return JSON.parse(dec.decode(raw));
  } catch (cause) {
    throw new BusError('invalid JSON on bus', { cause }, 'BUS_HANDLER_FAILED');
  }
}

function isTimeout(e: unknown): boolean {
  return e instanceof TimeoutError || (e instanceof Error && e.cause instanceof TimeoutError);
}

export class NatsBus implements Bus {
  private readonly subs = new Set<Subscription>();
  private readonly closers = new Set<() => Promise<void>>();

  private constructor(
    private readonly nc: NatsConnection,
    private readonly js: JetStreamClient,
    private readonly jsm: JetStreamManager,
    private readonly opts: NatsBusOptions,
  ) {}

  static async connect(opts: NatsBusOptions): Promise<NatsBus> {
    try {
      const nc = await connect({
        servers: opts.url,
        name: 'robot-factory',
        maxReconnectAttempts: -1,
        ...(opts.token === undefined ? {} : { token: opts.token }),
      });
      const jsm = await jetstreamManager(nc);
      const js = jetstream(nc);
      try {
        await jsm.streams.info(STREAM);
      } catch {
        await jsm.streams.add({
          name: STREAM,
          subjects: ['rf.q.>'],
          retention: RetentionPolicy.Workqueue,
          storage: StorageType.File,
          max_age: 24 * 3600 * 1000 * NS_PER_MS,
        });
      }
      return new NatsBus(nc, js, jsm, opts);
    } catch (cause) {
      throw new BusError('cannot connect to NATS', { cause, context: { url: opts.url } });
    }
  }

  async publish(subject: string, data: unknown): Promise<void> {
    try {
      this.nc.publish(subject, encode(data));
      await Promise.resolve();
    } catch (cause) {
      throw new BusError('publish failed', { cause, context: { subject } });
    }
  }

  subscribe(subject: string, handler: Handler): Promise<Unsubscribe> {
    const sub = this.nc.subscribe(subject, {
      callback: (err, msg) => {
        if (err) return this.opts.onError?.(err);
        Promise.resolve()
          .then(() => handler(decode(msg.data), subject))
          .catch((e) => this.opts.onError?.(e));
      },
    });
    return Promise.resolve(this.track(sub));
  }

  async request(subject: string, data: unknown, timeoutMs: number): Promise<unknown> {
    let reply;
    try {
      reply = await this.nc.request(subject, encode(data), { timeout: timeoutMs });
    } catch (cause) {
      if (isTimeout(cause)) throw new BusError(`request to ${subject} timed out`, { cause, context: { subject } }, 'BUS_TIMEOUT');
      throw new BusError(`request to ${subject} failed`, { cause, context: { subject } });
    }
    return throwIfHandlerFailed(subject, decode(reply.data));
  }

  respond(subject: string, responder: Responder): Promise<Unsubscribe> {
    const sub = this.nc.subscribe(subject, {
      queue: RESPONDER_QUEUE,
      callback: (err, msg) => {
        if (err) return this.opts.onError?.(err);
        Promise.resolve()
          .then(() => responder(decode(msg.data)))
          .then(
            (r) => msg.respond(encode(r)),
            (e) => {
              this.opts.onError?.(e);
              msg.respond(encode({ [HANDLER_FAILED_KEY]: true }));
            },
          )
          .catch((e) => this.opts.onError?.(e));
      },
    });
    return Promise.resolve(this.track(sub));
  }

  async enqueue(subject: string, data: unknown): Promise<void> {
    assertQueueSubject(subject);
    try {
      await this.js.publish(subject, encode(data));
    } catch (cause) {
      throw new BusError('enqueue failed', { cause, context: { subject } });
    }
  }

  async consume(subject: string, durable: string, handler: (data: unknown) => Promise<void>): Promise<Unsubscribe> {
    assertQueueSubject(subject);
    const delay = this.opts.redeliverDelayMs ?? 5000;
    try {
      await this.jsm.consumers.add(STREAM, {
        durable_name: durable,
        ack_policy: AckPolicy.Explicit,
        filter_subject: subject,
        max_deliver: this.opts.maxDeliveries ?? 20,
        ack_wait: 30_000 * NS_PER_MS,
      });
      const consumer = await this.js.consumers.get(STREAM, durable);
      const messages = await consumer.consume();
      void (async () => {
        for await (const m of messages) {
          try {
            await handler(decode(m.data));
            m.ack();
          } catch (e) {
            this.opts.onError?.(e);
            m.nak(delay);
          }
        }
      })().catch((e) => this.opts.onError?.(e));
      const close = async (): Promise<void> => {
        await messages.close();
        this.closers.delete(close);
      };
      this.closers.add(close);
      return close;
    } catch (cause) {
      throw new BusError('consume failed', { cause, context: { subject, durable } });
    }
  }

  async close(): Promise<void> {
    for (const c of [...this.closers]) await c().catch(() => undefined);
    await this.nc.drain().catch(() => undefined);
  }

  private track(sub: Subscription): Unsubscribe {
    this.subs.add(sub);
    return () => {
      this.subs.delete(sub);
      sub.unsubscribe();
      return Promise.resolve();
    };
  }
}
