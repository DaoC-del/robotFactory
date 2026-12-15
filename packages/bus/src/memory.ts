import { BusError } from '@rf/common';
import { HANDLER_FAILED_KEY, QUEUE_PREFIX, type Bus, type Handler, type Responder, type Unsubscribe } from './types.js';

interface QueueState {
  items: { data: unknown; attempts: number }[];
  consumer: ((data: unknown) => Promise<void>) | undefined;
  draining: boolean;
}

export interface MemoryBusOptions {
  /** Delay before a failed queue message is redelivered. */
  redeliverDelayMs?: number;
  maxDeliveries?: number;
  onError?: (err: unknown) => void;
}

/** JSON round trip so in-memory behaves like a real wire (no shared references, no functions). */
function wire(data: unknown): unknown {
  return data === undefined ? undefined : JSON.parse(JSON.stringify(data));
}

export class MemoryBus implements Bus {
  private readonly subs = new Map<string, Set<Handler>>();
  private readonly responders = new Map<string, Responder[]>();
  private readonly queues = new Map<string, QueueState>();
  private rr = 0;
  private closed = false;
  private readonly redeliverDelayMs: number;
  private readonly maxDeliveries: number;
  private readonly onError: (err: unknown) => void;

  constructor(opts: MemoryBusOptions = {}) {
    this.redeliverDelayMs = opts.redeliverDelayMs ?? 1000;
    this.maxDeliveries = opts.maxDeliveries ?? 20;
    this.onError = opts.onError ?? (() => undefined);
  }

  async publish(subject: string, data: unknown): Promise<void> {
    this.assertOpen();
    const payload = wire(data);
    for (const h of [...(this.subs.get(subject) ?? [])]) {
      queueMicrotask(() => {
        Promise.resolve()
          .then(() => h(wire(payload), subject))
          .catch(this.onError);
      });
    }
    return Promise.resolve();
  }

  async subscribe(subject: string, handler: Handler): Promise<Unsubscribe> {
    this.assertOpen();
    const set = this.subs.get(subject) ?? new Set<Handler>();
    set.add(handler);
    this.subs.set(subject, set);
    return Promise.resolve(() => {
      set.delete(handler);
      return Promise.resolve();
    });
  }

  async request(subject: string, data: unknown, timeoutMs: number): Promise<unknown> {
    this.assertOpen();
    const list = this.responders.get(subject) ?? [];
    if (list.length === 0) throw new BusError(`no responder for ${subject}`, { context: { subject } });
    const responder = list[this.rr++ % list.length] as Responder;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new BusError(`request to ${subject} timed out`, { context: { subject } }, 'BUS_TIMEOUT')), timeoutMs);
    });
    const call = Promise.resolve()
      .then(() => responder(wire(data)))
      .then(
        (r) => wire(r),
        () => ({ [HANDLER_FAILED_KEY]: true }),
      );
    try {
      const reply = await Promise.race([call, timeout]);
      return throwIfHandlerFailed(subject, reply);
    } finally {
      clearTimeout(timer);
    }
  }

  async respond(subject: string, responder: Responder): Promise<Unsubscribe> {
    this.assertOpen();
    const list = this.responders.get(subject) ?? [];
    list.push(responder);
    this.responders.set(subject, list);
    return Promise.resolve(() => {
      const i = list.indexOf(responder);
      if (i >= 0) list.splice(i, 1);
      return Promise.resolve();
    });
  }

  async enqueue(subject: string, data: unknown): Promise<void> {
    this.assertOpen();
    assertQueueSubject(subject);
    const q = this.queue(subject);
    q.items.push({ data: wire(data), attempts: 0 });
    void this.drain(subject);
    return Promise.resolve();
  }

  async consume(subject: string, _durable: string, handler: (data: unknown) => Promise<void>): Promise<Unsubscribe> {
    this.assertOpen();
    assertQueueSubject(subject);
    const q = this.queue(subject);
    q.consumer = handler;
    void this.drain(subject);
    return Promise.resolve(() => {
      if (q.consumer === handler) q.consumer = undefined;
      return Promise.resolve();
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.subs.clear();
    this.responders.clear();
    this.queues.clear();
    return Promise.resolve();
  }

  private queue(subject: string): QueueState {
    let q = this.queues.get(subject);
    if (!q) {
      q = { items: [], consumer: undefined, draining: false };
      this.queues.set(subject, q);
    }
    return q;
  }

  private async drain(subject: string): Promise<void> {
    const q = this.queue(subject);
    if (q.draining) return;
    q.draining = true;
    try {
      while (!this.closed && q.consumer && q.items.length > 0) {
        const item = q.items.shift();
        if (!item) break;
        item.attempts++;
        try {
          await q.consumer(wire(item.data));
        } catch (e) {
          this.onError(e);
          if (item.attempts < this.maxDeliveries) {
            setTimeout(() => {
              q.items.push(item);
              void this.drain(subject);
            }, this.redeliverDelayMs).unref();
          }
        }
      }
    } finally {
      q.draining = false;
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new BusError('bus is closed');
  }
}

export function assertQueueSubject(subject: string): void {
  if (!subject.startsWith(QUEUE_PREFIX)) throw new BusError(`queue subject must start with ${QUEUE_PREFIX}`, { context: { subject } });
}

export function throwIfHandlerFailed(subject: string, reply: unknown): unknown {
  if (reply !== null && typeof reply === 'object' && HANDLER_FAILED_KEY in reply) {
    throw new BusError(`responder for ${subject} failed`, { context: { subject } }, 'BUS_HANDLER_FAILED');
  }
  return reply;
}
