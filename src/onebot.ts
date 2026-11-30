import WebSocket from 'ws';
import { NetworkError, ValidationError } from './errors.js';
import type { IncomingMessage } from './commands.js';

const MAX_FRAME = 1024 * 1024;

/** Validate an untrusted OneBot v11 event; returns null for non-message events. */
export function parseEvent(data: string): IncomingMessage | null {
  let ev: unknown;
  try {
    ev = JSON.parse(data);
  } catch (cause) {
    throw new NetworkError('invalid JSON from OneBot', { cause }, 'NETWORK_PROTOCOL');
  }
  const e = ev as Record<string, unknown> | null;
  if (!e || typeof e !== 'object' || e.post_type !== 'message') return null;
  if (typeof e.user_id !== 'number' || !Number.isSafeInteger(e.user_id)) {
    throw new ValidationError('event user_id invalid');
  }
  if (e.message_type !== 'private' && e.message_type !== 'group') return null;
  if (typeof e.raw_message !== 'string') throw new ValidationError('event raw_message invalid');
  const groupId = e.message_type === 'group' && typeof e.group_id === 'number' ? e.group_id : undefined;
  if (e.message_type === 'group' && groupId === undefined) throw new ValidationError('event group_id invalid');
  return { userId: e.user_id, text: e.raw_message, ...(groupId === undefined ? {} : { groupId }) };
}

export interface OneBotHandlers {
  onMessage(msg: IncomingMessage): Promise<void>;
  onError(err: unknown): void;
  onOpen?(): void;
}

export class OneBotClient {
  private ws: WebSocket | undefined;
  private closed = false;
  private attempt = 0;

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly handlers: OneBotHandlers,
  ) {}

  connect(): void {
    // Token goes in the Authorization header, never in the URL (URLs get logged).
    const ws = new WebSocket(this.url, { headers: { Authorization: `Bearer ${this.token}` }, maxPayload: MAX_FRAME });
    this.ws = ws;
    ws.on('open', () => {
      this.attempt = 0;
      this.handlers.onOpen?.();
    });
    ws.on('message', (raw) => {
      let msg: IncomingMessage | null;
      try {
        msg = parseEvent(raw.toString());
      } catch (e) {
        this.handlers.onError(e);
        return;
      }
      if (msg) void this.handlers.onMessage(msg).catch((e) => this.handlers.onError(e));
    });
    ws.on('error', (cause) => this.handlers.onError(new NetworkError('OneBot socket error', { cause })));
    ws.on('close', () => {
      if (this.closed) return;
      const delay = Math.min(30_000, 1000 * 2 ** this.attempt++);
      setTimeout(() => this.connect(), delay);
    });
  }

  /** Text goes as a message segment array so user text can never be parsed as CQ codes. */
  send(target: { userId: number; groupId?: number }, text: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new NetworkError('OneBot not connected');
    }
    const message = [{ type: 'text', data: { text } }];
    const frame =
      target.groupId === undefined
        ? { action: 'send_private_msg', params: { user_id: target.userId, message } }
        : { action: 'send_group_msg', params: { group_id: target.groupId, message } };
    this.ws.send(JSON.stringify(frame));
  }

  close(): void {
    this.closed = true;
    this.ws?.close();
  }
}
