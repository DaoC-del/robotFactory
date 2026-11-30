import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Authorizer, CommandRouter, RateLimiter } from '../src/commands.js';
import { parseEvent } from '../src/onebot.js';
import type { NetPolicy } from '../src/policy.js';

const policy: NetPolicy = { allowedRemoteCidrs: [], allowedRemotePorts: [], allowedListenPorts: [] };
const monitor = {
  summary: () => ({ total: 1, listening: 0, violations: 0, lastCheck: undefined }),
  violations: () => [],
};
const router = (limiter = new RateLimiter()) =>
  new CommandRouter(new Authorizer(new Set([10001]), new Set([20002])), limiter, monitor, policy);

test('allowed user gets reply in private chat', async () => {
  assert.equal(await router().handle({ userId: 10001, text: '/ping' }), 'pong');
});

test('unauthorized user and wrong group are rejected', async () => {
  await assert.rejects(router().handle({ userId: 99999, text: '/ping' }), { code: 'AUTH_FORBIDDEN' });
  await assert.rejects(router().handle({ userId: 10001, groupId: 30003, text: '/ping' }), { code: 'AUTH_FORBIDDEN' });
  assert.equal(await router().handle({ userId: 10001, groupId: 20002, text: '/ping' }), 'pong');
});

test('non-commands are ignored; oversized and control-char input rejected', async () => {
  assert.equal(await router().handle({ userId: 99999, text: 'hello' }), null);
  await assert.rejects(router().handle({ userId: 10001, text: '/' + 'a'.repeat(600) }), { code: 'VALIDATION_TOO_LARGE' });
  await assert.rejects(router().handle({ userId: 10001, text: '/ping\u0007' }), { code: 'VALIDATION_INPUT' });
});

test('rate limiter blocks bursts', async () => {
  const r = router(new RateLimiter(2, 10_000, () => 0));
  await r.handle({ userId: 10001, text: '/ping' });
  await r.handle({ userId: 10001, text: '/ping' });
  await assert.rejects(r.handle({ userId: 10001, text: '/ping' }), { code: 'RATE_LIMITED' });
});

test('OneBot event parsing validates shape', () => {
  assert.deepEqual(parseEvent('{"post_type":"message","message_type":"private","user_id":10001,"raw_message":"/ping"}'), {
    userId: 10001,
    text: '/ping',
  });
  assert.equal(parseEvent('{"post_type":"meta_event"}'), null);
  assert.throws(() => parseEvent('not json'), { code: 'NETWORK_PROTOCOL' });
  assert.throws(() => parseEvent('{"post_type":"message","message_type":"private","user_id":"x","raw_message":"a"}'), {
    code: 'VALIDATION_INPUT',
  });
});
