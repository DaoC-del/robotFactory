import dns from 'node:dns/promises';
import net from 'node:net';
import type { Endpoint } from '@rf/sdk';

type Lookup = (host: string) => Promise<string[]>;

const defaultLookup: Lookup = async (host) => (await dns.lookup(host, { all: true })).map((a) => a.address);

export function hostPortOf(url: string, defaultPort: number): Endpoint | undefined {
  try {
    const u = new URL(url);
    const port = u.port ? Number(u.port) : u.protocol === 'https:' || u.protocol === 'wss:' ? 443 : u.protocol === 'http:' || u.protocol === 'ws:' ? 80 : defaultPort;
    return { host: u.hostname.replace(/^\[|\]$/g, ''), port };
  } catch {
    return undefined;
  }
}

/**
 * The hosts the platform itself talks to (NapCat, NATS, services' declared needs), resolved to IPs
 * because sockets are observed by IP. This is what makes the network whitelist maintenance-free.
 */
export class EndpointResolver {
  private cache: { at: number; value: Endpoint[] } | undefined;

  constructor(
    private readonly sources: () => Endpoint[],
    private readonly lookup: Lookup = defaultLookup,
    private readonly ttlMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  async resolve(): Promise<Endpoint[]> {
    if (this.cache && this.now() - this.cache.at < this.ttlMs) return this.cache.value;
    const out = new Map<string, Endpoint>();
    for (const e of this.sources()) {
      let ips: string[];
      if (net.isIP(e.host) !== 0) ips = [e.host];
      else ips = await this.lookup(e.host).catch(() => []);
      for (const ip of ips) out.set(`${ip}:${e.port}`, { host: ip, port: e.port });
    }
    const value = [...out.values()];
    this.cache = { at: this.now(), value };
    return value;
  }
}
