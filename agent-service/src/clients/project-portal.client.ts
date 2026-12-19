import axios from "axios";
import {
  getRequestContext,
  getRequestId,
} from "../shared/context/request-context.js";
import { z } from "zod";
import { env } from "../config/env.js";
import { signServiceToken } from "../shared/auth/service-token.js";
import type { ErrorCategory } from "../llm/errors.js";
import {
  type ClientCallOptions,
  type CallContext,
  requestWithLogging,
  logSchemaValidationError,
} from "./http-client.helper.js";
import {
  mockConfirmAlertResponse,
  mockMethodologies,
  mockProject,
} from "./project-portal.client.fixtures.js";

// Thin HTTP client for project-portal-backend (Go). Agent tools call
// through here rather than hitting axios directly, so auth/base-URL/retry
// logic lives in one place.
//
// TODO: add the remaining endpoints agent tools need, e.g.:
//   - getMonitoringAlerts(projectId, since)
//   - getSatelliteTimeseries(projectId, metric: "ndvi" | "biomass")
// Outbound requests use a short-lived HS256 service token with issuer
// "agent-service". project-portal-backend must register the matching
// PROJECT_PORTAL_OUTBOUND_JWT_SECRET and enforce it with a service-token
// guard on its internal and protected read routes.
const http = axios.create({
  baseURL: env.projectPortalBaseUrl,
  timeout: env.upstreamHttpTimeoutMs,
});

http.interceptors.request.use((config) => {
  if (env.mockProjectPortal) {
    return config;
  }
  if (!env.projectPortalOutboundJwtSecret) {
    throw new Error(
      "Missing required env var: PROJECT_PORTAL_OUTBOUND_JWT_SECRET",
    );
  }

  const requestId = getRequestId();
  config.signal ??= getRequestContext()?.abortController.signal;
  if (requestId) config.headers["x-request-id"] = requestId;
  config.headers.Authorization = `Bearer ${signServiceToken(
    "agent-service",
    env.projectPortalOutboundJwtSecret,
  )}`;
  return config;
});

const ProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  location: z.string(),
  area: z.number(),
  start_date: z.coerce.date(),
  farmers: z.number().int(),
  carbon_credits: z.number().int(),
  progress: z.number().int(),
  icon: z.string(),
  methodology_token_id: z.number().int(),
  methodology_contract_id: z.string(),
  status: z.string(),
  stellar_wallet_address: z.string().optional(),
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
});

export type Project = z.infer<typeof ProjectSchema>;

export class ProjectNotFoundError extends Error {
  constructor(public readonly projectId: string) {
    super(`Project not found: ${projectId}`);
    this.name = "ProjectNotFoundError";
  }
}

// ---------------------------------------------------------------------------
// getProject
// ---------------------------------------------------------------------------

/**
 * Fetch a project by ID from project-portal-backend.
 *
 * Request: `GET /api/v1/projects/:id`.
 * Response body: the project object returned by the backend.
 *
 * @throws {ProjectNotFoundError} when project-portal returns 404.
 * @throws {z.ZodError} when the response body doesn't match the project shape.
 */
