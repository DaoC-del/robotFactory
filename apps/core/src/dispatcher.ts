import type { Bus } from '@rf/bus';
import { AuthError, MAX_INPUT, MAX_REPLY, RateLimitError, ServiceError, ValidationError, newCorrelationId, type ChatMessage } from '@rf/common';
import { HANDLE_TIMEOUT_MS, SUBJECTS, parseHandleResponse, type HandleRequest } from '@rf/sdk';
import type { Authorizer, RateLimiter } from './authz.js';
import type { Route, ServiceRegistry } from './registry.js';

function clip(s: string): string {
  return s.length > MAX_REPLY ? `${s.slice(0, MAX_REPLY)}\n...(truncated)` : s;
}

/**
 * Turns an incoming QQ message into at most one service call.
 * Returns reply text, or null when the message must be ignored
 * (not for us, or unauthorized: no response, so the bot cannot be probed).
 * Throws AppError subclasses for the central handler.
 */
export class Dispatcher {
  constructor(
    private readonly registry: ServiceRegistry,
    private readonly auth: Authorizer,
    private readonly limiter: RateLimiter,
    private readonly bus: Bus,
    private readonly timeoutMs: number = HANDLE_TIMEOUT_MS,
  ) {}

  async handle(msg: ChatMessage, cid: string = newCorrelationId()): Promise<string | null> {
    const text = msg.text.trim();
    if (text === '') return null;

    let route: Route | undefined;
    if (text.startsWith('/')) {
      // Anything that looks like a command is authorization-checked first, known or not.
      this.authorize(msg);
      this.validate(msg, text);
      if (text.slice(1).split(/\s+/)[0]?.toLowerCase() === 'help') return clip(this.help());
      route = this.registry.matchCommand(text);
      if (!route) return 'Unknown command. Try /help';
    } else {
      route = this.registry.matchKeyword(text);
      if (!route) return null;
      this.authorize(msg);
      this.validate(msg, text);
    }

    const req: HandleRequest = {
      cid,
      trigger: { type: route.type, value: route.value },
      args: route.args,
      text,
      userId: msg.userId,
      ...(msg.groupId === undefined ? {} : { groupId: msg.groupId }),
    };
    let raw: unknown;
    try {
      raw = await this.bus.request(SUBJECTS.handle(route.service), req, this.timeoutMs);
    } catch (e) {
      if (e instanceof Error && 'code' in e && e.code === 'BUS_UNAVAILABLE') {
        throw new ServiceError(`service ${route.service} did not respond`, { cause: e, context: { service: route.service } });
      }
      throw e;
    }
    const { reply } = parseHandleResponse(raw);
    return reply === undefined ? null : clip(reply);
  }

  private authorize(msg: ChatMessage): void {
    if (!this.auth.isAllowed(msg.userId, msg.groupId)) {
      throw new AuthError('unauthorized sender', { context: { user: msg.userId, group: msg.groupId } });
    }
  }

  /** Rate limit and input hygiene; runs only for messages that are addressed to the bot and authorized. */
  private validate(msg: ChatMessage, text: string): void {
    if (!this.limiter.take(msg.userId)) throw new RateLimitError('rate limit hit', { context: { user: msg.userId } });
    if (text.length > MAX_INPUT) throw new ValidationError('message too long', {}, 'VALIDATION_TOO_LARGE');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(text)) throw new ValidationError('control characters in message');
  }

  private help(): string {
    const lines = ['/help'];
    for (const m of this.registry.list()) {
      for (const t of m.triggers) {
        if (t.type === 'command') lines.push(t.help ?? `/${t.name}`);
        else lines.push(t.help ?? t.words.join(' | '));
      }
    }
    return lines.join('\n');
  }
}
