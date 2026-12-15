import { defineService } from '@rf/sdk';

export default defineService({
  name: 'ping',
  version: '1.0.0',
  description: 'Liveness check',
  triggers: [{ type: 'command', name: 'ping', help: '/ping' }],
  handle: () => 'pong',
});
