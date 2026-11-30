import fs from 'node:fs';
import { ConfigError } from './errors.js';
import type { Level } from './logger.js';
import { parsePolicy, type NetPolicy } from './policy.js';

export interface Config {
  onebotUrl: string;
  onebotToken: string;
  allowedUsers: ReadonlySet<number>;
  allowedGroups: ReadonlySet<number>;
  alertUser: number | undefined;
  policy: NetPolicy;
  monitorIntervalMs: number;
  logLevel: Level;
}

type Env = Record<string, string | undefined>;
type ReadFile = (p: string) => string;

/** Secret from NAME_FILE (docker secret) first, then NAME. Never logged. */
function readSecret(env: Env, name: string, read: ReadFile): string {
  const file = env[`${name}_FILE`];
  if (file) {
    try {
      return read(file).trim();
    } catch (cause) {
      throw new ConfigError(`cannot read ${name}_FILE`, { cause }, 'CONFIG_SECRET_MISSING');
    }
  }
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} (or ${name}_FILE) is required`, {}, 'CONFIG_SECRET_MISSING');
  return value;
}

export function parseIdList(raw: string | undefined, name: string): Set<number> {
  const out = new Set<number>();
  for (const part of (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!/^\d{5,12}$/.test(part)) throw new ConfigError(`${name} contains an invalid QQ id`);
    out.add(Number(part));
  }
  return out;
}

export function loadConfig(env: Env = process.env, read: ReadFile = (p) => fs.readFileSync(p, 'utf8')): Config {
  const onebotUrl = env.ONEBOT_WS_URL ?? '';
  if (!/^wss?:\/\//.test(onebotUrl)) throw new ConfigError('ONEBOT_WS_URL must start with ws:// or wss://');

  const onebotToken = readSecret(env, 'ONEBOT_ACCESS_TOKEN', read);
  if (onebotToken.length < 16) throw new ConfigError('ONEBOT_ACCESS_TOKEN must be at least 16 characters');

  const allowedUsers = parseIdList(env.ALLOWED_QQ_USERS, 'ALLOWED_QQ_USERS');
  if (allowedUsers.size === 0) throw new ConfigError('ALLOWED_QQ_USERS must list at least one QQ id');
  const allowedGroups = parseIdList(env.ALLOWED_QQ_GROUPS, 'ALLOWED_QQ_GROUPS');

  const alertRaw = env.ALERT_QQ_USER?.trim();
  const alertUser = alertRaw ? Number(alertRaw) : undefined;
  if (alertUser !== undefined && !allowedUsers.has(alertUser)) {
    throw new ConfigError('ALERT_QQ_USER must be in ALLOWED_QQ_USERS');
  }

  const interval = Number(env.MONITOR_INTERVAL_MS ?? '15000');
  if (!Number.isInteger(interval) || interval < 1000 || interval > 3_600_000) {
    throw new ConfigError('MONITOR_INTERVAL_MS must be an integer in 1000..3600000');
  }

  const level = env.LOG_LEVEL ?? 'info';
  if (!['debug', 'info', 'warn', 'error'].includes(level)) throw new ConfigError('LOG_LEVEL invalid');

  const wl = env.WHITELIST_FILE ?? './config/whitelist.json';
  let text: string;
  try {
    text = read(wl);
  } catch (cause) {
    throw new ConfigError('cannot read WHITELIST_FILE', { cause, context: { file: wl } });
  }
  return {
    onebotUrl,
    onebotToken,
    allowedUsers,
    allowedGroups,
    alertUser,
    policy: parsePolicy(text),
    monitorIntervalMs: interval,
    logLevel: level as Level,
  };
}
