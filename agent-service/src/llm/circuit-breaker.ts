import type { Middleware } from "@anthropic-ai/sdk";
import { env } from "../config/env.js";
import { logger } from "../shared/logging/logger.js";
import { LlmUnavailableError } from "./errors.js";

// Circuit breaker around Anthropic API calls (#934).
//
// The SDK already retries an individual request (ANTHROPIC_MAX_RETRIES), but
// nothing tracked failures *across* requests: during an outage every agent
// run still fired requests and waited out timeouts and retry back-off, up to
// AGENT_REQUEST_TIMEOUT_MS each. That tied up connections and callers, and
// kept pushing requests at an API that was already returning 429/529.
//
//   closed    -> requests flow. Failures are counted over a rolling window;
//                reaching failureThreshold within windowMs opens the breaker.
//   open      -> every request is rejected at once with LlmUnavailableError
//                (503 + Retry-After) until openDurationMs has passed.
//   half-open -> up to halfOpenProbes requests may run as probes. When that
//                many probes have succeeded, the breaker closes. A probe that
//                fails reopens it for another openDurationMs.

export type CircuitState = "closed" | "open" | "half-open";

export interface CircuitBreakerOptions {
  /** Failures within windowMs that open the breaker. */
  failureThreshold: number;
  /** Rolling window over which failures are counted. */
  windowMs: number;
  /** How long the breaker stays open before allowing half-open probes. */
  openDurationMs: number;
  /** Concurrent probes allowed while half-open; that many successes close it. */
  halfOpenProbes: number;
  /** When false, the breaker never opens (kill switch). */
  enabled?: boolean;
  /** Clock, injectable for tests. */
  now?: () => number;
  /** Name used in log lines. */
  name?: string;
}

export interface CircuitBreakerSnapshot {
  state: CircuitState;
  enabled: boolean;
  failuresInWindow: number;
  failureThreshold: number;
  windowMs: number;
  openDurationMs: number;
  halfOpenProbes: number;
  /** ISO time the breaker last opened, if it is open or half-open. */
  openedAt?: string;
  /** Seconds until an open breaker allows probes again. */
  retryAfterSeconds?: number;
}

/**
 * One request's admission to the breaker. Settle it exactly once with
 * success(), failure() or release() (neutral: e.g. the caller cancelled, so
 * the outcome says nothing about Anthropic's health). Further calls are
 * ignored.
 */
export interface CircuitPermit {
  success(): void;
  failure(): void;
  release(): void;
}

export class CircuitBreaker {
  private readonly options: Required<CircuitBreakerOptions>;
  private state: CircuitState = "closed";
  private failures: number[] = [];
  private openedAt = 0;
  private probesInFlight = 0;
  private probeSuccesses = 0;
  // Bumped on every transition, so a permit granted under one state can't
  // affect the counters of a later one (e.g. a slow request admitted while
  // closed finishing after the breaker has already opened).
  private generation = 0;

  constructor(options: CircuitBreakerOptions) {
    // `??` rather than spread defaults, so an explicitly undefined value
    // (e.g. a test that mocks only part of env) still gets the default.
    this.options = {
      failureThreshold: options.failureThreshold ?? 5,
      windowMs: options.windowMs ?? 60000,
      openDurationMs: options.openDurationMs ?? 30000,
      halfOpenProbes: options.halfOpenProbes ?? 1,
      enabled: options.enabled ?? true,
      now: options.now ?? Date.now,
      name: options.name ?? "anthropic",
    };
  }

  getState(): CircuitState {
    this.refresh();
    return this.state;
  }

  /**
   * Throws LlmUnavailableError if a request would be rejected right now,
   * without reserving a probe slot. Use it to fail an agent run fast before
   * doing any work; the request itself still goes through acquire().
   */
  assertAvailable(): void {
    this.refresh();
    if (!this.options.enabled) return;
    if (this.state === "open") {
      throw new LlmUnavailableError(this.retryAfterSeconds());
    }
    if (
      this.state === "half-open" &&
      this.probesInFlight >= this.options.halfOpenProbes
    ) {
      throw new LlmUnavailableError(
        this.options.openDurationMs / 1000,
        "Anthropic API is recovering (circuit breaker half-open, all probes in flight)",
      );
    }
  }

  /** Admits one request or throws LlmUnavailableError. */
  acquire(): CircuitPermit {
    this.assertAvailable();

    const generation = this.generation;
    const isProbe = this.options.enabled && this.state === "half-open";
    if (isProbe) this.probesInFlight += 1;

    let settled = false;
    const settle = (outcome: "success" | "failure" | "release") => {
      if (settled) return;
      settled = true;
      if (generation !== this.generation) return; // stale: state moved on
      if (isProbe) this.probesInFlight -= 1;
      if (outcome === "success") this.onSuccess(isProbe);
      else if (outcome === "failure") this.onFailure();
    };

    return {
      success: () => settle("success"),
      failure: () => settle("failure"),
      release: () => settle("release"),
    };
  }

