import fs from 'node:fs';
import { ConfigError } from './errors.js';

export type Env = Readonly<Record<string, string | undefined>>;
export type ReadFile = (p: string) => string;

export const readFileUtf8: ReadFile = (p) => fs.readFileSync(p, 'utf8');

/** Secret from NAME_FILE (docker secret) first, then NAME. Never logged. */
export function readSecret(env: Env, name: string, read: ReadFile = readFileUtf8, required = true): string | undefined {
  const file = env[`${name}_FILE`];
  if (file) {
    try {
      const v = read(file).trim();
      if (v) return v;
    } catch (cause) {
      throw new ConfigError(`cannot read ${name}_FILE`, { cause }, 'CONFIG_SECRET_MISSING');
    }
  }
  const value = env[name]?.trim();
  if (value) return value;
  if (!required) return undefined;
  throw new ConfigError(`${name} (or ${name}_FILE) is required`, {}, 'CONFIG_SECRET_MISSING');
}

export function parseIdList(raw: string | undefined, name: string): Set<number> {
  const out = new Set<number>();
  for (const part of (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!/^\d{5,12}$/.test(part)) throw new ConfigError(`${name} contains an invalid QQ id`);
    out.add(Number(part));
  }
  return out;
}

export function parseIntEnv(env: Env, name: string, def: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${name} must be an integer in ${min}..${max}`);
  return n;
}