async function getProject(
  projectId: string,
  options: ClientCallOptions = {},
): Promise<Project> {
  if (env.mockProjectPortal) {
    return mockProject;
  }
  const context: CallContext = {
    clientName: "project-portal",
    operation: "getProject",
    method: "GET",
    path: `/api/v1/projects/${encodeURIComponent(projectId)}`,
    requestId: options.requestId,
  };

  let response;
  try {
    response = await requestWithLogging(context, () => http.get(context.path));
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 404) {
      throw new ProjectNotFoundError(projectId);
    }
    throw err;
  }

  const result = ProjectSchema.safeParse(response.data);
  if (!result.success) {
    logSchemaValidationError(
      context,
      response.status,
      response.data,
      result.error,
    );
    throw result.error;
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// getMethodologies
// ---------------------------------------------------------------------------
//
// project-portal-backend's methodology package
// (internal/project/methodology/handler.go) only exposes routes keyed by an
// already-registered on-chain methodology_token_id or an existing project
// id (/methodologies/:tokenId/..., /projects/:id/methodology) — there is no
// route today that returns the static catalog of methodology types (with
// their documentation requirements) a new, unregistered project could be
// matched against. This client targets GET /methodologies as the shape
// that route should take once added, following this backend's existing
// list-response convention (see e.g. internal/notifications/handler.go's
// `gin.H{"notifications": items}`): `{ "methodologies": Methodology[] }`.
// Adding that backend route is tracked separately; this client validates
// against the contract it will need to satisfy.

const MethodologySchema = z.object({
  /** Stable identifier used for matching, e.g. "agroforestry". */
  id: z.string(),
  /** Human-readable name, e.g. "Agroforestry". */
  name: z.string(),
  /** Activity-type strings this methodology matches (case-insensitive). */
  activityTypes: z.array(z.string()),
  /**
   * ISO country codes / names this methodology is registered for. Empty
   * means globally applicable — most methodology types have no
   * jurisdiction restriction today, but the catalog can carry one per
   * entry once a registry actually imposes it.
   */
  countries: z.array(z.string()),
  requiredDocuments: z.array(z.string()),
});

const MethodologiesResponseSchema = z.object({
  methodologies: z.array(MethodologySchema),
});

export type Methodology = z.infer<typeof MethodologySchema>;
export type { ClientCallOptions };

/**
 * Fetch the catalog of eligible methodology types (agroforestry, improved
 * forest management, biochar, mangrove restoration, soil carbon, renewable
 * energy) with their documentation requirements.
 *
 * Request: `GET /methodologies` on project-portal-backend.
 * Response body (on success): `{ methodologies: Methodology[] }` where
 * `Methodology` is `{ id, name, activityTypes, countries, requiredDocuments }`.
 *
 * Retries transient network errors or 5xx responses up to
 * {@link MAX_RETRIES} times with exponential backoff; 4xx responses and
 * schema-validation failures are not retried and reject immediately.
 *
 * Logs a request-start and request-complete/failed line (method, path,
 * duration, attempts, outcome — never the body), a distinct line per
 * retry attempt, and, on a schema-validation failure, the response status
 * plus a truncated shape summary of the unparseable body (#707). Pass
 * `options.requestId` to correlate these log lines with the agent run
 * that triggered the call, when the caller has one available.
 *
 * @throws {z.ZodError} if the response body doesn't match the expected
 * methodology-list shape — this is treated as a hard failure rather than
 * passed through unvalidated.
 */
async function getMethodologies(
  options: ClientCallOptions = {},
): Promise<Methodology[]> {
  if (env.mockProjectPortal) {
    return mockMethodologies;
  }
  const context: CallContext = {
    clientName: "project-portal",
    operation: "getMethodologies",
    method: "GET",
    path: "/methodologies",
    requestId: options.requestId,
  };

  const response = await requestWithLogging(context, () =>
    http.get(context.path),
  );

  const result = MethodologiesResponseSchema.safeParse(response.data);
  if (!result.success) {
    logSchemaValidationError(
      context,
      response.status,
      response.data,
      result.error,
    );
    throw result.error;
  }
  return result.data.methodologies;
}

// ---------------------------------------------------------------------------
// confirmAlert
// ---------------------------------------------------------------------------
//
// The write half of project-portal-backend's notification pipeline
// (internal/notifications): once a reviewer has approved an alert-triage
// `escalate` verdict, the agent service pushes the confirmed alert through
// here so the backend can fan it out over its configured channels/rules.
//
// The package's only existing write route today is user-scoped
// (`POST /api/v1/notifications/send`, whose `SendNotificationRequest` binds a
// required `user_id` and non-empty `channels` — see
// internal/notifications/models.go), so a service-to-service caller that only
// knows which project a monitoring alert belongs to cannot address it. This
// client targets `POST /internal/notifications/confirmed-alerts` as the
// project-scoped, service-to-service shape that route should take once added,
// the same forward-looking contract convention `getMethodologies` uses above.
// The `Notification` model it validates against (`id`, `project_id`,
// `category`, `subject`, `status`, `created_at`) is the one the notifications
// package already returns from `SendNotification`. Adding the backend route
// is tracked separately.

/**
 * A confirmed alert pushed into project-portal's notification pipeline.
 * Mirrors the fields internal/notifications' `Notification` model keys on,
 * with the agent's triage evidence carried in `metadata` so the reviewer's
 * approval stays auditable end to end.
 */
export interface ConfirmAlertPayload {
  /** Routing category the notifications package uses to pick rules/templates. */
  category: string;
  /** Human-readable subject line. */
  subject: string;
  /** Notification body — the triage reasoning the reviewer approved. */
  content: string;
  /** Channels to deliver on; omit to let project-portal apply its defaults. */
  channels?: string[];
  /**
   * Idempotency key for this alert (the agent run's requestId). The write is
   * retried on transient failures, so the backend must de-duplicate on this
   * value to avoid raising the same alert twice.
   */
  idempotencyKey?: string;
  /** Structured triage evidence (verdict, reasoning, citations, run ids). */
  metadata?: Record<string, unknown>;
}

/** The notification project-portal assigns/returns for a confirmed alert. */
const ConfirmAlertResponseSchema = z.object({
  /** Notification id assigned by project-portal. */
  id: z.string(),
  /** Project the notification was filed against. */
  project_id: z.string().optional(),
  category: z.string().optional(),
  subject: z.string().optional(),
  /** Notification lifecycle status, e.g. "PENDING" / "SENT" / "FAILED". */
  status: z.string(),
  created_at: z.coerce.date().optional(),
});

export type ConfirmAlertResponse = z.infer<typeof ConfirmAlertResponseSchema>;

/**
 * Push a human-approved alert-triage escalation into project-portal's
 * notification pipeline.
 *
 * Request: `POST /internal/notifications/confirmed-alerts` on
 * project-portal-backend, body `{ project_id, ...alertPayload }` (the
 * idempotency key is sent as an `Idempotency-Key` header, not in the body).
 * Response body (on success): the created `Notification` — at minimum its
 * assigned `id` and lifecycle `status`.
 *
 * Retries transient network errors or 5xx responses up to
 * {@link MAX_RETRIES} times with exponential backoff; 4xx responses and
 * schema-validation failures are not retried and reject immediately. Because
 * this is a write, callers must supply `alertPayload.idempotencyKey` so a
 * retried request cannot raise a duplicate notification.
 *
 * Logs a request-start and request-complete/failed line (method, path,
 * duration, attempts, outcome — never the body), a distinct line per
 * retry attempt, and, on a schema-validation failure, the response status
 * plus a truncated shape summary of the unparseable body (#707). Pass
 * `options.requestId` to correlate these log lines with the agent run
 * that triggered the call, when the caller has one available; falls back to
 * `alertPayload.idempotencyKey` if `options.requestId` is omitted.
 *
 * @throws {z.ZodError} if the response body doesn't match the expected
 * notification shape — treated as a hard failure rather than passed through
 * unvalidated.
 */
async function confirmAlert(
  projectId: string,
  alertPayload: ConfirmAlertPayload,
  options: ClientCallOptions = {},
): Promise<ConfirmAlertResponse> {
  if (env.mockProjectPortal) {
    return {
      ...mockConfirmAlertResponse,
      project_id: projectId,
      category: alertPayload.category ?? mockConfirmAlertResponse.category,
      subject: alertPayload.subject ?? mockConfirmAlertResponse.subject,
    };
  }
  const { idempotencyKey, ...body } = alertPayload;
  const context: CallContext = {
    clientName: "project-portal",
    operation: "confirmAlert",
    method: "POST",
    path: "/internal/notifications/confirmed-alerts",
    requestId: options.requestId ?? idempotencyKey,
  };

  const response = await requestWithLogging(context, () =>
    http.post(
      context.path,
      { project_id: projectId, ...body },
      idempotencyKey
        ? { headers: { "Idempotency-Key": idempotencyKey } }
        : undefined,
    ),
  );

  const result = ConfirmAlertResponseSchema.safeParse(response.data);
  if (!result.success) {
    logSchemaValidationError(
      context,
      response.status,
      response.data,
      result.error,
    );
    throw result.error;
  }
  return result.data;
}

/**
 * Classify a failure from {@link confirmAlert} so callers can surface *why* a
 * downstream notification push failed, separately from any failure earlier in
 * the agent run. Mirrors `shared/llm/errors.ts`' classification for the
 * Anthropic client: a 4xx is a permanent rejection, no-response/5xx is a
 * transient one, and an unusable 2xx body (a `z.ZodError`) is a contract
 * failure that retrying will not fix.
 */
export function classifyConfirmAlertError(err: unknown): {
  category: ErrorCategory;
  retryable: boolean;
} {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    if (typeof status === "number") {
      return status >= 500
        ? { category: "connection_error", retryable: true }
        : { category: "invalid_request", retryable: false };
    }
    return { category: "connection_error", retryable: true };
  }
  return { category: "unknown", retryable: false };
}

export const projectPortalClient = {
  http,
  getProject,
  getMethodologies,
  confirmAlert,
};
