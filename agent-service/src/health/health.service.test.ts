import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const modelsRetrieveMock = vi.fn();
vi.mock("../llm/client.js", () => ({
  anthropic: {
    models: { retrieve: (...args: unknown[]) => modelsRetrieveMock(...args) },
  },
  DEFAULT_MODEL: "claude-opus-5",
}));

const corporatePlatformGetMock = vi.fn();
vi.mock("../clients/corporate-platform.client.js", () => ({
  corporatePlatformClient: {
    http: { get: (...args: unknown[]) => corporatePlatformGetMock(...args) },
  },
}));

const projectPortalGetMock = vi.fn();
vi.mock("../clients/project-portal.client.js", () => ({
  projectPortalClient: {
    http: { get: (...args: unknown[]) => projectPortalGetMock(...args) },
  },
}));

const { getReadiness } = await import("./health.service.js");
const { env } = await import("../config/env.js");
const { anthropicCircuitBreaker } = await import("../llm/circuit-breaker.js");

describe("getReadiness", () => {
  beforeEach(() => {
    modelsRetrieveMock.mockReset();
    corporatePlatformGetMock.mockReset();
    projectPortalGetMock.mockReset();
    anthropicCircuitBreaker.reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    anthropicCircuitBreaker.reset();
  });

  // #934
  it("reports the Anthropic circuit breaker state", async () => {
    modelsRetrieveMock.mockResolvedValue({ id: "claude-opus-5" });
    corporatePlatformGetMock.mockResolvedValue({ status: 200 });
    projectPortalGetMock.mockResolvedValue({ status: 200 });

    const result = await getReadiness();

    expect(result.circuitBreaker).toMatchObject({
      state: "closed",
      failuresInWindow: 0,
    });
  });

  it("reports Anthropic unhealthy without calling it while the breaker is open", async () => {
    corporatePlatformGetMock.mockResolvedValue({ status: 200 });
    projectPortalGetMock.mockResolvedValue({ status: 200 });
    const threshold = anthropicCircuitBreaker.snapshot().failureThreshold;
    for (let i = 0; i < threshold; i++) {
      anthropicCircuitBreaker.acquire().failure();
    }

    const result = await getReadiness();

    expect(modelsRetrieveMock).not.toHaveBeenCalled();
    expect(result.status).toBe("unhealthy");
    expect(result.checks.anthropic).toEqual({
      status: "unhealthy",
      error: "Anthropic API circuit breaker is open",
    });
    expect(result.circuitBreaker.state).toBe("open");
    expect(result.circuitBreaker.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  it("returns healthy with per-check latency when every dependency is reachable", async () => {
    modelsRetrieveMock.mockResolvedValue({ id: "claude-opus-5" });
    corporatePlatformGetMock.mockResolvedValue({ status: 200 });
    projectPortalGetMock.mockResolvedValue({ status: 200 });

    const result = await getReadiness();

    expect(result.status).toBe("healthy");
    expect(result.checks.anthropic.status).toBe("healthy");
    expect(result.checks.anthropic.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.checks.corporatePlatform.status).toBe("healthy");
    expect(result.checks.projectPortal.status).toBe("healthy");
    expect(typeof result.uptimeSeconds).toBe("number");
  });

  it("skips upstream readiness probes in fixture mode", async () => {
    const previousCorporatePlatformMock = env.mockCorporatePlatform;
    const previousProjectPortalMock = env.mockProjectPortal;
    env.mockCorporatePlatform = true;
    env.mockProjectPortal = true;
    modelsRetrieveMock.mockResolvedValue({ id: "claude-opus-5" });

    try {
      const result = await getReadiness();

      expect(result.status).toBe("healthy");
      expect(result.checks.corporatePlatform).toEqual({
        status: "healthy",
        latencyMs: 0,
      });
      expect(result.checks.projectPortal).toEqual({
        status: "healthy",
        latencyMs: 0,
      });
      expect(corporatePlatformGetMock).not.toHaveBeenCalled();
      expect(projectPortalGetMock).not.toHaveBeenCalled();
    } finally {
      env.mockCorporatePlatform = previousCorporatePlatformMock;
      env.mockProjectPortal = previousProjectPortalMock;
    }
  });

  it("returns unhealthy with per-dependency detail when the Anthropic API is down", async () => {
    modelsRetrieveMock.mockRejectedValue(new Error("401 unauthorized"));
    corporatePlatformGetMock.mockResolvedValue({ status: 200 });
    projectPortalGetMock.mockResolvedValue({ status: 200 });

    const result = await getReadiness();

    expect(result.status).toBe("unhealthy");
    expect(result.checks.anthropic).toEqual({
      status: "unhealthy",
      error: "401 unauthorized",
    });
    expect(result.checks.corporatePlatform.status).toBe("healthy");
    expect(result.checks.projectPortal.status).toBe("healthy");
  });

  it("returns unhealthy with per-dependency detail when corporate-platform is unreachable", async () => {
    modelsRetrieveMock.mockResolvedValue({ id: "claude-opus-5" });
    corporatePlatformGetMock.mockRejectedValue(new Error("ECONNREFUSED"));
    projectPortalGetMock.mockResolvedValue({ status: 200 });

    const result = await getReadiness();

    expect(result.status).toBe("unhealthy");
    expect(result.checks.corporatePlatform).toEqual({
      status: "unhealthy",
      error: "ECONNREFUSED",
    });
    expect(result.checks.anthropic.status).toBe("healthy");
    expect(result.checks.projectPortal.status).toBe("healthy");
  });

  it("returns unhealthy with per-dependency detail when project-portal is unreachable", async () => {
    modelsRetrieveMock.mockResolvedValue({ id: "claude-opus-5" });
    corporatePlatformGetMock.mockResolvedValue({ status: 200 });
    projectPortalGetMock.mockRejectedValue(new Error("ECONNREFUSED"));

    const result = await getReadiness();

    expect(result.status).toBe("unhealthy");
    expect(result.checks.projectPortal).toEqual({
      status: "unhealthy",
      error: "ECONNREFUSED",
    });
  });

  it("times out a hung dependency instead of waiting for it forever", async () => {
    vi.useFakeTimers();
    modelsRetrieveMock.mockReturnValue(new Promise(() => {})); // never resolves
    corporatePlatformGetMock.mockResolvedValue({ status: 200 });
    projectPortalGetMock.mockResolvedValue({ status: 200 });

    const resultPromise = getReadiness();
    await vi.advanceTimersByTimeAsync(3000);
    const result = await resultPromise;

    expect(result.status).toBe("unhealthy");
    expect(result.checks.anthropic).toEqual({
      status: "unhealthy",
      error: "Anthropic API check timed out",
    });
  });
});
