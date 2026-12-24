import "dotenv/config";
import {
  DEFAULT_MAX_ITERATIONS,
  DEFAULT_MAX_TOKENS_PER_RUN,
} from "../llm/budget.js";
import { DEFAULT_MAX_REQUEST_BODY_BYTES } from "../shared/middleware/body-limit.js";

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

function positiveInteger(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function boolean(name: string, fallback = false): boolean {
  const value = process.env[name];
  if (value === undefined || value === "") {
    return fallback;
  }
  return value.toLowerCase() === "true" || value === "1";
}

// Service-to-service auth (issue #579): each upstream caller signs its own
// short-lived HS256 JWT with its own secret and sends it as
// `Authorization: Bearer <token>` (the same Bearer convention
// corporate-platform and project-portal already use for their own
// user-facing JWTs — see their respective auth packages). Keying secrets
// per issuer, rather than one shared secret for every caller, means
// rotating or revoking one caller's credential never affects the others.
// An issuer with no configured secret (empty string) can never
// authenticate — see shared/middleware/auth.middleware.ts, which treats a
// falsy secret as "this issuer isn't trusted" rather than verifying
// against an empty key.
const serviceTokenSecrets: Record<string, string> = {
  "corporate-platform": process.env.CORPORATE_PLATFORM_JWT_SECRET ?? "",
  "project-portal": process.env.PROJECT_PORTAL_JWT_SECRET ?? "",
};

export const env = {
  port: Number(process.env.PORT ?? 4500),
  nodeEnv: process.env.NODE_ENV ?? "development",

  anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? "",
  agentModel: process.env.AGENT_MODEL ?? "claude-opus-5",
  anthropicMaxRetries: positiveInteger("ANTHROPIC_MAX_RETRIES", 2),
  anthropicTimeoutMs: positiveInteger("ANTHROPIC_TIMEOUT_MS", 60000),

  // Circuit breaker around Anthropic API calls (#934) — see
  // llm/circuit-breaker.ts. Opens after FAILURE_THRESHOLD failures (5xx,
  // 529, 429, connection errors, timeouts) within WINDOW_MS, rejects agent
  // runs with 503 for OPEN_DURATION_MS, then lets HALF_OPEN_PROBES requests
  // through; that many successes close it again.
  llmCircuitBreakerEnabled: boolean("LLM_CIRCUIT_BREAKER_ENABLED", true),
  llmCircuitBreakerFailureThreshold: positiveInteger(
    "LLM_CIRCUIT_BREAKER_FAILURE_THRESHOLD",
    5,
  ),
  llmCircuitBreakerWindowMs: positiveInteger(
    "LLM_CIRCUIT_BREAKER_WINDOW_MS",
    60000,
  ),
  llmCircuitBreakerOpenDurationMs: positiveInteger(
    "LLM_CIRCUIT_BREAKER_OPEN_DURATION_MS",
    30000,
  ),
  llmCircuitBreakerHalfOpenProbes: positiveInteger(
    "LLM_CIRCUIT_BREAKER_HALF_OPEN_PROBES",
    1,
  ),

  agentServiceJwtSecret: process.env.AGENT_SERVICE_JWT_SECRET ?? "",
  projectPortalOutboundJwtSecret:
    process.env.PROJECT_PORTAL_OUTBOUND_JWT_SECRET ?? "",

  serviceTokenSecrets,
  approvalReviewerServices: (process.env.APPROVAL_REVIEWER_SERVICES ?? "")
    .split(",")
    .map((service) => service.trim())
    .filter(Boolean),
  approvalOutboxPollIntervalMs: positiveInteger(
    "APPROVAL_OUTBOX_POLL_INTERVAL_MS",
    3000,
  ),
  approvalOutboxBatchSize: positiveInteger("APPROVAL_OUTBOX_BATCH_SIZE", 20),
  approvalOutboxMaxAttempts: positiveInteger("APPROVAL_OUTBOX_MAX_ATTEMPTS", 5),
  approvalOutboxLockTimeoutMs: positiveInteger(
    "APPROVAL_OUTBOX_LOCK_TIMEOUT_MS",
    60000,
  ),
  approvalOutboxRetryBaseMs: positiveInteger(
    "APPROVAL_OUTBOX_RETRY_BASE_MS",
    1000,
  ),
  approvalOutboxRetryMaxMs: positiveInteger(
    "APPROVAL_OUTBOX_RETRY_MAX_MS",
    60000,
  ),

  corporatePlatformBaseUrl: required(
    "CORPORATE_PLATFORM_BASE_URL",
    "http://localhost:3000",
  ),
  projectPortalBaseUrl: required(
    "PROJECT_PORTAL_BASE_URL",
    "http://localhost:8080",
  ),
  mockProjectPortal:
    boolean("AGENT_SERVICE_MOCK_UPSTREAMS") ||
    boolean("AGENT_SERVICE_MOCK_PROJECT_PORTAL") ||
    boolean("MOCK_PROJECT_PORTAL"),
  mockCorporatePlatform:
    boolean("AGENT_SERVICE_MOCK_UPSTREAMS") ||
    boolean("AGENT_SERVICE_MOCK_CORPORATE_PLATFORM") ||
    boolean("MOCK_CORPORATE_PLATFORM"),

  agentAuditDatabaseUrl: required(
    "AGENT_AUDIT_DATABASE_URL",
    "postgres://postgres:postgres@localhost:5432/agent_service",
  ),

  // Shared, cost-aware budget for every agent run (#701): one iteration cap
  // and one cumulative-token cap, instead of each of the four agents
  // hardcoding its own copy. See llm/budget.ts for the defaults' reasoning.
  agentMaxIterations: positiveInteger(
    "AGENT_MAX_ITERATIONS",
    DEFAULT_MAX_ITERATIONS,
  ),
  agentMaxTokensPerRun: positiveInteger(
    "AGENT_MAX_TOKENS_PER_RUN",
    DEFAULT_MAX_TOKENS_PER_RUN,
  ),
  agentRateLimitPerMinute: positiveInteger("AGENT_RATE_LIMIT_PER_MINUTE", 60),
  agentRateLimits: {
    discovery: positiveInteger(
      "AGENT_RATE_LIMIT_DISCOVERY_PER_MINUTE",
      Number(process.env.AGENT_RATE_LIMIT_PER_MINUTE ?? 60),
    ),
    "pdd-draft": positiveInteger(
      "AGENT_RATE_LIMIT_PDD_DRAFT_PER_MINUTE",
      Number(process.env.AGENT_RATE_LIMIT_PER_MINUTE ?? 60),
    ),
    "compliance-report": positiveInteger(
      "AGENT_RATE_LIMIT_COMPLIANCE_REPORT_PER_MINUTE",
      Number(process.env.AGENT_RATE_LIMIT_PER_MINUTE ?? 60),
    ),
    "alert-triage": positiveInteger(
      "AGENT_RATE_LIMIT_ALERT_TRIAGE_PER_MINUTE",
      Number(process.env.AGENT_RATE_LIMIT_PER_MINUTE ?? 60),
    ),
  } as Record<string, number>,

  // Bound on graceful shutdown (#700): if in-flight requests haven't
  // drained within this window after SIGTERM/SIGINT, the process
  // force-exits rather than hanging a deploy indefinitely.
  shutdownTimeoutMs: positiveInteger("SHUTDOWN_TIMEOUT_MS", 15000),
  agentRequestTimeoutMs: positiveInteger("AGENT_REQUEST_TIMEOUT_MS", 120000),
  upstreamHttpTimeoutMs: positiveInteger("UPSTREAM_HTTP_TIMEOUT_MS", 10000),

  // Explicit express.json() body size cap, shared by every agent route
  // (#704) — see shared/middleware/body-limit.ts for why 1 MiB and why one
  // value for all four agents.
  maxRequestBodyBytes: positiveInteger(
    "MAX_REQUEST_BODY_BYTES",
    DEFAULT_MAX_REQUEST_BODY_BYTES,
  ),
};
