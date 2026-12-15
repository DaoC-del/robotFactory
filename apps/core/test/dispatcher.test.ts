import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryBus } from '@rf/bus';
import { createLogger, ValidationError } from '@rf/common';
import { SUBJECTS, defineService, parseManifest, runService, type ServiceManifest } from '@rf/sdk';
import ping from '@rf/svc-ping';
import { Authorizer, RateLimiter } from '../src/authz.js';
import { Dispatcher } from '../src/dispatcher.js';
import { ServiceRegistry } from '../src/registry.js';

const log = createLogger('error');

const game = defineService({
  name: 'game',
  version: '1.0.0',
  description: 'keyword demo',
  triggers: [{ type: 'keyword', words: ['代行', 'daixing start'], help: '代行' }],
  handle: (call) => `game:${call.trigger.value}:${call.args.join(',')}`,
});

async function setup(limiter = new RateLimiter()) {
  const bus = new MemoryBus();
  const registry = new ServiceRegistry(log);
  await bus.subscribe(SUBJECTS.announce, (raw) => registry.register(parseManifest(raw)));
  await runService(ping, { bus, logger: log, env: {} });
  await runService(game, { bus, logger: log, env: {} });
  await new Promise((r) => setTimeout(r, 10));
  const d = new Dispatcher(registry, new Authorizer(new Set([10001]), new Set([20002])), limiter, bus, 500);
  return { bus, registry, d };
}

test('allowed user gets a reply from the ping service in private chat', async () => {
  const { d } = await setup();
  assert.equal(await d.handle({ userId: 10001, text: '/ping' }), 'pong');
});

test('unauthorized user and wrong group are rejected', async () => {
  const { d } = await setup();
  await assert.rejects(d.handle({ userId: 99999, text: '/ping' }), { code: 'AUTH_FORBIDDEN' });
  await assert.rejects(d.handle({ userId: 10001, groupId: 30003, text: '/ping' }), { code: 'AUTH_FORBIDDEN' });
  assert.equal(await d.handle({ userId: 10001, groupId: 20002, text: '/ping' }), 'pong');
});

test('plain chat is ignored, even from strangers', async () => {
  const { d } = await setup();
  assert.equal(await d.handle({ userId: 99999, text: 'hello' }), null);
});

test('keyword triggers route to a service; unauthorized keyword senders get nothing useful', async () => {
  const { d } = await setup();
  assert.equal(await d.handle({ userId: 10001, text: '代行' }), 'game:代行:');
  assert.equal(await d.handle({ userId: 10001, text: 'DAIXING START now please' }), 'game:daixing start:now,please');
  assert.equal(await d.handle({ userId: 10001, text: '代行了吗' }), null);
  await assert.rejects(d.handle({ userId: 99999, text: '代行' }), { code: 'AUTH_FORBIDDEN' });
});

test('/help is built from the registry; unknown commands answer politely', async () => {
  const { d } = await setup();
  const help = await d.handle({ userId: 10001, text: '/help' });
  assert.match(help ?? '', /\/ping/);
  assert.match(help ?? '', /代行/);
  assert.equal(await d.handle({ userId: 10001, text: '/nope' }), 'Unknown command. Try /help');
});

test('rate limiter blocks bursts', async () => {
  const { d } = await setup(new RateLimiter(2, 10_000, () => 0));
  await d.handle({ userId: 10001, text: '/ping' });
  await d.handle({ userId: 10001, text: '/ping' });
  await assert.rejects(d.handle({ userId: 10001, text: '/ping' }), { code: 'RATE_LIMITED' });
});

test('input validation: too long and control characters', async () => {
  const { d } = await setup();
  await assert.rejects(d.handle({ userId: 10001, text: `/ping ${'a'.repeat(600)}` }), { code: 'VALIDATION_TOO_LARGE' });
  await assert.rejects(d.handle({ userId: 10001, text: '/ping\u0007' }), { code: 'VALIDATION_INPUT' });
});

test('a service that is gone yields SERVICE_UNAVAILABLE, a failing one BUS_HANDLER_FAILED', async () => {
  const bus = new MemoryBus();
  const registry = new ServiceRegistry(log);
  const broken = defineService({
    name: 'broken',
    version: '1',
    description: '',
    triggers: [{ type: 'command', name: 'broken' }],
    handle: () => {
      throw new ValidationError('boom');
    },
  });
  const run = await runService(broken, { bus, logger: log, env: {} });
  registry.register(run.manifest);
  const d = new Dispatcher(registry, new Authorizer(new Set([10001]), new Set()), new RateLimiter(), bus, 500);
  await assert.rejects(d.handle({ userId: 10001, text: '/broken' }), { code: 'BUS_HANDLER_FAILED' });
  await run.stop();
  await assert.rejects(d.handle({ userId: 10001, text: '/broken' }), { code: 'SERVICE_UNAVAILABLE' });
});

test('registry: first announcer owns a trigger, conflicts are reported, entries expire', () => {
  let now = 0;
  const conflicts: string[] = [];
  const reg = new ServiceRegistry(log, () => now, (e) => conflicts.push(e.code));
  const m = (name: string, cmd: string): ServiceManifest => ({ name, version: '1', description: '', network: [], triggers: [{ type: 'command', name: cmd }] });
  reg.register(m('a', 'x'));
  reg.register(m('b', 'x'));
  assert.deepEqual(conflicts, ['SERVICE_CONFLICT']);
  assert.equal(reg.matchCommand('/x')?.service, 'a');
  now = 100_000;
  assert.equal(reg.matchCommand('/x'), undefined);
});
