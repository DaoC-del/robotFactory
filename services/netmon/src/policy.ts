import net from 'node:net';
import { ConfigError } from '@rf/common';

export interface NetPolicy {
  allowedRemoteCidrs: string[];
  allowedRemotePorts: number[];
  allowedListenPorts: number[];
  /** Exact host:port pairs. Filled automatically by the platform (NapCat, NATS, service manifests). */
  allowedRemoteEndpoints: { host: string; port: number }[];
}

export interface Connection {
  proto: string;
  state: string;
  localHost: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
}

export interface Violation {
  key: string;
  reason: string;
  conn: Connection;
}

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, o) => ((acc << 8) | Number(o)) >>> 0, 0);
}

function normalizeHost(host: string): string {
  const h = host.replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(h);
  return mapped?.[1] ?? h.toLowerCase();
}

export function isLoopback(host: string): boolean {
  const h = normalizeHost(host);
  return h === '::1' || (net.isIPv4(h) && h.startsWith('127.'));
}

export function isWildcard(host: string): boolean {
  const h = normalizeHost(host);
  return h === '*' || h === '0.0.0.0' || h === '::' || h === '';
}

function cidrContains(cidr: string, host: string): boolean {
  const [base, bitsRaw] = cidr.split('/');
  if (!base) return false;
  if (!net.isIPv4(base)) return normalizeHost(host) === base.toLowerCase();
  if (!net.isIPv4(host)) return false;
  const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((ipv4ToInt(base) & mask) >>> 0) === ((ipv4ToInt(host) & mask) >>> 0);
}

export function parsePolicy(json: string): NetPolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (cause) {
    throw new ConfigError('whitelist file is not valid JSON', { cause });
  }
  const obj = raw as Record<string, unknown> | null;
  const ports = (v: unknown, name: string): number[] => {
    if (!Array.isArray(v) || !v.every((p) => Number.isInteger(p) && p >= 1 && p <= 65535)) {
      throw new ConfigError(`whitelist.${name} must be an array of ports 1..65535`);
    }
    return v as number[];
  };
  const cidrsRaw = obj?.allowedRemoteCidrs;
  if (!Array.isArray(cidrsRaw)) throw new ConfigError('whitelist.allowedRemoteCidrs must be an array');
  const cidrs = cidrsRaw.map((c) => {
    const s = String(c);
    const [base, bits] = s.split('/');
    const ok = base !== undefined && net.isIP(base) !== 0 && (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (net.isIPv4(base) ? 32 : 128)));
    if (!ok) throw new ConfigError('whitelist.allowedRemoteCidrs has an invalid entry');
    return s;
  });
  return {
    allowedRemoteCidrs: cidrs,
    allowedRemotePorts: ports(obj?.allowedRemotePorts, 'allowedRemotePorts'),
    allowedListenPorts: ports(obj?.allowedListenPorts, 'allowedListenPorts'),
    allowedRemoteEndpoints: [],
  };
}

/** Policy plus platform-managed endpoints (user file stays untouched). */
export function withEndpoints(policy: NetPolicy, endpoints: { host: string; port: number }[]): NetPolicy {
  return { ...policy, allowedRemoteEndpoints: endpoints };
}

/** Default-deny: anything not explicitly whitelisted (and not loopback-only) is a violation. */
export function evaluate(conns: Connection[], policy: NetPolicy): Violation[] {
  const out: Violation[] = [];
  for (const c of conns) {
    if (c.state === 'TIME_WAIT') continue;
    const listening = c.remotePort === 0 || isWildcard(c.remoteHost);
    if (listening) {
      if (isLoopback(c.localHost) || policy.allowedListenPorts.includes(c.localPort)) continue;
      out.push({ key: `L|${c.proto}|${c.localPort}`, reason: `listening on non-whitelisted port ${c.localPort}`, conn: c });
      continue;
    }
    if (isLoopback(c.remoteHost)) continue;
    const hostOk = policy.allowedRemoteCidrs.some((cidr) => cidrContains(cidr, normalizeHost(c.remoteHost)));
    const portOk = policy.allowedRemotePorts.includes(c.remotePort);
    if (hostOk && portOk) continue;
    const rh = normalizeHost(c.remoteHost);
    if (policy.allowedRemoteEndpoints.some((e) => normalizeHost(e.host) === rh && e.port === c.remotePort)) continue;
    const why = !hostOk ? 'remote host' : 'remote port';
    out.push({
      key: `C|${c.proto}|${normalizeHost(c.remoteHost)}|${c.remotePort}`,
      reason: `non-whitelisted ${why} ${c.remoteHost}:${c.remotePort}`,
      conn: c,
    });
  }
  return out;
}
