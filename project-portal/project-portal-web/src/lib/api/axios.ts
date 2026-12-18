import { validateApiBaseUrl } from "@/lib/config/apiUrl";
import { showErrorToast } from "@/lib/utils/toast";
import axios, { AxiosError, AxiosRequestConfig } from "axios";
import {
  backoffDelay,
  isRetryableError,
  isRetryableMethod,
  sleep,
  type RetryOptions,
} from "./retry";

declare module "axios" {
  export interface AxiosRequestConfig {
    /** Per-request retry overrides (#717). */
    retry?: RetryOptions | false;
    /** Internal attempt counter. */
    __retryAttempt?: number;
    /**
     * Skip the generic error toast below for this request (#799) — for a
     * caller that shows its own, more specific toast for the same error and
     * would otherwise end up double-toasting.
     */
    suppressErrorToast?: boolean;
  }
}


// The HTTPS requirement only applies when NEXT_PUBLIC_API_BASE_URL is
// actually configured — an unset var falls back to the localhost dev
// default, which a CI "does it build" job also sees, so that default must
// not be held to the production HTTPS rule (#900).
const configuredApiBaseUrl = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
const RAW_API_BASE_URL = validateApiBaseUrl(
  configuredApiBaseUrl || "http://localhost:8080",
  {
    label: "NEXT_PUBLIC_API_BASE_URL",
    ...(configuredApiBaseUrl ? {} : { isProduction: false }),
  },
);

export const API_BASE_URL = RAW_API_BASE_URL.endsWith("/api/v1")
  ? RAW_API_BASE_URL
  : `${RAW_API_BASE_URL}/api/v1`;

export const api = axios.create({
  baseURL: API_BASE_URL,
  headers: { "Content-Type": "application/json" },
  timeout: 10_000,
});

// Dynamically import the Zustand store to avoid circular imports
let getUserId: (() => string | null) | null = null;
export function setUserIdGetter(fn: () => string | null) {
  getUserId = fn;
}

// Attach X-User-ID header for endpoints that require user identity context.
api.interceptors.request.use((config) => {
  const requiresUserHeader =
    config.url &&
    (config.url.includes('/financing/') || config.url.includes('/compliance/'));

  if (getUserId && requiresUserHeader) {
    const userId = getUserId();
    if (userId) {
      if (typeof window !== 'undefined') {
        console.debug('[DEBUG] X-User-ID header value:', userId);
        try {
          localStorage.setItem('last-x-user-id', userId);
        } catch {}
      }
      config.headers = config.headers || {};
      config.headers['X-User-ID'] = userId;
    } else {
      if (typeof window !== 'undefined') {
        console.warn('[DEBUG] No userId found for X-User-ID header');
        try {
          localStorage.setItem('last-x-user-id', '');
        } catch {}
      }
    }
  }
  return config;
});

// Token setter (store calls this)
export function setAuthToken(token: string | null) {
  if (token) api.defaults.headers.common.Authorization = `Bearer ${token}`;
  else delete api.defaults.headers.common.Authorization;
}

// 401 handler (store can inject behavior)
let onUnauthorized: (() => void) | null = null;
export function setOnUnauthorized(handler: (() => void) | null) {
  onUnauthorized = handler;
}

// --- Token refresh queue ---
let isRefreshing = false;
let lastRefreshAttempt = 0;
const REFRESH_COOLDOWN_MS = 5_000;
const MAX_RETRY_ATTEMPTS = 3;

interface RefreshQueueItem {
  resolve: (token: string) => void;
  reject: (error: Error) => void;
}

let refreshSubscribers: RefreshQueueItem[] = [];

function onRefreshed(token: string | null) {
  if (token) {
    refreshSubscribers.forEach(({ resolve }) => resolve(token));
  } else {
    const error = new Error('Token refresh failed');
    refreshSubscribers.forEach(({ reject }) => reject(error));
  }
  refreshSubscribers = [];
}

function addRefreshSubscriber(): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    refreshSubscribers.push({ resolve, reject });
  });
}

function logRefreshAttempt(event: string, url: string, error?: unknown) {
  const timestamp = new Date().toISOString();
  const message = error instanceof Error ? error.message : '';
  console.debug(`[Axios] [${timestamp}] Refresh event: ${event}`, {
    url,
    error: message,
    isRefreshing,
    queueLength: refreshSubscribers.length,
  });
}

// Track shown errors to prevent duplicate toasts
const shownErrors = new Set<string>();
const ERROR_COOLDOWN = 5000; // 5 seconds

