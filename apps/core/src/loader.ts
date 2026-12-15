import { ConfigError, ServiceError } from '@rf/common';
import type { ServiceDefinition } from '@rf/sdk';

const SERVICE_NAME = /^[a-z][a-z0-9-]{1,31}$/;

/** Services are workspace packages named `@rf/svc-<name>` whose default export is a ServiceDefinition. */
export async function loadService(name: string): Promise<ServiceDefinition> {
  if (!SERVICE_NAME.test(name)) throw new ConfigError(`invalid service name: ${name}`);
  let mod: { default?: unknown };
  try {
    mod = (await import(`@rf/svc-${name}`)) as { default?: unknown };
  } catch (cause) {
    throw new ServiceError(`cannot load service @rf/svc-${name}`, { cause, context: { service: name } });
  }
  const def = mod.default as Partial<ServiceDefinition> | undefined;
  if (!def || typeof def.name !== 'string' || typeof def.handle !== 'function') {
    throw new ServiceError(`@rf/svc-${name} must default-export defineService({...})`, { context: { service: name } }, 'SERVICE_CONFLICT');
  }
  return def as ServiceDefinition;
}
