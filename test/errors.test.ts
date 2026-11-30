import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleError } from '../src/errorHandler.js';
import { AppError, ValidationError, toAppError } from '../src/errors.js';
import { createLogger, registerSecret } from '../src/logger.js';

function capture(): { lines: string[]; logger: ReturnType<typeof createLogger> } {
  const lines: string[] = [];
  return { lines, logger: createLogger('debug', (l) => lines.push(l)) };
}

test('handled error emits one brief line with code, location and correlation id', () => {
  const { lines, logger } = capture();
  const h = handleError(new ValidationError('bad thing'), { logger, scope: 't', correlationId: 'abc12345' });
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0] ?? '{}');
  assert.equal(rec.code, 'VALIDATION_INPUT');
  assert.equal(rec.cid, 'abc12345');
  assert.match(rec.loc, /errors\.test\.ts:\d+$/);
  assert.equal(h.userMessage, 'Invalid input. [VALIDATION_INPUT#abc12345]');
});

test('raw errors are wrapped as INTERNAL_UNEXPECTED, user sees only safe text', () => {
  const { lines, logger } = capture();
  const h = handleError(new Error('db password=hunter2 exploded'), { logger, scope: 't' });
  assert.equal(h.code, 'INTERNAL_UNEXPECTED');
  assert.ok(!h.userMessage.includes('exploded'));
  assert.ok(!lines[0]?.includes('hunter2'));
  assert.ok(toAppError('string thrown') instanceof AppError);
});

test('registered secrets are redacted from logs', () => {
  registerSecret('super-secret-token-value');
  const { lines, logger } = capture();
  logger.info('leak super-secret-token-value', { note: 'x super-secret-token-value', token: 'abc' });
  assert.ok(!lines[0]?.includes('super-secret-token-value'));
  assert.ok(lines[0]?.includes('[REDACTED]'));
});
