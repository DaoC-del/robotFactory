import { ServiceError, type Logger } from '@rf/common';
import { ANNOUNCE_TTL_MS, type Endpoint, type ServiceManifest } from '@rf/sdk';

export interface Route {
  service: string;
  type: 'command' | 'keyword';
  /** Command name, or the matched keyword. */
  value: string;
  args: string[];
}

interface Entry {
  manifest: ServiceManifest;
  lastSeen: number;
}

/**
 * Live view of which services exist and which triggers they own.
 * Services come and go (in-process or remote workers); entries expire unless re-announced.
 * First announcer wins a trigger; later duplicates are rejected and logged.
 */
export class ServiceRegistry {
  private readonly services = new Map<string, Entry>();

  constructor(
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
    private readonly onConflict: (e: ServiceError) => void = () => undefined,
  ) {}

  register(manifest: ServiceManifest): void {
    this.expire();
    const existing = this.services.get(manifest.name);
    if (existing) {
      existing.manifest = manifest;
      existing.lastSeen = this.now();
      return;
    }
    const taken = this.conflict(manifest);
    if (taken) {
      this.onConflict(new ServiceError(`trigger "${taken.trigger}" of ${manifest.name} already owned by ${taken.owner}`, { context: { service: manifest.name } }, 'SERVICE_CONFLICT'));
      return;
    }
    this.services.set(manifest.name, { manifest, lastSeen: this.now() });
    this.log.info('service registered', { service: manifest.name, version: manifest.version });
  }

  list(): ServiceManifest[] {
    this.expire();
    return [...this.services.values()].map((e) => e.manifest);
  }

  /** Network destinations declared by all live services. */
  networkNeeds(): Endpoint[] {
    return this.list().flatMap((m) => m.network);
  }

  /** Slash command: "/net status" -> service owning "net". */
  matchCommand(text: string): Route | undefined {
    if (!text.startsWith('/')) return undefined;
    const [head = '', ...args] = text.slice(1).split(/\s+/);
    const name = head.toLowerCase();
    for (const m of this.list()) {
      for (const t of m.triggers) if (t.type === 'command' && t.name === name) return { service: m.name, type: 'command', value: name, args };
    }
    return undefined;
  }

  /** Fixed phrase: equals the keyword, or starts with it followed by whitespace. Longest keyword wins. */
  matchKeyword(text: string): Route | undefined {
    if (text.startsWith('/')) return undefined;
    const lower = text.toLowerCase();
    let best: Route | undefined;
    for (const m of this.list()) {
      for (const t of m.triggers) {
        if (t.type !== 'keyword') continue;
        for (const w of t.words) {
          const wl = w.toLowerCase();
          const hit = lower === wl || (lower.startsWith(wl) && /\s/.test(lower.charAt(wl.length)));
          if (hit && (!best || w.length > best.value.length)) {
            best = { service: m.name, type: 'keyword', value: w, args: text.slice(w.length).trim().split(/\s+/).filter(Boolean) };
          }
        }
      }
    }
    return best;
  }

  private expire(): void {
    const t = this.now();
    for (const [name, e] of this.services) {
      if (t - e.lastSeen > ANNOUNCE_TTL_MS) {
        this.services.delete(name);
        this.log.warn('service expired', { service: name });
      }
    }
  }

  private conflict(m: ServiceManifest): { trigger: string; owner: string } | undefined {
    for (const other of this.services.values()) {
      for (const t of m.triggers) {
        for (const ot of other.manifest.triggers) {
          if (t.type === 'command' && ot.type === 'command' && t.name === ot.name) return { trigger: `/${t.name}`, owner: other.manifest.name };
          if (t.type === 'keyword' && ot.type === 'keyword') {
            const dup = t.words.find((w) => ot.words.some((x) => x.toLowerCase() === w.toLowerCase()));
            if (dup) return { trigger: dup, owner: other.manifest.name };
          }
        }
      }
    }
    return undefined;
  }
}
