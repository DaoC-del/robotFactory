export type Unsubscribe = () => Promise<void>;

/** Payloads are plain JSON values; receivers must validate them (they are untrusted). */
export type Handler = (data: unknown, subject: string) => void | Promise<void>;
export type Responder = (data: unknown) => unknown | Promise<unknown>;

/**
 * The only messaging surface the rest of the system sees. Two implementations:
 * MemoryBus (single process, no dependencies) and NatsBus (NATS + JetStream).
 *
 * - publish/subscribe: fire-and-forget fan-out (every subscriber gets it).
 * - request/respond: RPC; one responder per request (load-balanced).
 * - enqueue/consume: DURABLE work queue; a message is redelivered until its handler resolves.
 *   Queue subjects must start with `rf.q.`.
 */
export interface Bus {
  publish(subject: string, data: unknown): Promise<void>;
  subscribe(subject: string, handler: Handler): Promise<Unsubscribe>;
  request(subject: string, data: unknown, timeoutMs: number): Promise<unknown>;
  respond(subject: string, responder: Responder): Promise<Unsubscribe>;
  enqueue(subject: string, data: unknown): Promise<void>;
  consume(subject: string, durable: string, handler: (data: unknown) => Promise<void>): Promise<Unsubscribe>;
  close(): Promise<void>;
}

export const QUEUE_PREFIX = 'rf.q.';

/** Marker a responder sends back when its handler threw, so requesters fail fast instead of timing out. */
export const HANDLER_FAILED_KEY = '$busHandlerFailed';
