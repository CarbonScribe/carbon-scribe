import type { APIRequest, MiddlewareContext } from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../shared/logging/logger.js";
import {
  CircuitBreaker,
  circuitBreakerMiddleware,
  isBreakerFailureStatus,
} from "./circuit-breaker.js";
import { LlmUnavailableError } from "./errors.js";

let clock = 0;

function makeBreaker(
  overrides: Partial<ConstructorParameters<typeof CircuitBreaker>[0]> = {},
) {
  return new CircuitBreaker({
    failureThreshold: 3,
    windowMs: 10_000,
    openDurationMs: 5_000,
    halfOpenProbes: 2,
    now: () => clock,
    ...overrides,
  });
}

function fail(breaker: CircuitBreaker, times = 1) {
  for (let i = 0; i < times; i++) breaker.acquire().failure();
}

beforeEach(() => {
  clock = 1_000_000;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CircuitBreaker state transitions", () => {
  it("starts closed and admits requests", () => {
    const breaker = makeBreaker();
    expect(breaker.getState()).toBe("closed");
    expect(() => breaker.acquire()).not.toThrow();
  });

  it("opens once failures within the window reach the threshold", () => {
    const breaker = makeBreaker();
    fail(breaker, 2);
    expect(breaker.getState()).toBe("closed");
    fail(breaker);
    expect(breaker.getState()).toBe("open");
  });

  it("only counts failures inside the rolling window", () => {
    const breaker = makeBreaker();
    fail(breaker, 2);
    clock += 10_001; // both earlier failures age out
    fail(breaker, 2);
    expect(breaker.getState()).toBe("closed");
    expect(breaker.snapshot().failuresInWindow).toBe(2);
    fail(breaker);
    expect(breaker.getState()).toBe("open");
  });

  it("rejects immediately while open, with Retry-After for the remaining open time", () => {
    const breaker = makeBreaker();
    fail(breaker, 3);
    clock += 1_500;

    let thrown: unknown;
    try {
      breaker.acquire();
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(LlmUnavailableError);
    expect((thrown as LlmUnavailableError).retryAfterSeconds).toBe(4);
    expect(() => breaker.assertAvailable()).toThrow(LlmUnavailableError);
  });

  it("moves to half-open after the open duration and closes after enough successful probes", () => {
    const breaker = makeBreaker();
    fail(breaker, 3);
    clock += 5_000;
    expect(breaker.getState()).toBe("half-open");

    const probe1 = breaker.acquire();
    const probe2 = breaker.acquire();
    // Both probe slots are taken: further requests are rejected.
    expect(() => breaker.acquire()).toThrow(LlmUnavailableError);

    probe1.success();
    expect(breaker.getState()).toBe("half-open");
    probe2.success();
    expect(breaker.getState()).toBe("closed");
    expect(breaker.snapshot().failuresInWindow).toBe(0);
  });

  it("reopens when a half-open probe fails", () => {
    const breaker = makeBreaker();
    fail(breaker, 3);
    clock += 5_000;
    breaker.acquire().failure();
    expect(breaker.getState()).toBe("open");
    expect(breaker.snapshot().retryAfterSeconds).toBe(5);
  });

  it("frees a probe slot when a probe is released without an outcome", () => {
    const breaker = makeBreaker({ halfOpenProbes: 1 });
    fail(breaker, 3);
    clock += 5_000;
    const probe = breaker.acquire();
    expect(() => breaker.acquire()).toThrow(LlmUnavailableError);
    probe.release();
    expect(breaker.getState()).toBe("half-open");
    expect(() => breaker.acquire()).not.toThrow();
  });

  it("ignores outcomes from requests admitted before the last transition", () => {
    const breaker = makeBreaker();
    const slow = breaker.acquire(); // admitted while closed
    fail(breaker, 3); // opens
    clock += 5_000; // half-open
    slow.success(); // stale: must not count as a probe success
    slow.failure(); // already settled: ignored
    expect(breaker.getState()).toBe("half-open");
  });

  it("never opens when disabled", () => {
    const breaker = makeBreaker({ enabled: false });
    fail(breaker, 10);
    expect(breaker.getState()).toBe("closed");
    expect(() => breaker.acquire()).not.toThrow();
  });

  it("logs every state transition", () => {
    const warn = vi.spyOn(logger, "warn");
    const info = vi.spyOn(logger, "info");
    const breaker = makeBreaker({ halfOpenProbes: 1 });

    fail(breaker, 3);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ from: "closed", to: "open" }),
      "LLM circuit breaker opened",
    );

    clock += 5_000;
    breaker.getState();
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ from: "open", to: "half-open" }),
      "LLM circuit breaker half-open",
    );

    breaker.acquire().success();
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ from: "half-open", to: "closed" }),
      "LLM circuit breaker closed",
    );
  });

  it("reports its state in a snapshot", () => {
    const breaker = makeBreaker();
    expect(breaker.snapshot()).toMatchObject({
      state: "closed",
      enabled: true,
      failuresInWindow: 0,
      failureThreshold: 3,
    });
    fail(breaker, 3);
    expect(breaker.snapshot()).toMatchObject({
      state: "open",
      failuresInWindow: 3,
      retryAfterSeconds: 5,
      openedAt: new Date(clock).toISOString(),
    });
  });
});

