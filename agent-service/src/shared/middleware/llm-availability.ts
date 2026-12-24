import type { NextFunction, Request, Response } from "express";
import { anthropicCircuitBreaker } from "../../llm/circuit-breaker.js";

/**
 * Rejects an agent run before any work starts while the Anthropic circuit
 * breaker is open (#934). The LlmUnavailableError goes to the error
 * handler, which answers 503 with Retry-After.
 */
export function requireLlmAvailable(
  _req: Request,
  _res: Response,
  next: NextFunction,
): void {
  try {
    anthropicCircuitBreaker.assertAvailable();
    next();
  } catch (err) {
    next(err);
  }
}
