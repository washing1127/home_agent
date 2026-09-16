export type SafeErrorCategory =
  | 'protocol'
  | 'validation'
  | 'permission'
  | 'conflict'
  | 'provider'
  | 'timeout'
  | 'cancelled'
  | 'configuration'
  | 'internal';

export type SafeErrorDetails = Readonly<Record<string, string | number | boolean | null>>;

export type SafeErrorOptions = {
  code: string;
  category: SafeErrorCategory;
  retryable: boolean;
  userMessage: string;
  adminMessage?: string;
  details?: SafeErrorDetails;
  retryAfterMs?: number;
  cause?: unknown;
};

const inspectCustom: unique symbol = Symbol.for('nodejs.util.inspect.custom') as never;

export class SafeError extends Error {
  readonly code: string;
  readonly category: SafeErrorCategory;
  readonly retryable: boolean;
  readonly userMessage: string;
  readonly adminMessage?: string;
  readonly details?: SafeErrorDetails;
  readonly retryAfterMs?: number;

  constructor(options: SafeErrorOptions) {
    super(options.userMessage, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'SafeError';
    this.code = options.code;
    this.category = options.category;
    this.retryable = options.retryable;
    this.userMessage = options.userMessage;
    if (options.adminMessage !== undefined) this.adminMessage = options.adminMessage;
    if (options.details !== undefined) this.details = Object.freeze({ ...options.details });
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }

  toJSON(): Record<string, unknown> {
    return {
      code: this.code,
      category: this.category,
      retryable: this.retryable,
      userMessage: this.userMessage,
      ...(this.adminMessage === undefined ? {} : { adminMessage: this.adminMessage }),
      ...(this.details === undefined ? {} : { details: this.details }),
      ...(this.retryAfterMs === undefined ? {} : { retryAfterMs: this.retryAfterMs }),
    };
  }

  [inspectCustom](): string {
    return `SafeError ${JSON.stringify(this.toJSON())}`;
  }
}

export function toSafeError(error: unknown): SafeError {
  if (error instanceof SafeError) return error;
  return new SafeError({
    code: 'INTERNAL_ERROR',
    category: 'internal',
    retryable: false,
    userMessage: '系统暂时无法完成该操作。',
    adminMessage: 'An unexpected internal error occurred.',
    cause: error,
  });
}
