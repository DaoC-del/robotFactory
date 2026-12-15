import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError } from '@rf/common';

export interface SetupOptions {
  root: string;
  /** QQ number allowed to command the bot. */
  user?: string | undefined;
  /** Bot QQ number, enables NapCat quick login after restarts. */
  account?: string | undefined;
  out?: (line: string) => void;
}

const hex = (bytes: number): string => randomBytes(bytes).toString('hex');

function writeIfMissing(file: string, content: string, mode: number, say: (s: string) => void, label: string): boolean {
  if (fs.existsSync(file)) return false;
  fs.writeFileSync(file, content, { mode });
  say(`created ${label}`);
  return true;
}

/** Replace `KEY=...` (or append it). Never touches other lines. */
export function upsertEnv(text: string, key: string, value: string): string {
  const re = new RegExp(`^${key}=.*$`, 'm');
  if (re.test(text)) return text.replace(re, `${key}=${value}`);
  return `${text.replace(/\n*$/, '\n')}${key}=${value}\n`;
}

/**
 * Idempotent first-run setup: generates every secret and config file the stack needs, so nothing is
 * copied by hand. Existing files are never overwritten. Secret values are never printed.
 */
export function runSetup(opts: SetupOptions): void {
  const say = opts.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const p = (...s: string[]): string => path.join(opts.root, ...s);
  for (const [dir, mode] of [
    ['secrets', 0o700],
    ['data', 0o700],
    ['data/napcat/config', 0o700],
    ['data/qq', 0o700],
    ['data/nats/js', 0o700],
  ] as const) {
    fs.mkdirSync(p(dir), { recursive: true, mode });
  }

  writeIfMissing(p('secrets/onebot_token.txt'), `${hex(32)}\n`, 0o600, say, 'secrets/onebot_token.txt (OneBot token)');

  // NapCat WebUI token: reuse the one NapCat already generated, otherwise create it and seed webui.json.
  const webuiFile = p('data/napcat/config/webui.json');
  let webuiToken: string | undefined;
  if (fs.existsSync(webuiFile)) {
    try {
      const t = (JSON.parse(fs.readFileSync(webuiFile, 'utf8')) as { token?: unknown }).token;
      if (typeof t === 'string' && t.length > 0) webuiToken = t;
    } catch (cause) {
      throw new ConfigError('data/napcat/config/webui.json is not valid JSON', { cause });
    }
  } else {
    webuiToken = hex(8);
    fs.writeFileSync(webuiFile, `${JSON.stringify({ host: '0.0.0.0', port: 6099, prefix: '', token: webuiToken, loginRate: 3 }, null, 2)}\n`, { mode: 0o600 });
    say('created data/napcat/config/webui.json (NapCat WebUI token)');
  }
  if (webuiToken !== undefined) {
    const f = p('secrets/napcat_webui_token.txt');
    if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8').trim() !== webuiToken) {
      fs.writeFileSync(f, `${webuiToken}\n`, { mode: 0o600 });
      say('synced secrets/napcat_webui_token.txt');
    }
  }

  // NATS: token auth + JetStream storage, config generated from the secret.
  const natsTokenFile = p('secrets/nats_token.txt');
  writeIfMissing(natsTokenFile, `${hex(24)}\n`, 0o600, say, 'secrets/nats_token.txt (NATS token)');
  const natsToken = fs.readFileSync(natsTokenFile, 'utf8').trim();
  const natsConf = `port: 4222\njetstream {\n  store_dir: "/data"\n}\nauthorization {\n  token: "${natsToken}"\n}\n`;
  if (!fs.existsSync(p('data/nats/nats.conf')) || fs.readFileSync(p('data/nats/nats.conf'), 'utf8') !== natsConf) {
    fs.writeFileSync(p('data/nats/nats.conf'), natsConf, { mode: 0o600 });
    say('wrote data/nats/nats.conf');
  }

  // .env and whitelist
  const envFile = p('.env');
  let env = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : fs.readFileSync(p('.env.example'), 'utf8');
  if (!fs.existsSync(envFile)) say('created .env from .env.example');
  if (opts.user !== undefined) {
    if (!/^\d{5,12}$/.test(opts.user)) throw new ConfigError('--user must be a QQ number');
    env = upsertEnv(env, 'ALLOWED_QQ_USERS', opts.user);
    say(`ALLOWED_QQ_USERS=${opts.user}`);
  }
  if (opts.account !== undefined) {
    if (!/^\d{5,12}$/.test(opts.account)) throw new ConfigError('--account must be a QQ number');
    env = upsertEnv(env, 'NAPCAT_ACCOUNT', opts.account);
    say(`NAPCAT_ACCOUNT=${opts.account}`);
  }
  fs.writeFileSync(envFile, env, { mode: 0o600 });
  writeIfMissing(p('config/whitelist.json'), fs.readFileSync(p('config/whitelist.example.json'), 'utf8'), 0o600, say, 'config/whitelist.json');

  say('setup complete. Next: docker compose up -d --build && docker compose logs -f core   (scan the QR code shown there)');
}
