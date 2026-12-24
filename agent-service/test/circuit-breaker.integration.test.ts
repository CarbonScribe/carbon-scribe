import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Anthropic circuit breaker (#934), end to end through the real createApp()
// wiring: auth, rate limit, the requireLlmAvailable route guard, the real
// discovery agent and the real error handler. Only the Anthropic client
// (the shared test double), the audit log and the approval queue are faked.

const SECRET = "circuit-breaker-test-secret";
vi.hoisted(() => {
  process.env.CORPORATE_PLATFORM_JWT_SECRET = "circuit-breaker-test-secret";
});

const auditRecord = vi.fn().mockResolvedValue(undefined);
vi.mock("../src/shared/audit/audit-log.service.js", () => ({
  auditLog: { record: (...args: unknown[]) => auditRecord(...args) },
  truncateToolOutput: (output: unknown) => output,
}));

const approvalQueue = vi.fn().mockResolvedValue(undefined);
vi.mock("../src/shared/approvals/approval.service.js", () => ({
  approvalService: { queue: (...args: unknown[]) => approvalQueue(...args) },
}));

vi.mock("../src/llm/client.js", async () => {
  const { buildAnthropicClientModule } =
    await import("../src/test-utils/anthropic-client.double.js");
  return buildAnthropicClientModule();
});

const { toolRunnerMock } =
  await import("../src/test-utils/anthropic-client.double.js");
const { createApp } = await import("../src/app.js");
const { env } = await import("../src/config/env.js");
const { anthropicCircuitBreaker } =
  await import("../src/llm/circuit-breaker.js");
const { LlmUnavailableError } = await import("../src/llm/errors.js");
const { signServiceToken } =
  await import("../src/shared/auth/service-token.js");

function openBreaker() {
  for (let i = 0; i < env.llmCircuitBreakerFailureThreshold; i++) {
    anthropicCircuitBreaker.acquire().failure();
  }
  expect(anthropicCircuitBreaker.getState()).toBe("open");
}

function runDiscovery() {
  const token = signServiceToken("corporate-platform", SECRET);
  return request(createApp())
    .post("/agents/discovery/run")
    .set("Authorization", `Bearer ${token}`)
    .send({ requestId: "req-cb-1", requestedBy: "user-1", input: {} });
}

describe("Anthropic circuit breaker (#934)", () => {
  beforeEach(() => {
    anthropicCircuitBreaker.reset();
    toolRunnerMock.mockReset();
    auditRecord.mockClear();
    approvalQueue.mockClear();
  });

  afterEach(() => {
    anthropicCircuitBreaker.reset();
  });

  it("returns 503 with Retry-After while open, without calling the Anthropic client", async () => {
    openBreaker();

    const res = await runDiscovery();

    expect(res.status).toBe(503);
    expect(Number(res.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect(res.body).toMatchObject({
      error: "llm_unavailable",
      retryAfterSeconds: Number(res.headers["retry-after"]),
    });
    expect(toolRunnerMock).not.toHaveBeenCalled();
    expect(approvalQueue).not.toHaveBeenCalled();
  });

  it("returns 503 when the breaker opens in the middle of a run", async () => {
    toolRunnerMock.mockReturnValue({
      params: { messages: [] },
      // eslint-disable-next-line require-yield
      async *[Symbol.asyncIterator]() {
        throw new LlmUnavailableError(12);
      },
    });

    const res = await runDiscovery();

    expect(toolRunnerMock).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(503);
    expect(res.headers["retry-after"]).toBe("12");
    // The failed run is still audited, but nothing is queued for approval.
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ agent: "discovery", status: "failed" }),
    );
    expect(approvalQueue).not.toHaveBeenCalled();
  });

  it("lets agent runs through again once the breaker has recovered", async () => {
    openBreaker();
    anthropicCircuitBreaker.reset();
    toolRunnerMock.mockReturnValue({
      params: { messages: [] },
      async *[Symbol.asyncIterator]() {
        yield {
          stop_reason: "end_turn",
          content: [
            {
              type: "text",
              text: JSON.stringify({ recommendations: [], citations: [] }),
            },
          ],
          usage: { input_tokens: 10, output_tokens: 10 },
        };
      },
    });

    const res = await runDiscovery();

    expect(toolRunnerMock).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
  });
});
