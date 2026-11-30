import { Authorizer, CommandRouter, RateLimiter, type IncomingMessage } from './commands.js';
import { loadConfig } from './config.js';
import { handleError } from './errorHandler.js';
import { createLogger, registerSecret } from './logger.js';
import { NetMonitor } from './monitor.js';
import { OneBotClient } from './onebot.js';

function main(): void {
  const bootLogger = createLogger('info');
  let cfg: ReturnType<typeof loadConfig>;
  try {
    cfg = loadConfig();
  } catch (e) {
    handleError(e, { logger: bootLogger, scope: 'startup' });
    process.exit(1);
  }
  registerSecret(cfg.onebotToken);
  const log = createLogger(cfg.logLevel);

  const monitor = new NetMonitor(cfg.policy);
  const router = new CommandRouter(new Authorizer(cfg.allowedUsers, cfg.allowedGroups), new RateLimiter(), monitor, cfg.policy);

  const client: OneBotClient = new OneBotClient(cfg.onebotUrl, cfg.onebotToken, {
    onOpen: () => log.info('onebot connected'),
    onError: (e) => {
      handleError(e, { logger: log, scope: 'onebot' });
    },
    onMessage: async (msg: IncomingMessage) => {
      try {
        const reply = await router.handle(msg);
        if (reply !== null) client.send(msg, reply);
      } catch (e) {
        const h = handleError(e, { logger: log, scope: 'command' });
        // Unauthorized senders get no response at all.
        if (!(e instanceof Error && 'code' in e && e.code === 'AUTH_FORBIDDEN')) client.send(msg, h.userMessage);
      }
    },
  });

  monitor.start(
    cfg.monitorIntervalMs,
    (fresh) => {
      for (const v of fresh) log.warn('net violation', { reason: v.reason });
      if (cfg.alertUser !== undefined) {
        try {
          client.send({ userId: cfg.alertUser }, `Net alert:\n${fresh.slice(0, 10).map((v) => `- ${v.reason}`).join('\n')}`);
        } catch (e) {
          handleError(e, { logger: log, scope: 'alert' });
        }
      }
    },
    (e) => {
      handleError(e, { logger: log, scope: 'monitor' });
    },
  );
  client.connect();

  const shutdown = (): void => {
    monitor.stop();
    client.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('unhandledRejection', (e) => handleError(e, { logger: log, scope: 'unhandledRejection' }));
  process.on('uncaughtException', (e) => {
    handleError(e, { logger: log, scope: 'uncaughtException' });
    process.exit(1);
  });
}

main();
