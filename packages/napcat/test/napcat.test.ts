import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createLogger } from '@rf/common';
import { NapCatAdmin, ensureOneBotServer, parseEvent, waitForLogin } from '../src/index.js';

/** Minimal stand-in for the NapCat WebUI API, including credential checks. */
function fakeNapCat(state: { login: boolean; qr: string; ob11: Record<string, unknown>; credExpired?: boolean }) {
  const calls: string[] = [];
  const fetchFn = ((url: string, init: { headers: Record<string, string>; body: string }) => {
    const path = url.split('/api/')[1] ?? '';
    calls.push(path);
    const json = (code: number, data: unknown, message = 'success'): Promise<Response> => Promise.resolve(Response.json({ code, data, message }));
    if (path === 'auth/login') {
      const want = createHash('sha256').update('webui-token.napcat').digest('hex');
      return (JSON.parse(init.body) as { hash: string }).hash === want ? json(0, { Credential: 'cred-1' }) : json(-1, null, 'Unauthorized');
    }
    if (init.headers.Authorization !== 'Bearer cred-1' || state.credExpired) {
      state.credExpired = false;
      return json(-1, null, 'Unauthorized');
    }
    if (path === 'QQLogin/CheckLoginStatus') return json(0, { isLogin: state.login, isOffline: false, loginPhase: 'x', qrcodeurl: state.qr, loginError: '' });
    if (path === 'QQLogin/RefreshQRcode') return json(0, { qrcodeurl: state.qr });
    if (path === 'OB11Config/GetConfig') return json(0, state.ob11);
    if (path === 'OB11Config/SetConfig') {
      state.ob11 = JSON.parse((JSON.parse(init.body) as { config: string }).config) as Record<string, unknown>;
      return json(0, null);
    }
    return json(-1, null, 'nope');
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

test('admin logs in with sha256(token.napcat), reads status, and re-logs in once if the credential expired', async () => {
  const state = { login: true, qr: '', ob11: {} };
  const { fetchFn, calls } = fakeNapCat(state);
  const admin = new NapCatAdmin('http://napcat:6099', 'webui-token', fetchFn);
  assert.equal((await admin.status()).isLogin, true);
  state.credExpired = true;
  assert.equal((await admin.status()).isLogin, true);
  assert.equal(calls.filter((c) => c === 'auth/login').length, 2);
  await assert.rejects(new NapCatAdmin('http://napcat:6099', 'wrong', fetchFn).status(), { code: 'NAPCAT_API' });
});

test('admin reports an unreachable NapCat as NAPCAT_UNAVAILABLE', async () => {
  const down = (() => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
  await assert.rejects(new NapCatAdmin('http://x', 't', down).status(), { code: 'NAPCAT_UNAVAILABLE' });
});

test('ensureOneBotServer adds our server with our token, then is a no-op', async () => {
  const state = { login: true, qr: '', ob11: { network: { websocketServers: [{ name: 'other', port: 9, enable: true }], httpServers: [] }, musicSignUrl: '' } };
  const admin = new NapCatAdmin('http://napcat:6099', 'webui-token', fakeNapCat(state).fetchFn);
  assert.equal(await ensureOneBotServer(admin, { token: 'a'.repeat(32), port: 3001 }), true);
  const servers = (state.ob11.network as { websocketServers: { name: string; token?: string; port: number }[] }).websocketServers;
  assert.deepEqual(servers.map((s) => s.name).sort(), ['bot', 'other']);
  assert.equal(servers.find((s) => s.name === 'bot')?.token, 'a'.repeat(32));
  assert.equal(state.ob11.musicSignUrl, '');
  assert.equal(await ensureOneBotServer(admin, { token: 'a'.repeat(32), port: 3001 }), false);
  assert.equal(await ensureOneBotServer(admin, { token: 'b'.repeat(32), port: 3001 }), true);
});

test('waitForLogin shows each new QR once and returns when QQ is logged in', async () => {
  const state = { login: false, qr: 'https://qr/1', ob11: {} };
  const admin = new NapCatAdmin('http://napcat:6099', 'webui-token', fakeNapCat(state).fetchFn);
  const shown: string[] = [];
  let polls = 0;
  await waitForLogin(admin, {
    log: createLogger('error'),
    onQr: (u) => void shown.push(u),
    sleep: () => {
      polls++;
      if (polls === 2) state.qr = 'https://qr/2';
      if (polls === 3) state.login = true;
      return Promise.resolve();
    },
  });
  assert.deepEqual(shown, ['https://qr/1', 'https://qr/2']);
});

test('OneBot event parsing validates shape', () => {
  assert.deepEqual(parseEvent('{"post_type":"message","message_type":"private","user_id":10001,"raw_message":"/ping"}'), { userId: 10001, text: '/ping' });
  assert.equal(parseEvent('{"post_type":"meta_event"}'), null);
  assert.throws(() => parseEvent('not json'), { code: 'NETWORK_PROTOCOL' });
  assert.throws(() => parseEvent('{"post_type":"message","message_type":"private","user_id":"x","raw_message":"a"}'), { code: 'VALIDATION_INPUT' });
});