api.interceptors.response.use(
  (res) => res,
  async (err: AxiosError) => {
    const status = err.response?.status;
    const originalRequest = err.config as any;
    const requestUrl = String(originalRequest?.url || '');
    const isAuthEndpoint =
      requestUrl.includes('/auth/login') ||
      requestUrl.includes('/auth/logout') ||
      requestUrl.includes('/auth/refresh');

    if (status === 401 && originalRequest && !isAuthEndpoint) {
      const retryCount = originalRequest._retryCount || 0;

      if (retryCount >= MAX_RETRY_ATTEMPTS) {
        console.error(`[Axios] Max retries (${MAX_RETRY_ATTEMPTS}) exceeded for ${requestUrl}`);
        logRefreshAttempt('max_retries_exceeded', requestUrl);
        onUnauthorized?.();
        return Promise.reject(err);
      }

      originalRequest._retryCount = retryCount + 1;

      if (isRefreshing) {
        console.debug('[Axios] Refresh in progress, queuing request:', requestUrl);
        try {
          const newToken = await addRefreshSubscriber();
          originalRequest.headers.Authorization = `Bearer ${newToken}`;
          return api(originalRequest);
        } catch {
          return Promise.reject(err);
        }
      }

      const now = Date.now();
      if (now - lastRefreshAttempt < REFRESH_COOLDOWN_MS) {
        console.warn('[Axios] Refresh on cooldown, rejecting request:', requestUrl);
        logRefreshAttempt('cooldown', requestUrl);
        return Promise.reject(err);
      }

      isRefreshing = true;
      lastRefreshAttempt = now;

      logRefreshAttempt('started', requestUrl);

      try {
        const { useStore } = await import("@/lib/store/store");
        const state = useStore.getState();
        await state.refreshSession();

        const newToken = state.token;
        if (!newToken) {
          throw new Error('No token returned after refresh');
        }

        logRefreshAttempt('success', requestUrl);
        console.debug('[Axios] Token refresh successful, retrying queued requests');
        setAuthToken(newToken);
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        onRefreshed(newToken);
        isRefreshing = false;

        return api(originalRequest);
      } catch (refreshError) {
        logRefreshAttempt('failed', requestUrl, refreshError);
        console.error('[Axios] Token refresh failed:', refreshError instanceof Error ? refreshError.message : refreshError);
        isRefreshing = false;
        onRefreshed(null);
        showErrorToast("Session expired", {
          description: "Please sign in again to continue.",
        });
        onUnauthorized?.();
        return Promise.reject(err);
      }
    }

    // Prevent duplicate error toasts within cooldown period (for non-401 errors)
    const isTimeout = err.code === 'ECONNABORTED' || err.message?.toLowerCase().includes('timeout');
    const errorMessage = isTimeout
      ? "Request timed out"
      : ((err.response?.data as any)?.message || err.message);
    const errorDescription = isTimeout
      ? "The server took too long to respond. Please check your connection and try again."
      : getErrorDescription(status);
    const retryable = isTimeout ? true : isRetryableStatus(status);

    const errorKey = `${status}-${errorMessage}`;
    const shouldShowToast = !shownErrors.has(errorKey);

    if (shouldShowToast && status !== 401 && !originalRequest?.suppressErrorToast) {
      shownErrors.add(errorKey);
      setTimeout(() => shownErrors.delete(errorKey), ERROR_COOLDOWN);

      if (status !== 403 && status !== 404) {
        showErrorToast(errorMessage, {
          description: errorDescription,
          retryable,
        });
      }
    }

    return Promise.reject(err);
  },
);

/**
 * Get user-friendly error description based on status code
 */
function getErrorDescription(status?: number): string | undefined {
  switch (status) {
    case 400:
      return "Please check your input and try again.";
    case 401:
      return "Your session has expired. Please sign in again.";
    case 403:
      return "You don't have permission to perform this action.";
    case 404:
      return "The requested resource was not found.";
    case 409:
      return "This conflicts with existing data. Please refresh and try again.";
    case 429:
      return "Too many requests. Please wait a moment and try again.";
    case 500:
      return "A server error occurred. Please try again in a moment.";
    case 502:
      return "The server is temporarily unavailable. Please try again later.";
    case 503:
      return "Service is temporarily unavailable. Please try again later.";
    case 504:
      return "The request timed out. Please try again.";
    default:
      if (status && status >= 500) {
        return "A server error occurred. Please try again.";
      }
      return undefined;
  }
}

/**
 * Check if the error is retryable based on status code
 */
function isRetryableStatus(status?: number): boolean {
  return status ? [408, 429, 500, 502, 503, 504].includes(status) : true;
}


// --- Transient network / 5xx retries with exponential backoff (#717) ---
api.interceptors.response.use(
  (res) => res,
  async (err: AxiosError) => {
    const config = err.config as AxiosRequestConfig | undefined;
    if (!config || config.retry === false) {
      return Promise.reject(err);
    }

    const retryOpts = config.retry === undefined ? {} : config.retry;
    if (!isRetryableMethod(config.method, retryOpts)) {
      return Promise.reject(err);
    }
    if (!isRetryableError(err)) {
      return Promise.reject(err);
    }

    const maxAttempts = retryOpts.retries ?? 3;
    const attempt = config.__retryAttempt ?? 0;
    if (attempt >= maxAttempts - 1) {
      return Promise.reject(err);
    }

    config.__retryAttempt = attempt + 1;
    const delay = backoffDelay(
      attempt,
      retryOpts.baseDelayMs,
      retryOpts.maxDelayMs,
    );
    await sleep(delay);
    return api.request(config);
  },
);
