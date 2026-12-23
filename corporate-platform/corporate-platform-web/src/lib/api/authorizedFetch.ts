/**
 * authorizedFetch (#907)
 *
 * Drop-in replacement for `fetch` for service modules that need a raw
 * Response (blob/stream downloads, multipart uploads) and so can't go
 * through the JSON-parsing `apiRequest`/`authApiClient` layer. Attaches the
 * bearer token, refreshes once on a 401 (single-flight across concurrent
 * callers sharing the same in-flight refresh promise), retries the original
 * request once with the new token, and logs the user out consistently if
 * the refresh itself fails.
 */

import {
  getAccessToken,
  getRefreshToken,
  storeTokens,
  clearAuthData,
  isTokenExpired,
} from '@/lib/auth/token-storage';
import { refreshApi } from './auth.api';
import { createAuthChannel, broadcastAuthEvent } from '@/lib/auth/cross-tab-auth';
import { getLoginRedirectUrl } from '@/lib/auth/redirect';
import { clearAllUnsavedChanges } from '@/lib/forms/unsavedChangesRegistry';

let refreshPromise: Promise<string> | null = null;

function refreshAccessToken(): Promise<string> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      const refreshToken = getRefreshToken();
      if (!refreshToken) {
        throw new Error('No refresh token available');
      }

      const response = await refreshApi(refreshToken);
      if (!response.accessToken || !response.refreshToken) {
        throw new Error('Refresh response is missing tokens');
      }

      storeTokens(response.accessToken, response.refreshToken, 900);
      return response.accessToken;
    })().finally(() => {
      refreshPromise = null;
    });
  }

  return refreshPromise;
}

function forceLogout(): void {
  clearAuthData();
  clearAllUnsavedChanges();

  if (typeof window === 'undefined') return;

  const channel = createAuthChannel();
  broadcastAuthEvent(channel, 'logout');
  channel?.close();

  window.location.href = getLoginRedirectUrl(window.location.pathname);
}

function withAuthHeader(init: RequestInit, token: string | null): RequestInit {
  if (!token) return init;
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return { ...init, headers };
}

export async function authorizedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  let token = getAccessToken();

  if (token && getRefreshToken() && isTokenExpired(60)) {
    try {
      token = await refreshAccessToken();
    } catch (error) {
      forceLogout();
      throw error;
    }
  }

  const response = await fetch(input, withAuthHeader(init, token));
  if (response.status !== 401) {
    return response;
  }

  try {
    const newToken = await refreshAccessToken();
    return await fetch(input, withAuthHeader(init, newToken));
  } catch (error) {
    forceLogout();
    throw error;
  }
}
