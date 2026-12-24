import type { Server } from "http";
import { newAgentServiceDb } from "../src/test-utils/pg-mem.js";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { setAnthropicClient } from "../src/llm/client.js";
import { migrateAuditLogSchema } from "../src/shared/audit/audit-log.migrate.js";
import type { Queryable } from "../src/shared/audit/audit-log.service.js";
import { setPool } from "../src/shared/audit/db.js";
import { createMockAnthropicClient } from "./fixtures.js";

export interface LoadTestServerOptions {
  port?: number;
  latencyMs?: number;
  jwtSecret?: string;
}

export interface LoadTestServerInstance {
  server: Server;
  port: number;
  baseUrl: string;
  pool: Queryable;
  close: () => Promise<void>;
}

export const DEFAULT_LOADTEST_JWT_SECRET = "loadtest-shared-secret-key-123456789";

export async function startLoadTestServer(
  options: LoadTestServerOptions = {},
): Promise<LoadTestServerInstance> {
  const latencyMs = options.latencyMs ?? 0;
  const jwtSecret = options.jwtSecret ?? DEFAULT_LOADTEST_JWT_SECRET;

  // Set up in-memory Postgres database
  const db = newAgentServiceDb();
  const { Pool } = db.adapters.createPg();
  const pool = new Pool() as unknown as Queryable;
  await migrateAuditLogSchema(pool);
  setPool(pool);

  // Set up mock Anthropic client with configurable simulated latency
  const mockAnthropic = createMockAnthropicClient({ latencyMs });
  setAnthropicClient(mockAnthropic);

  const previousServiceTokenSecrets = { ...env.serviceTokenSecrets };
  env.serviceTokenSecrets["corporate-platform"] = jwtSecret;
  env.serviceTokenSecrets["project-portal"] = jwtSecret;

  // The agent-facing rate limiter (#831) is sized for real production
  // traffic (60/min by default), not a concurrent throughput benchmark —
  // raise it here so a load test measures server capacity instead of
  // immediately tripping the limiter under concurrency.
  env.agentRateLimitPerMinute = Number.MAX_SAFE_INTEGER;
  env.agentRateLimits = {
    discovery: Number.MAX_SAFE_INTEGER,
    "pdd-draft": Number.MAX_SAFE_INTEGER,
    "compliance-report": Number.MAX_SAFE_INTEGER,
    "alert-triage": Number.MAX_SAFE_INTEGER,
  };

  const app = createApp();

  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(options.port ?? 0, () => {
      resolve(s);
    });
  });

  const address = server.address();
  const actualPort =
    address && typeof address === "object" ? address.port : (options.port ?? 4500);
  const baseUrl = `http://localhost:${actualPort}`;

  return {
    server,
    port: actualPort,
    baseUrl,
    pool,
    close: async () => {
      try {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => {
            if (err) reject(err);
            else resolve();
          });
        });
      } finally {
        Object.assign(env.serviceTokenSecrets, previousServiceTokenSecrets);
      }
    },
  };
}
