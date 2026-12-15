import { randomUUID } from 'node:crypto';
import { briefMessage, toAppError } from './errors.js';
import type { Logger } from './logger.js';

export interface HandledError {
  code: string;
  correlationId: string;
  userMessage: string;
  retryable: boolean;
}

export function newCorrelationId(): string {
  return randomUUID().slice(0, 8);
}

/**
 * The ONLY place errors are turned into logs and user-facing text.
 * Emits exactly one brief line: code, message, location (fn@file:line), correlation id.
 */
export function handleError(err: unknown, ctx: { logger: Logger; scope: string; correlationId?: string }): HandledError {
  const e = toAppError(err);
  const cid = ctx.correlationId ?? newCorrelationId();
  const level = e.category === 'auth' || e.category === 'validation' || e.category === 'rate_limit' ? 'warn' : 'error';
  const fields: Record<string, unknown> = {
    code: e.code,
    cat: e.category,
    loc: e.location,
    cid,
    scope: ctx.scope,
    retry: e.retryable,
  };
  if (e.cause !== undefined) fields.cause = briefMessage(e.cause, 120);
  if (Object.keys(e.context).length > 0) fields.ctx = e.context;
  ctx.logger[level](briefMessage(e), fields);
  return { code: e.code, correlationId: cid, userMessage: `${e.safeMessage} [${e.code}#${cid}]`, retryable: e.retryable };
}
