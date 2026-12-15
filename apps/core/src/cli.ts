import { createBus } from '@rf/bus';
import { ConfigError, createLogger, handleError, readSecret, registerSecret, type Env, type Logger } from '@rf/common';
import { runService } from '@rf/sdk';
import { startCore } from './app.js';
import { loadConfig } from './config.js';
import { loadService } from './loader.js';
import { scaffoldService } from './scaffold.js';
import { runSetup } from './setup.js';
import { runStatus } from './status.js';

const USAGE = `rf <command>
  setup [--user <qq>] [--account <qq>]   generate tokens/config (idempotent)
  start                                  run the core (default); shows a QR code until QQ is logged in
  status                                 health report: NapCat, QQ login, OneBot, NATS
  worker <service>                       run one service as a separate process on NATS
  new-service <name>                     scaffold services/<name>
`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function fatal(e: unknown, log: Logger): never {
  handleError(e, { logger: log, scope: 'startup' });
  process.exit(1);
}

function installSignals(stop: () => Promise<void>, log: Logger): void {
  const shutdown = (): void => {
    stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('unhandledRejection', (e) => handleError(e, { logger: log, scope: 'unhandledRejection' }));
  process.on('uncaughtException', (e) => {
    handleError(e, { logger: log, scope: 'uncaughtException' });
    process.exit(1);
  });
}

async function main(): Promise<void> {
  const [cmd = 'start', ...args] = process.argv.slice(2);
  const env: Env = process.env;
  const boot = createLogger('info');
  try {
    switch (cmd) {
      case 'setup':
        runSetup({ root: process.cwd(), user: flag(args, 'user'), account: flag(args, 'account') });
        return;
      case 'new-service':
        scaffoldService(process.cwd(), args[0] ?? '');
        return;
      case 'status': {
        const cfg = loadConfig(env);
        registerSecret(cfg.onebotToken);
        registerSecret(cfg.napcatWebuiToken);
        const ok = await runStatus(cfg, createLogger(cfg.logLevel));
        process.exit(ok ? 0 : 1);
        return;
      }
      case 'worker': {
        const name = args[0] ?? '';
        const natsUrl = env.NATS_URL?.trim();
        if (!natsUrl) throw new ConfigError('worker mode needs NATS_URL');
        const natsToken = readSecret({ ...env, NATS_TOKEN_FILE: env.NATS_TOKEN_FILE ?? './secrets/nats_token.txt' }, 'NATS_TOKEN', undefined, false);
        registerSecret(natsToken);
        const log = createLogger((env.LOG_LEVEL as 'info' | undefined) ?? 'info');
        const bus = await createBus({ natsUrl, natsToken, onError: (e) => handleError(e, { logger: log, scope: 'bus' }) });
        const svc = await runService(await loadService(name), { bus, logger: log, env });
        installSignals(async () => {
          await svc.stop();
          await bus.close();
        }, log);
        return;
      }
      case 'start': {
        const cfg = loadConfig(env);
        const log = createLogger(cfg.logLevel);
        const core = await startCore(cfg, env, log);
        installSignals(() => core.stop(), log);
        return;
      }
      default:
        process.stdout.write(USAGE);
        process.exit(cmd === 'help' || cmd === '--help' ? 0 : 1);
    }
  } catch (e) {
    fatal(e, boot);
  }
}

void main();