describe("isBreakerFailureStatus", () => {
  it.each([500, 502, 503, 529, 429])("counts %i as a failure", (status) => {
    expect(isBreakerFailureStatus(status)).toBe(true);
  });

  it.each([200, 400, 401, 403, 404, 413, 422])(
    "does not count %i as a failure",
    (status) => {
      expect(isBreakerFailureStatus(status)).toBe(false);
    },
  );
});

describe("circuitBreakerMiddleware", () => {
  const request = { headers: new Headers() } as unknown as APIRequest;
  const ctx = (signal?: AbortSignal) =>
    ({ options: signal ? { signal } : {} }) as unknown as MiddlewareContext;

  it("records 5xx/529 responses as failures and opens the breaker", async () => {
    const breaker = makeBreaker();
    const mw = circuitBreakerMiddleware(breaker);
    for (const status of [500, 529, 503]) {
      await mw(request, async () => new Response(null, { status }), ctx());
    }
    expect(breaker.getState()).toBe("open");
  });

  it("does not count 4xx validation errors", async () => {
    const breaker = makeBreaker();
    const mw = circuitBreakerMiddleware(breaker);
    for (let i = 0; i < 5; i++) {
      await mw(request, async () => new Response(null, { status: 400 }), ctx());
    }
    expect(breaker.getState()).toBe("closed");
    expect(breaker.snapshot().failuresInWindow).toBe(0);
  });

  it("counts connection errors and timeouts", async () => {
    const breaker = makeBreaker();
    const mw = circuitBreakerMiddleware(breaker);
    const errors = [
      new TypeError("fetch failed"),
      Object.assign(new Error("The operation was aborted"), {
        name: "AbortError",
      }),
      new Error("Request timed out"),
    ];
    for (const error of errors) {
      await expect(
        mw(
          request,
          async () => {
            throw error;
          },
          ctx(),
        ),
      ).rejects.toBe(error);
    }
    expect(breaker.getState()).toBe("open");
  });

  it("does not count a request the caller aborted", async () => {
    const breaker = makeBreaker();
    const mw = circuitBreakerMiddleware(breaker);
    const controller = new AbortController();
    controller.abort();
    for (let i = 0; i < 5; i++) {
      await expect(
        mw(
          request,
          async () => {
            throw new Error("aborted");
          },
          ctx(controller.signal),
        ),
      ).rejects.toThrow("aborted");
    }
    expect(breaker.getState()).toBe("closed");
  });

  it("rejects without calling next while open", async () => {
    const breaker = makeBreaker();
    fail(breaker, 3);
    const next = vi.fn();
    await expect(
      circuitBreakerMiddleware(breaker)(request, next, ctx()),
    ).rejects.toBeInstanceOf(LlmUnavailableError);
    expect(next).not.toHaveBeenCalled();
  });

  it("closes again when half-open probes succeed", async () => {
    const breaker = makeBreaker({ halfOpenProbes: 1 });
    fail(breaker, 3);
    clock += 5_000;
    await circuitBreakerMiddleware(breaker)(
      request,
      async () => new Response(null, { status: 200 }),
      ctx(),
    );
    expect(breaker.getState()).toBe("closed");
  });
});
