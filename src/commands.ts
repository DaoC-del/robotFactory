import { AuthError, RateLimitError, ValidationError } from './errors.js';
import type { MonitorView } from './monitor.js';
import type { NetPolicy } from './policy.js';

export interface IncomingMessage {
  userId: number;
  groupId?: number;
  text: string;
}

export const MAX_INPUT = 512;
export const MAX_REPLY = 1500;

export class Authorizer {
  constructor(
    private readonly users: ReadonlySet<number>,
    private readonly groups: ReadonlySet<number>,
  ) {}

  /** Sender must be an allowed user; group messages also need an allowed group. */
  isAllowed(userId: number, groupId?: number): boolean {
    if (!this.users.has(userId)) return false;
    return groupId === undefined || this.groups.has(groupId);
  }
}

export class RateLimiter {
  private readonly hits = new Map<number, number[]>();
  constructor(
    private readonly max = 5,
    private readonly windowMs = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  take(userId: number): boolean {
    const t = this.now();
    const recent = (this.hits.get(userId) ?? []).filter((x) => t - x < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(userId, recent);
      return false;
    }
    recent.push(t);
    this.hits.set(userId, recent);
    return true;
  }
}

function clip(s: string): string {
  return s.length > MAX_REPLY ? `${s.slice(0, MAX_REPLY)}\n...(truncated)` : s;
}

export class CommandRouter {
  constructor(
    private readonly auth: Authorizer,
    private readonly limiter: RateLimiter,
    private readonly monitor: MonitorView,
    private readonly policy: NetPolicy,
  ) {}

  /**
   * Returns reply text, or null when the message must be ignored
   * (non-command or unauthorized: no response, so the bot is not probe-able).
   * Throws AppError subclasses for the central handler.
   */
  async handle(msg: IncomingMessage): Promise<string | null> {
    const text = msg.text.trim();
    if (!text.startsWith('/')) return null;
    if (!this.auth.isAllowed(msg.userId, msg.groupId)) {
      throw new AuthError('unauthorized sender', { context: { user: msg.userId, group: msg.groupId } });
    }
    if (!this.limiter.take(msg.userId)) throw new RateLimitError('rate limit hit', { context: { user: msg.userId } });
    if (text.length > MAX_INPUT) throw new ValidationError('command too long', {}, 'VALIDATION_TOO_LARGE');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(text)) throw new ValidationError('control characters in command');

    const [cmd = '', ...args] = text.slice(1).split(/\s+/);
    // Commands are looked up in a fixed table; arguments are never executed or interpolated.
    switch (cmd.toLowerCase()) {
      case 'help':
        return '/help /ping /net status /net violations /whitelist';
      case 'ping':
        return 'pong';
      case 'net':
        return clip(this.net(args[0]));
      case 'whitelist':
        return clip(
          `remote CIDRs: ${this.policy.allowedRemoteCidrs.join(', ') || '-'}\nremote ports: ${this.policy.allowedRemotePorts.join(', ') || '-'}\nlisten ports: ${this.policy.allowedListenPorts.join(', ') || '-'}`,
        );
      default:
        return 'Unknown command. Try /help';
    }
  }

  private net(sub: string | undefined): string {
    if (sub === 'status') {
      const s = this.monitor.summary();
      return `sockets=${s.total} listening=${s.listening} violations=${s.violations} last=${s.lastCheck ?? 'never'}`;
    }
    if (sub === 'violations') {
      const v = this.monitor.violations();
      if (v.length === 0) return 'No violations.';
      return v.slice(0, 15).map((x) => `- ${x.reason}`).join('\n') + (v.length > 15 ? `\n(+${v.length - 15} more)` : '');
    }
    return 'Usage: /net status | /net violations';
  }
}
