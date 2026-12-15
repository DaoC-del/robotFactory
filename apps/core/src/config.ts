import { ConfigError, parseIdList, parseIntEnv, readFileUtf8, readSecret, type Env, type Level, type ReadFile } from '@rf/common';

export interface CoreConfig {
  onebotUrl: string;
  onebotPort: number;
  onebotToken: string;
  napcatUrl: string;
  napcatWebuiToken: string;
  allowedUsers: ReadonlySet<number>;
  allowedGroups: ReadonlySet<number>;
  natsUrl: string | undefined;
  natsToken: string | undefined;
  /** Services run inside this process. Others can run as separate workers on the same NATS. */
  services: string[];
  statusIntervalMs: number;
  logLevel: Level;
}

const SERVICE_NAME = /^[a-z][a-z0-9-]{1,31}$/;

/** Secrets default to ./secrets/<file> (what `rf setup` creates) unless NAME / NAME_FILE says otherwise. */
function withDefaultSecretFiles(env: Env, read: ReadFile): Env {
  const out: Record<string, string | undefined> = { ...env };
  for (const [name, file] of [
    ['ONEBOT_ACCESS_TOKEN', './secrets/onebot_token.txt'],
    ['NAPCAT_WEBUI_TOKEN', './secrets/napcat_webui_token.txt'],
    ['NATS_TOKEN', './secrets/nats_token.txt'],
  ] as const) {
    if (out[name] || out[`${name}_FILE`]) continue;
    try {
      read(file);
      out[`${name}_FILE`] = file;
    } catch {
      // not set up yet: readSecret reports it if the secret is required
    }
  }
  return out;
}

export function loadConfig(rawEnv: Env = process.env, read: ReadFile = readFileUtf8): CoreConfig {
  const env = withDefaultSecretFiles(rawEnv, read);
  const onebotUrl = env.ONEBOT_WS_URL ?? 'ws://napcat:3001';
  if (!/^wss?:\/\//.test(onebotUrl)) throw new ConfigError('ONEBOT_WS_URL must start with ws:// or wss://');
  let onebotPort: number;
  try {
    onebotPort = Number(new URL(onebotUrl).port || 3001);
  } catch (cause) {
    throw new ConfigError('ONEBOT_WS_URL is not a valid URL', { cause });
  }

  const onebotToken = readSecret(env, 'ONEBOT_ACCESS_TOKEN', read) as string;
  if (onebotToken.length < 16) throw new ConfigError('ONEBOT_ACCESS_TOKEN must be at least 16 characters');

  const napcatUrl = env.NAPCAT_WEBUI_URL ?? 'http://napcat:6099';
  if (!/^https?:\/\//.test(napcatUrl)) throw new ConfigError('NAPCAT_WEBUI_URL must start with http:// or https://');
  const napcatWebuiToken = readSecret(env, 'NAPCAT_WEBUI_TOKEN', read) as string;

  const allowedUsers = parseIdList(env.ALLOWED_QQ_USERS, 'ALLOWED_QQ_USERS');
  if (allowedUsers.size === 0) throw new ConfigError('ALLOWED_QQ_USERS must list at least one QQ id');
  const allowedGroups = parseIdList(env.ALLOWED_QQ_GROUPS, 'ALLOWED_QQ_GROUPS');

  const natsUrl = env.NATS_URL?.trim() || undefined;
  if (natsUrl !== undefined && !/^(nats|tls|ws|wss):\/\//.test(natsUrl)) throw new ConfigError('NATS_URL must start with nats://');
  const natsToken = readSecret(env, 'NATS_TOKEN', read, false);

  const services = (env.SERVICES ?? 'ping,netmon')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of services) if (!SERVICE_NAME.test(s)) throw new ConfigError(`SERVICES contains an invalid name: ${s}`);

  const level = env.LOG_LEVEL ?? 'info';
  if (!['debug', 'info', 'warn', 'error'].includes(level)) throw new ConfigError('LOG_LEVEL invalid');

  return {
    onebotUrl,
    onebotPort,
    onebotToken,
    napcatUrl,
    napcatWebuiToken,
    allowedUsers,
    allowedGroups,
    natsUrl,
    natsToken,
    services,
    statusIntervalMs: parseIntEnv(env, 'NAPCAT_POLL_MS', 15000, 1000, 600_000),
    logLevel: level as Level,
  };
}
