import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseHandleRequest, parseManifest, parseOutMessage } from '../src/index.js';

const manifest = { name: 'game', version: '1', description: 'd', triggers: [{ type: 'keyword', words: ['代行'] }] };

test('manifest validation accepts good input and rejects bad names, triggers and endpoints', () => {
  assert.equal(parseManifest(manifest).network.length, 0);
  assert.throws(() => parseManifest({ ...manifest, name: 'Bad Name' }), { code: 'VALIDATION_INPUT' });
  assert.throws(() => parseManifest({ ...manifest, triggers: [] }), { code: 'VALIDATION_INPUT' });
  assert.throws(() => parseManifest({ ...manifest, triggers: [{ type: 'keyword', words: ['/x'] }] }), { code: 'VALIDATION_INPUT' });
  assert.throws(() => parseManifest({ ...manifest, triggers: [{ type: 'command', name: 'A B' }] }), { code: 'VALIDATION_INPUT' });
  assert.throws(() => parseManifest({ ...manifest, network: [{ host: 'x', port: 70000 }] }), { code: 'VALIDATION_INPUT' });
});

test('bus payloads are validated: requests and outbound messages', () => {
  const req = { cid: 'c', trigger: { type: 'command', value: 'ping' }, args: [], text: '/ping', userId: 10001 };
  assert.equal(parseHandleRequest(req).userId, 10001);
  assert.throws(() => parseHandleRequest({ ...req, userId: -1 }), { code: 'VALIDATION_INPUT' });
  const out = parseOutMessage({ id: 'i', source: 'netmon', target: { userId: 10001 }, text: 'line1\nline2\u0007' });
  assert.equal(out.text, 'line1\nline2');
  assert.throws(() => parseOutMessage({ id: 'i', source: 's', target: { userId: 'x' }, text: 'a' }), { code: 'VALIDATION_INPUT' });
});
