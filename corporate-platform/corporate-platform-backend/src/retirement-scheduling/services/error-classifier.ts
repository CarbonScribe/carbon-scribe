export type ExecutionErrorCategory = 'transient' | 'permanent' | 'unknown';

export interface RetryConfig {
  baseDelayMs: number;
  maxDelayMs: number;
  maxAttempts: number;
  jitterRatio: number;
}

const PERMANENT_PATTERNS: RegExp[] = [
  /insufficient/i,
  /balance/i,
  /inactive/i,
  /credit.*(status|not found|unavailable|expired|invalid)/i,
  /(status|not found|unavailable|expired|invalid).*credit/i,
  /invalid\s+schedule/i,
  /schedule.*(invalid|not found)/i,
  /validation/i,
  /invalid/i,
];

const TRANSIENT_PATTERNS: RegExp[] = [
  /\brpc\b/i,
  /network/i,
  /timeout|timed out|etimedout/i,
  /econnrefused|econnreset|enotfound|eai_again/i,
  /rate limit|too many requests|\b429\b/i,
  /service unavailable|\b50[234]\b/i,
  /socket hang up|fetch failed/i,
];

export function classifyExecutionError(
  error: unknown,
): ExecutionErrorCategory {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : String((error as { message?: unknown })?.message ?? error ?? '');

  if (PERMANENT_PATTERNS.some((pattern) => pattern.test(message))) {
    return 'permanent';
  }

  if (TRANSIENT_PATTERNS.some((pattern) => pattern.test(message))) {
    return 'transient';
  }

  return 'unknown';
}

function readPositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function resolveRetryConfig(
  env: NodeJS.ProcessEnv = process.env,
): RetryConfig {
  const baseDelayMs = readPositiveInt(
    env.RETIREMENT_RETRY_BASE_MS,
    60 * 1000,
  );
  const maxDelayMs = readPositiveInt(
    env.RETIREMENT_RETRY_MAX_MS,
    60 * 60 * 1000,
  );
  const maxAttempts = readPositiveInt(
    env.RETIREMENT_RETRY_MAX_ATTEMPTS,
    3,
  );
  const jitterRatioRaw = Number(env.RETIREMENT_RETRY_JITTER_RATIO);
  const jitterRatio =
    Number.isFinite(jitterRatioRaw) && jitterRatioRaw >= 0
      ? jitterRatioRaw
      : 0.2;

  return {
    baseDelayMs,
    maxDelayMs: Math.max(baseDelayMs, maxDelayMs),
    maxAttempts: Math.max(1, maxAttempts),
    jitterRatio,
  };
}

export function computeRetryDelay(
  attempt: number,
  config: RetryConfig,
  random: () => number = Math.random,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const exponential = Math.min(
    config.maxDelayMs,
    config.baseDelayMs * 2 ** (safeAttempt - 1),
  );
  const jitter = Math.floor(
    random() * exponential * Math.max(0, config.jitterRatio),
  );
  return Math.min(config.maxDelayMs, exponential + jitter);
}
