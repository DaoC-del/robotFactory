import { ValidationError, type ChatTarget } from '@rf/common';

/** Every bus subject in one place. Services never build subjects by hand. */
export const SUBJECTS = {
  /** service -> core: manifest (on start, then as heartbeat). */
  announce: 'rf.svc.announce',
  /** core -> services: "announce yourselves now". */
  discover: 'rf.svc.discover',
  /** core -> service: RPC for a matched trigger. */
  handle: (service: string): string => `rf.svc.${service}.handle`,
  /** anyone -> core: durable outbound QQ messages. */
  outSend: 'rf.q.out.send',
  /** service -> core: hosts/ports the platform itself talks to (for network allow-lists). */
  endpoints: 'rf.core.endpoints',
} as const;

export const ANNOUNCE_INTERVAL_MS = 10_000;
export const ANNOUNCE_TTL_MS = 35_000;
export const HANDLE_TIMEOUT_MS = 15_000;

export interface Endpoint {
  host: string;
  port: number;
}

export type Trigger =
  | { type: 'command'; name: string; help?: string }
  /** Fixed phrase: matches when the message equals it or starts with it followed by whitespace. */
  | { type: 'keyword'; words: string[]; help?: string };

export interface ServiceManifest {
  name: string;
  version: string;
  description: string;
  triggers: Trigger[];
  /** Outbound destinations this service needs; merged into the network allow-list. */
  network: Endpoint[];
}

export interface HandleRequest {
  cid: string;
  trigger: { type: 'command' | 'keyword'; value: string };
  args: string[];
  text: string;
  userId: number;
  groupId?: number;
}

export interface HandleResponse {
  reply?: string;
}

export interface OutMessage {
  id: string;
  source: string;
  target: ChatTarget;
  text: string;
}

const NAME = /^[a-z][a-z0-9-]{1,31}$/;
const CMD = /^[a-z][a-z0-9_-]{0,31}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

function obj(v: unknown, what: string): Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new ValidationError(`${what} must be an object`);
  return v as Record<string, unknown>;
}
function str(v: unknown, what: string, max: number, min = 1): string {
  if (typeof v !== 'string' || v.length < min || v.length > max || CONTROL.test(v)) throw new ValidationError(`${what} invalid`);
  return v;
}
function uid(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new ValidationError(`${what} invalid`);
  return v;
}

export function parseEndpoint(v: unknown): Endpoint {
  const o = obj(v, 'endpoint');
  const port = o.port;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw new ValidationError('endpoint.port invalid');
  return { host: str(o.host, 'endpoint.host', 253), port };
}

export function parseManifest(v: unknown): ServiceManifest {
  const o = obj(v, 'manifest');
  const name = str(o.name, 'manifest.name', 32);
  if (!NAME.test(name)) throw new ValidationError('manifest.name must match [a-z][a-z0-9-]{1,31}');
  if (!Array.isArray(o.triggers) || o.triggers.length === 0 || o.triggers.length > 16) throw new ValidationError('manifest.triggers must have 1..16 entries');
  const triggers = o.triggers.map((raw): Trigger => {
    const t = obj(raw, 'trigger');
    const help = t.help === undefined ? undefined : str(t.help, 'trigger.help', 200, 0);
    const extra = help === undefined ? {} : { help };
    if (t.type === 'command') {
      const cmd = str(t.name, 'trigger.name', 32);
      if (!CMD.test(cmd)) throw new ValidationError('trigger.name must match [a-z][a-z0-9_-]{0,31}');
      return { type: 'command', name: cmd, ...extra };
    }
    if (t.type === 'keyword') {
      if (!Array.isArray(t.words) || t.words.length === 0 || t.words.length > 16) throw new ValidationError('trigger.words must have 1..16 entries');
      const words = t.words.map((w) => {
        const word = str(w, 'trigger.word', 32).trim();
        if (word.length === 0 || word.startsWith('/')) throw new ValidationError('trigger.word invalid');
        return word;
      });
      return { type: 'keyword', words, ...extra };
    }
    throw new ValidationError('trigger.type invalid');
  });
  const netRaw = o.network === undefined ? [] : o.network;
  if (!Array.isArray(netRaw) || netRaw.length > 32) throw new ValidationError('manifest.network invalid');
  return {
    name,
    version: str(o.version, 'manifest.version', 32),
    description: str(o.description, 'manifest.description', 200, 0),
    triggers,
    network: netRaw.map(parseEndpoint),
  };
}

export function parseHandleRequest(v: unknown): HandleRequest {
  const o = obj(v, 'request');
  const t = obj(o.trigger, 'request.trigger');
  if (t.type !== 'command' && t.type !== 'keyword') throw new ValidationError('request.trigger.type invalid');
  if (!Array.isArray(o.args) || o.args.length > 64) throw new ValidationError('request.args invalid');
  const out: HandleRequest = {
    cid: str(o.cid, 'request.cid', 64),
    trigger: { type: t.type, value: str(t.value, 'request.trigger.value', 64) },
    args: o.args.map((a) => str(a, 'request.arg', 512)),
    text: str(o.text, 'request.text', 512),
    userId: uid(o.userId, 'request.userId'),
  };
  if (o.groupId !== undefined) out.groupId = uid(o.groupId, 'request.groupId');
  return out;
}

export function parseHandleResponse(v: unknown): HandleResponse {
  const o = obj(v, 'response');
  if (o.reply === undefined || o.reply === null) return {};
  if (typeof o.reply !== 'string' || o.reply.length > 8000) throw new ValidationError('response.reply invalid');
  return { reply: o.reply };
}

export function parseOutMessage(v: unknown): OutMessage {
  const o = obj(v, 'out message');
  const t = obj(o.target, 'out.target');
  const target: ChatTarget = { userId: uid(t.userId, 'out.target.userId') };
  if (t.groupId !== undefined) target.groupId = uid(t.groupId, 'out.target.groupId');
  if (typeof o.text !== 'string' || o.text.length === 0 || o.text.length > 8000) throw new ValidationError('out.text invalid');
  // Newlines/tabs are fine in outgoing text; other control characters are dropped.
  // eslint-disable-next-line no-control-regex
  const text = o.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  return { id: str(o.id, 'out.id', 64), source: str(o.source, 'out.source', 32), target, text: text || ' ' };
}

export function parseEndpointList(v: unknown): Endpoint[] {
  const o = obj(v, 'endpoints');
  if (!Array.isArray(o.endpoints) || o.endpoints.length > 256) throw new ValidationError('endpoints invalid');
  return o.endpoints.map(parseEndpoint);
}
