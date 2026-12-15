import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ConfigError } from '@rf/common';
import { loadConfig } from '../src/config.js';
import { EndpointResolver, hostPortOf } from '../src/endpoints.js';
import { runSetup, upsertEnv } from '../src/setup.js';

const files: Record<string, string> = { '/s/ob': 'o'.repeat(32), '/s/web': 'webui' };
const read = (p: string): string => {
  const v = files[p];
  if (v === undefined) throw new ConfigError('ENOENT');
  return v;
};
const base = { ONEBOT_ACCESS_TOKEN_FILE: '/s/ob', NAPCAT_WEBUI_TOKEN_FILE: '/s/web', ALLOWED_QQ_USERS: '10001' };

test('config: defaults, secrets from files, validation', () => {
  const c = loadConfig(base, read);
  assert.equal(c.onebotUrl, 'ws://napcat:3001');
  assert.equal(c.onebotPort, 3001);
  assert.deepEqual(c.services, ['ping', 'netmon']);
  assert.equal(c.natsUrl, undefined);
  assert.throws(() => loadConfig({ ...base, ALLOWED_QQ_USERS: '' }, read), { code: 'CONFIG_INVALID' });
  assert.throws(() => loadConfig({ ...base, SERVICES: 'ok,Bad Name' }, read), { code: 'CONFIG_INVALID' });
  assert.throws(() => loadConfig({ ...base, ONEBOT_ACCESS_TOKEN_FILE: '/s/missing' }, read), { code: 'CONFIG_SECRET_MISSING' });
  assert.equal(loadConfig({ ...base, NATS_URL: 'nats://nats:4222' }, read).natsUrl, 'nats://nats:4222');
});

test('endpoint resolver resolves hostnames to IPs and caches', async () => {
  let lookups = 0;
  let now = 0;
  const r = new EndpointResolver(
    () => [{ host: 'napcat', port: 3001 }, { host: '10.0.0.9', port: 443 }],
    () => {
      lookups++;
      return Promise.resolve(['172.18.0.2']);
    },
    1000,
    () => now,
  );
  assert.deepEqual(await r.resolve(), [{ host: '172.18.0.2', port: 3001 }, { host: '10.0.0.9', port: 443 }]);
  await r.resolve();
  assert.equal(lookups, 1);
  now = 5000;
  await r.resolve();
  assert.equal(lookups, 2);
  assert.deepEqual(hostPortOf('ws://napcat:3001', 1), { host: 'napcat', port: 3001 });
  assert.deepEqual(hostPortOf('http://napcat', 1), { host: 'napcat', port: 80 });
});

test('setup generates secrets once, reuses NapCat webui token, never overwrites', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-setup-'));
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, '.env.example'), 'ALLOWED_QQ_USERS=10001\nNAPCAT_ACCOUNT=\n');
  fs.writeFileSync(path.join(root, 'config/whitelist.example.json'), '{}');
  const out: string[] = [];
  runSetup({ root, user: '123456', account: '654321', out: (l) => out.push(l) });
  const tok = fs.readFileSync(path.join(root, 'secrets/onebot_token.txt'), 'utf8');
  assert.match(tok.trim(), /^[0-9a-f]{64}$/);
  const webui = JSON.parse(fs.readFileSync(path.join(root, 'data/napcat/config/webui.json'), 'utf8')) as { token: string };
  assert.equal(fs.readFileSync(path.join(root, 'secrets/napcat_webui_token.txt'), 'utf8').trim(), webui.token);
  assert.match(fs.readFileSync(path.join(root, 'data/nats/nats.conf'), 'utf8'), /token: "[0-9a-f]{48}"/);
  const env = fs.readFileSync(path.join(root, '.env'), 'utf8');
  assert.match(env, /ALLOWED_QQ_USERS=123456/);
  assert.match(env, /NAPCAT_ACCOUNT=654321/);
  assert.ok(!out.join('\n').includes(tok.trim()), 'secrets must not be printed');
  runSetup({ root, out: () => undefined });
  assert.equal(fs.readFileSync(path.join(root, 'secrets/onebot_token.txt'), 'utf8'), tok);
  assert.equal(upsertEnv('A=1\n', 'B', '2'), 'A=1\nB=2\n');
});
