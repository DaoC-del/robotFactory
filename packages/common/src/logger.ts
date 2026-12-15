export type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SENSITIVE_KEY = /token|password|passwd|secret|authorization|cookie|credential|api[-_]?key/i;
const SENSITIVE_TEXT =
  /\b(access_token|token|password|passwd|secret|authorization)\b(["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s"',&}]+/gi;

const knownSecrets = new Set<string>();

/** Register a secret value so it is scrubbed from every log line. */
export function registerSecret(value: string | undefined): void {
  if (value && value.length >= 4) knownSecrets.add(value);
}

export function redactString(input: string): string {
  let out = input.replace(SENSITIVE_TEXT, '$1$2[REDACTED]');
  for (const s of knownSecrets) out = out.split(s).join('[REDACTED]');
  return out;
}

function redactValue(key: string, value: unknown): unknown {
  if (SENSITIVE_KEY.test(key)) return '[REDACTED]';
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') return value;
  return redactString(JSON.stringify(value));
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

/** One JSON object per line, always redacted. */
export function createLogger(minLevel: Level = 'info', sink: (line: string) => void = (l) => process.stdout.write(`${l}\n`)): Logger {
  const emit = (level: Level, msg: string, fields: Record<string, unknown> = {}): void => {
    if (ORDER[level] < ORDER[minLevel]) return;
    const rec: Record<string, unknown> = { ts: new Date().toISOString(), level, msg: redactString(msg) };
    for (const [k, v] of Object.entries(fields)) rec[k] = redactValue(k, v);
    sink(JSON.stringify(rec));
  };
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
  };
}
