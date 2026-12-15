import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate, parsePolicy, withEndpoints, type Connection } from '../src/policy.js';
import { parseNetstatWin, parseSs } from '../src/monitor.js';

const policy = parsePolicy(
  JSON.stringify({ allowedRemoteCidrs: ['10.0.0.0/8', '1.1.1.1/32'], allowedRemotePorts: [443], allowedListenPorts: [22] }),
);
const conn = (remoteHost: string, remotePort: number, extra: Partial<Connection> = {}): Connection => ({
  proto: 'tcp', state: 'ESTAB', localHost: '10.0.0.5', localPort: 5000, remoteHost, remotePort, ...extra,
});

test('whitelisted, loopback connections pass', () => {
  assert.deepEqual(evaluate([conn('10.1.2.3', 443), conn('1.1.1.1', 443), conn('127.0.0.1', 9999)], policy), []);
});

test('non-whitelisted host or port is a violation', () => {
  const v = evaluate([conn('8.8.8.8', 443), conn('10.1.2.3', 8080)], policy);
  assert.equal(v.length, 2);
  assert.match(v[0]?.reason ?? '', /remote host/);
  assert.match(v[1]?.reason ?? '', /remote port/);
});

test('listening sockets: loopback ok, others need whitelist', () => {
  const listen = (host: string, port: number): Connection =>
    conn('*', 0, { state: 'LISTEN', localHost: host, localPort: port });
  const v = evaluate([listen('127.0.0.1', 3000), listen('0.0.0.0', 22), listen('0.0.0.0', 4444)], policy);
  assert.equal(v.length, 1);
  assert.equal(v[0]?.conn.localPort, 4444);
});

test('invalid policy is rejected', () => {
  assert.throws(() => parsePolicy('{"allowedRemoteCidrs":["nope"],"allowedRemotePorts":[],"allowedListenPorts":[]}'), /invalid entry/);
});

test('platform-managed endpoints are allowed by exact host and port only', () => {
  const managed = withEndpoints(policy, [{ host: '172.18.0.2', port: 3001 }]);
  assert.deepEqual(evaluate([conn('172.18.0.2', 3001)], managed), []);
  assert.equal(evaluate([conn('172.18.0.2', 3002)], managed).length, 1);
  assert.equal(evaluate([conn('172.18.0.3', 3001)], managed).length, 1);
  assert.equal(evaluate([conn('172.18.0.2', 3001)], policy).length, 1);
});

test('parsers handle ss and windows netstat output', () => {
  const ss = parseSs('tcp ESTAB 0 0 10.0.0.5:22 1.2.3.4:5555\ntcp LISTEN 0 128 [::]:80 [::]:*');
  assert.equal(ss[0]?.remotePort, 5555);
  assert.equal(ss[1]?.remotePort, 0);
  const win = parseNetstatWin('  TCP    0.0.0.0:135    0.0.0.0:0    LISTENING\n  UDP    0.0.0.0:123    *:*');
  assert.equal(win.length, 2);
  assert.equal(win[0]?.state, 'LISTENING');
});
