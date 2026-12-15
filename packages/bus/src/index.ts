import { MemoryBus, type MemoryBusOptions } from './memory.js';
import { NatsBus, type NatsBusOptions } from './nats.js';
import type { Bus } from './types.js';

export * from './types.js';
export { MemoryBus, NatsBus };
export type { MemoryBusOptions, NatsBusOptions };

/** NATS when a URL is configured, otherwise the in-process bus (zero external dependencies). */
export async function createBus(opts: { natsUrl?: string | undefined; natsToken?: string | undefined; onError?: (err: unknown) => void }): Promise<Bus> {
  if (!opts.natsUrl) return new MemoryBus(opts.onError ? { onError: opts.onError } : {});
  return NatsBus.connect({
    url: opts.natsUrl,
    ...(opts.natsToken === undefined ? {} : { token: opts.natsToken }),
    ...(opts.onError ? { onError: opts.onError } : {}),
  });
}
