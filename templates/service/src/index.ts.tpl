import { defineService } from '@rf/sdk';

/**
 * A service reacts to triggers and talks to QQ only through `ctx` (no NapCat, tokens or bus details).
 *  - command trigger : "/__NAME__ <args>"
 *  - keyword trigger : a fixed phrase, e.g. "__NAME__ go"; text after the phrase arrives in call.args
 * Return a string to reply. For long jobs reply "accepted" now and report later with ctx.send().
 */
export default defineService({
  name: '__NAME__',
  version: '0.1.0',
  description: 'TODO: what __NAME__ does',
  triggers: [
    { type: 'command', name: '__NAME__', help: '/__NAME__' },
    // { type: 'keyword', words: ['some fixed phrase'], help: 'some fixed phrase' },
  ],
  // network: [{ host: 'api.example.com', port: 443 }],   // outbound hosts this service needs (auto-whitelisted)
  start(ctx) {
    ctx.log.info('__NAME__ ready');
  },
  handle(call) {
    return `__NAME__ received: ${call.args.join(' ') || '(no args)'}`;
  },
});
