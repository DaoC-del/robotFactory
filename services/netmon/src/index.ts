import { ConfigError, handleError, parseIntEnv, readFileUtf8, type ChatTarget } from '@rf/common';
import { defineService, type ServiceContext } from '@rf/sdk';
import { NetMonitor, snapshot } from './monitor.js';
import { parsePolicy, withEndpoints, type NetPolicy } from './policy.js';

export * from './monitor.js';
export * from './policy.js';

function build() {
  let monitor: NetMonitor | undefined;
  let basePolicy: NetPolicy | undefined;

  return defineService({
    name: 'netmon',
    version: '1.0.0',
    description: 'Read-only network socket monitor with a default-deny whitelist',
    triggers: [
      { type: 'command', name: 'net', help: '/net status | /net violations' },
      { type: 'command', name: 'whitelist', help: '/whitelist' },
    ],

    start(ctx: ServiceContext) {
      const file = ctx.env.WHITELIST_FILE ?? './config/whitelist.json';
      let text: string;
      try {
        text = readFileUtf8(file);
      } catch (cause) {
        throw new ConfigError('cannot read WHITELIST_FILE', { cause, context: { file } });
      }
      const policy = parsePolicy(text);
      basePolicy = policy;
      const intervalMs = parseIntEnv(ctx.env, 'MONITOR_INTERVAL_MS', 15000, 1000, 3_600_000);
      const alertRaw = ctx.env.ALERT_QQ_USER?.trim();
      const alert: ChatTarget | undefined = alertRaw ? { userId: Number(alertRaw) } : undefined;
      if (alert && !Number.isSafeInteger(alert.userId)) throw new ConfigError('ALERT_QQ_USER invalid');

      let endpoints: { host: string; port: number }[] = [];
      const mon: NetMonitor = new NetMonitor(policy, async () => {
        // Platform-managed hosts (NapCat, NATS, other services' manifests) are allowed automatically.
        endpoints = await ctx.platformEndpoints().catch(() => endpoints);
        mon.setPolicy(withEndpoints(policy, endpoints));
        return snapshot();
      });
      monitor = mon;
      mon.start(
        intervalMs,
        (fresh) => {
          for (const v of fresh) ctx.log.warn('net violation', { reason: v.reason });
          if (alert) {
            ctx.send(alert, `Net alert:\n${fresh.slice(0, 10).map((v) => `- ${v.reason}`).join('\n')}`).catch((e) => handleError(e, { logger: ctx.log, scope: 'netmon:alert' }));
          }
        },
        (e) => {
          handleError(e, { logger: ctx.log, scope: 'netmon' });
        },
      );
    },

    stop() {
      monitor?.stop();
    },

    handle(call) {
      if (call.trigger.value === 'whitelist') {
        const p = basePolicy;
        if (!p) return 'Not ready.';
        return `remote CIDRs: ${p.allowedRemoteCidrs.join(', ') || '-'}\nremote ports: ${p.allowedRemotePorts.join(', ') || '-'}\nlisten ports: ${p.allowedListenPorts.join(', ') || '-'}\nplatform endpoints: managed automatically`;
      }
      if (!monitor) return 'Not ready.';
      const sub = call.args[0];
      if (sub === 'status') {
        const s = monitor.summary();
        return `sockets=${s.total} listening=${s.listening} violations=${s.violations} last=${s.lastCheck ?? 'never'}`;
      }
      if (sub === 'violations') {
        const v = monitor.violations();
        if (v.length === 0) return 'No violations.';
        return v.slice(0, 15).map((x) => `- ${x.reason}`).join('\n') + (v.length > 15 ? `\n(+${v.length - 15} more)` : '');
      }
      return 'Usage: /net status | /net violations';
    },
  });
}

export default build();