  snapshot(): CircuitBreakerSnapshot {
    this.refresh();
    this.pruneFailures();
    const snapshot: CircuitBreakerSnapshot = {
      state: this.state,
      enabled: this.options.enabled,
      failuresInWindow: this.failures.length,
      failureThreshold: this.options.failureThreshold,
      windowMs: this.options.windowMs,
      openDurationMs: this.options.openDurationMs,
      halfOpenProbes: this.options.halfOpenProbes,
    };
    if (this.state !== "closed") {
      snapshot.openedAt = new Date(this.openedAt).toISOString();
    }
    if (this.state === "open") {
      snapshot.retryAfterSeconds = this.retryAfterSeconds();
    }
    return snapshot;
  }

  /** Back to a fresh closed breaker. For tests and manual recovery. */
  reset(): void {
    this.failures = [];
    this.probesInFlight = 0;
    this.probeSuccesses = 0;
    this.openedAt = 0;
    if (this.state !== "closed") this.transition("closed", "reset");
    else this.generation += 1;
  }

  private onSuccess(isProbe: boolean): void {
    if (this.state !== "half-open" || !isProbe) return;
    this.probeSuccesses += 1;
    if (this.probeSuccesses >= this.options.halfOpenProbes) {
      this.failures = [];
      this.transition("closed", "half-open probes succeeded");
    }
  }

  private onFailure(): void {
    if (!this.options.enabled) return;
    if (this.state === "half-open") {
      this.open("half-open probe failed");
      return;
    }
    if (this.state !== "closed") return;
    this.failures.push(this.options.now());
    this.pruneFailures();
    if (this.failures.length >= this.options.failureThreshold) {
      this.open(
        `${this.failures.length} failures within ${this.options.windowMs}ms`,
      );
    }
  }

  private open(reason: string): void {
    this.openedAt = this.options.now();
    this.transition("open", reason);
  }

  /** Lazily moves open -> half-open once openDurationMs has elapsed. */
  private refresh(): void {
    if (
      this.state === "open" &&
      this.options.now() - this.openedAt >= this.options.openDurationMs
    ) {
      this.transition("half-open", "open duration elapsed");
    }
  }

  private transition(to: CircuitState, reason: string): void {
    const from = this.state;
    this.state = to;
    this.generation += 1;
    this.probesInFlight = 0;
    this.probeSuccesses = 0;
    const fields = {
      breaker: this.options.name,
      from,
      to,
      reason,
      failuresInWindow: this.failures.length,
    };
    if (to === "open") {
      logger.warn(
        { ...fields, retryAfterSeconds: this.retryAfterSeconds() },
        "LLM circuit breaker opened",
      );
    } else {
      logger.info(fields, `LLM circuit breaker ${to}`);
    }
  }

  private pruneFailures(): void {
    const cutoff = this.options.now() - this.options.windowMs;
    this.failures = this.failures.filter((at) => at > cutoff);
  }

  private retryAfterSeconds(): number {
    const remainingMs =
      this.openedAt + this.options.openDurationMs - this.options.now();
    return Math.max(1, Math.ceil(remainingMs / 1000));
  }
}

/**
 * Whether an HTTP status from Anthropic counts against the breaker: 5xx
 * (including 529 overloaded) and 429 rate limiting. Other 4xx responses are
 * our own validation errors and say nothing about Anthropic's health.
 */
export function isBreakerFailureStatus(status: number): boolean {
  return status >= 500 || status === 429;
}

export function createAnthropicCircuitBreaker(): CircuitBreaker {
  return new CircuitBreaker({
    name: "anthropic",
    enabled: env.llmCircuitBreakerEnabled,
    failureThreshold: env.llmCircuitBreakerFailureThreshold,
    windowMs: env.llmCircuitBreakerWindowMs,
    openDurationMs: env.llmCircuitBreakerOpenDurationMs,
    halfOpenProbes: env.llmCircuitBreakerHalfOpenProbes,
  });
}

/** The process-wide breaker shared by every Anthropic request. */
export const anthropicCircuitBreaker = createAnthropicCircuitBreaker();

/**
 * Anthropic client middleware that gates and records every HTTP attempt,
 * retries included. While the breaker is open it throws LlmUnavailableError
 * before sending anything; the SDK doesn't retry or wrap a non-retryable
 * middleware error, so it reaches the caller unchanged.
 *
 * Counted as failures: 5xx/529 and 429 responses, connection errors and
 * timeouts. A request the caller aborted (client disconnect, overall agent
 * deadline) is released without an outcome.
 */
export function circuitBreakerMiddleware(
  breaker: CircuitBreaker = anthropicCircuitBreaker,
): Middleware {
  return async (request, next, ctx) => {
    const permit = breaker.acquire();
    try {
      const response = await next(request);
      if (isBreakerFailureStatus(response.status)) permit.failure();
      else permit.success();
      return response;
    } catch (error) {
      if (ctx?.options?.signal?.aborted) permit.release();
      else permit.failure();
      throw error;
    }
  };
}
