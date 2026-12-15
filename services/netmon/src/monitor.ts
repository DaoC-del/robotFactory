import { execFile } from 'node:child_process';
import { MonitorError } from '@rf/common';
import { evaluate, type Connection, type NetPolicy, type Violation } from './policy.js';

export function parseEndpoint(s: string): { host: string; port: number } {
  if (s === '*:*') return { host: '*', port: 0 };
  const i = s.lastIndexOf(':');
  if (i < 0) return { host: s, port: 0 };
  const p = s.slice(i + 1);
  return { host: s.slice(0, i), port: p === '*' ? 0 : Number(p) || 0 };
}

/** `ss -H -tuan`: Netid State Recv-Q Send-Q Local Peer */
export function parseSs(text: string): Connection[] {
  const out: Connection[] = [];
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 6) continue;
    const l = parseEndpoint(f[4] ?? '');
    const r = parseEndpoint(f[5] ?? '');
    out.push({ proto: f[0] ?? '', state: (f[1] ?? '').toUpperCase(), localHost: l.host, localPort: l.port, remoteHost: r.host, remotePort: r.port });
  }
  return out;
}

/** Windows `netstat -an`: Proto Local Foreign [State] */
export function parseNetstatWin(text: string): Connection[] {
  const out: Connection[] = [];
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 3 || (f[0] !== 'TCP' && f[0] !== 'UDP')) continue;
    const l = parseEndpoint(f[1] ?? '');
    const r = parseEndpoint(f[2] ?? '');
    out.push({ proto: (f[0] ?? '').toLowerCase(), state: f[3] ?? '', localHost: l.host, localPort: l.port, remoteHost: r.host, remotePort: r.port });
  }
  return out;
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // execFile, no shell: fixed argv, nothing user-controlled.
    execFile(cmd, args, { timeout: 10_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) reject(new MonitorError(`${cmd} failed`, { cause: err }));
      else resolve(stdout);
    });
  });
}

export async function snapshot(platform: NodeJS.Platform = process.platform): Promise<Connection[]> {
  if (platform === 'linux') return parseSs(await run('ss', ['-H', '-tuan']));
  if (platform === 'win32') return parseNetstatWin(await run('netstat', ['-an']));
  throw new MonitorError(`platform ${platform} not supported`, {}, 'MONITOR_UNSUPPORTED');
}

export interface MonitorView {
  summary(): { total: number; listening: number; violations: number; lastCheck: string | undefined };
  violations(): Violation[];
}

/** Read-only watcher. Calls onNew once per newly seen violation key. */
export class NetMonitor implements MonitorView {
  private current: Violation[] = [];
  private seen = new Set<string>();
  private total = 0;
  private listening = 0;
  private last: string | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private policy: NetPolicy,
    private readonly take: () => Promise<Connection[]> = () => snapshot(),
  ) {}

  setPolicy(policy: NetPolicy): void {
    this.policy = policy;
  }

  async check(): Promise<Violation[]> {
    const conns = await this.take();
    this.total = conns.length;
    this.listening = conns.filter((c) => c.remotePort === 0).length;
    this.current = evaluate(conns, this.policy);
    this.last = new Date().toISOString();
    const fresh = this.current.filter((v) => !this.seen.has(v.key));
    for (const v of fresh) this.seen.add(v.key);
    return fresh;
  }

  start(intervalMs: number, onNew: (v: Violation[]) => void, onError: (e: unknown) => void): void {
    const tick = (): void => {
      this.check().then((f) => f.length > 0 && onNew(f), onError);
    };
    tick();
    this.timer = setInterval(tick, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  summary() {
    return { total: this.total, listening: this.listening, violations: this.current.length, lastCheck: this.last };
  }

  violations(): Violation[] {
    return this.current;
  }
}
