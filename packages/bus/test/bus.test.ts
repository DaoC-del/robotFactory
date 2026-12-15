import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ValidationError } from '@rf/common';
import { MemoryBus, NatsBus, type Bus } from '../src/index.js';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) assert.fail('condition not met in time');
    await sleep(10);
  }
}

// The same contract runs against every implementation. NATS runs only when NATS_URL is set.
const impls: [string, () => Promise<Bus>][] = [['memory', () => Promise.resolve(new MemoryBus({ redeliverDelayMs: 20 }))]];
if (process.env.NATS_URL) {
  impls.push(['nats', () => NatsBus.connect({ url: process.env.NATS_URL ?? '', redeliverDelayMs: 100, ...(process.env.NATS_TOKEN ? { token: process.env.NATS_TOKEN } : {}) })]);
}

for (const [name, make] of impls) {
  const u = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  test(`${name}: publish fans out to every subscriber`, async (t) => {
    const bus = await make();
    t.after(() => bus.close());
    const got: unknown[] = [];
    await bus.subscribe(`rf.${u}.fan`, (d) => void got.push(d));
    await bus.subscribe(`rf.${u}.fan`, (d) => void got.push(d));
    await bus.publish(`rf.${u}.fan`, { n: 1 });
    await until(() => got.length === 2);
    assert.deepEqual(got, [{ n: 1 }, { n: 1 }]);
  });

  test(`${name}: request/respond, no responder, handler failure, timeout`, async (t) => {
    const bus = await make();
    t.after(() => bus.close());
    await assert.rejects(bus.request(`rf.${u}.none`, {}, 500), { code: 'BUS_UNAVAILABLE' });
    await bus.respond(`rf.${u}.echo`, (d) => ({ echo: d }));
    assert.deepEqual(await bus.request(`rf.${u}.echo`, 'hi', 1000), { echo: 'hi' });
    await bus.respond(`rf.${u}.boom`, () => {
      throw new ValidationError('x');
    });
    await assert.rejects(bus.request(`rf.${u}.boom`, {}, 1000), { code: 'BUS_HANDLER_FAILED' });
    await bus.respond(`rf.${u}.slow`, () => sleep(500));
    await assert.rejects(bus.request(`rf.${u}.slow`, {}, 50), { code: 'BUS_TIMEOUT' });
  });

  test(`${name}: queue is durable until a consumer exists and redelivers failures`, async (t) => {
    const bus = await make();
    t.after(() => bus.close());
    const subject = `rf.q.${u}.work`;
    await bus.enqueue(subject, { id: 1 });
    const seen: number[] = [];
    let failed = false;
    await bus.consume(subject, `${u}-c`, (d) => {
      const id = (d as { id: number }).id;
      if (!failed) {
        failed = true;
        return Promise.reject(new ValidationError('first attempt fails'));
      }
      seen.push(id);
      return Promise.resolve();
    });
    await until(() => seen.length === 1, 5000);
    assert.deepEqual(seen, [1]);
    await assert.rejects(bus.enqueue('rf.other.subject', {}), { code: 'BUS_UNAVAILABLE' });
  });
}
