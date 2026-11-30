import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type ErrorCategory =
  | 'config'
  | 'validation'
  | 'auth'
  | 'rate_limit'
  | 'network'
  | 'monitor'
  | 'internal';

interface CodeSpec {
  category: ErrorCategory;
  /** Only text safe to show to a QQ user. Never include internals. */
  safeMessage: string;
  retryable: boolean;
}

/** Single registry of stable error codes. Add new codes here, never ad hoc. */
export const ERROR_CODES = {
  CONFIG_INVALID: { category: 'config', safeMessage: 'Service is misconfigured.', retryable: false },
  CONFIG_SECRET_MISSING: { category: 'config', safeMessage: 'Service is misconfigured.', retryable: false },
  VALIDATION_INPUT: { category: 'validation', safeMessage: 'Invalid input.', retryable: false },
  VALIDATION_TOO_LARGE: { category: 'validation', safeMessage: 'Input is too large.', retryable: false },
  AUTH_FORBIDDEN: { category: 'auth', safeMessage: 'Not permitted.', retryable: false },
  RATE_LIMITED: { category: 'rate_limit', safeMessage: 'Too many requests, slow down.', retryable: true },
  NETWORK_UNAVAILABLE: { category: 'network', safeMessage: 'Upstream is unavailable.', retryable: true },
  NETWORK_PROTOCOL: { category: 'network', safeMessage: 'Bad upstream response.', retryable: false },
  MONITOR_UNSUPPORTED: { category: 'monitor', safeMessage: 'Monitoring is not supported here.', retryable: false },
  MONITOR_FAILED: { category: 'monitor', safeMessage: 'Monitoring failed.', retryable: true },
  INTERNAL_UNEXPECTED: { category: 'internal', safeMessage: 'Internal error.', retryable: false },
} as const satisfies Record<string, CodeSpec>;

export type ErrorCode = keyof typeof ERROR_CODES;

const SKIP_FRAME = /[\\/]errors\.[tj]s|node:internal|node_modules/;

/** Returns "fn@relative/file.ts:line" for the first frame outside this module. */
export function captureLocation(stack: string | undefined): string {
  if (!stack) return 'unknown';
  for (const raw of stack.split('\n').slice(1)) {
    const line = raw.trim();
    if (!line.startsWith('at ') || SKIP_FRAME.test(line)) continue;
    const m = /^at (?:(.+?) \()?(.+?):(\d+):\d+\)?$/.exec(line);
    if (!m) continue;
    let file = m[2] ?? '';
    try {
      if (file.startsWith('file:')) file = fileURLToPath(file);
      file = path.relative(process.cwd(), file);
    } catch {
      // keep raw file text
    }
    return `${m[1] ? `${m[1]}@` : ''}${file.replace(/\\/g, '/')}:${m[3]}`;
  }
  return 'unknown';
}

export interface AppErrorOptions {
  cause?: unknown;
  /** Small non-secret facts useful for debugging. Redacted by the logger. */
  context?: Record<string, unknown>;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly category: ErrorCategory;
  readonly retryable: boolean;
  readonly safeMessage: string;
  readonly location: string;
  readonly context: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    const spec: CodeSpec = ERROR_CODES[code];
    this.name = new.target.name;
    this.code = code;
    this.category = spec.category;
    this.retryable = spec.retryable;
    this.safeMessage = spec.safeMessage;
    this.context = options.context ?? {};
    this.location = captureLocation(this.stack);
  }
}

export class ConfigError extends AppError {
  constructor(message: string, options?: AppErrorOptions, code: 'CONFIG_INVALID' | 'CONFIG_SECRET_MISSING' = 'CONFIG_INVALID') {
    super(code, message, options);
  }
}
export class ValidationError extends AppError {
  constructor(message: string, options?: AppErrorOptions, code: 'VALIDATION_INPUT' | 'VALIDATION_TOO_LARGE' = 'VALIDATION_INPUT') {
    super(code, message, options);
  }
}
export class AuthError extends AppError {
  constructor(message: string, options?: AppErrorOptions) {
    super('AUTH_FORBIDDEN', message, options);
  }
}
export class RateLimitError extends AppError {
  constructor(message: string, options?: AppErrorOptions) {
    super('RATE_LIMITED', message, options);
  }
}
export class NetworkError extends AppError {
  constructor(message: string, options?: AppErrorOptions, code: 'NETWORK_UNAVAILABLE' | 'NETWORK_PROTOCOL' = 'NETWORK_UNAVAILABLE') {
    super(code, message, options);
  }
}
export class MonitorError extends AppError {
  constructor(message: string, options?: AppErrorOptions, code: 'MONITOR_UNSUPPORTED' | 'MONITOR_FAILED' = 'MONITOR_FAILED') {
    super(code, message, options);
  }
}

/** Wrap anything caught into an AppError, keeping the original as `cause` and its origin location. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const wrapped = new AppError('INTERNAL_UNEXPECTED', briefMessage(err), { cause: err });
  if (err instanceof Error) {
    const origin = captureLocation(err.stack);
    if (origin !== 'unknown') {
      Object.defineProperty(wrapped, 'location', { value: origin });
    }
  }
  return wrapped;
}

export function briefMessage(err: unknown, max = 160): string {
  const text = err instanceof Error ? err.message : typeof err === 'string' ? err : 'non-error value thrown';
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}...` : oneLine;
}
