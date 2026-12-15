import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryBus } from '@rf/bus';
import { createLogger } from '@rf/common';
import { SUBJECTS, runService } from '@rf/sdk';
import svc from '../src/index.js';

test('__NAME__ answers its command over the bus', async () => {
  const bus = new MemoryBus();
  const running = await runService(svc, { bus, logger: createLogger('error'), env: {} });
  const res = await bus.request(
    SUBJECTS.handle('__NAME__'),
    { cid: 'c1', trigger: { type: 'command', value: '__NAME__' }, args: ['hi'], text: '/__NAME__ hi', userId: 10001 },
    1000,
  );
  assert.deepEqual(res, { reply: '__NAME__ received: hi' });
  await running.stop();
  await bus.close();
});
