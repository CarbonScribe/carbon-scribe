import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/auth/token-storage', () => ({
  getAccessToken: vi.fn(),
  getRefreshToken: vi.fn(),
  storeTokens: vi.fn(),
  clearAuthData: vi.fn(),
  isTokenExpired: vi.fn(),
}));

vi.mock('./auth.api', () => ({
  refreshApi: vi.fn(),
}));

vi.mock('@/lib/auth/cross-tab-auth', () => ({
  createAuthChannel: vi.fn(() => null),
  broadcastAuthEvent: vi.fn(),
}));

vi.mock('@/lib/auth/redirect', () => ({
  getLoginRedirectUrl: vi.fn(() => '/login'),
}));

vi.mock('@/lib/forms/unsavedChangesRegistry', () => ({
  clearAllUnsavedChanges: vi.fn(),
}));

import { authorizedFetch } from './authorizedFetch';
import { getAccessToken, getRefreshToken, isTokenExpired, clearAuthData } from '@/lib/auth/token-storage';
import { refreshApi } from './auth.api';

function jsonResponse(status: number, body: unknown = {}) {
  return new Response(JSON.stringify(body), { status });
}

describe('authorizedFetch (#907)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(getAccessToken).mockReturnValue('access-token-1');
    vi.mocked(getRefreshToken).mockReturnValue('refresh-token-1');
    vi.mocked(isTokenExpired).mockReturnValue(false);
    vi.stubGlobal('fetch', vi.fn());
  });

  it('attaches the bearer token to the request', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(200));

    await authorizedFetch('/api/widgets');

    const [, init] = vi.mocked(fetch).mock.calls[0];
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access-token-1');
  });

  it('on 401, refreshes once and retries the original request, which then succeeds', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(401))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    vi.mocked(refreshApi).mockResolvedValue({ accessToken: 'access-token-2', refreshToken: 'refresh-token-2' } as any);

    const response = await authorizedFetch('/api/widgets');

    expect(response.status).toBe(200);
    expect(refreshApi).toHaveBeenCalledTimes(1);
    const [, retryInit] = vi.mocked(fetch).mock.calls[1];
    expect(new Headers(retryInit?.headers).get('Authorization')).toBe('Bearer access-token-2');
  });

  it('logs out consistently when the refresh itself fails', async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(401));
    vi.mocked(refreshApi).mockRejectedValue(new Error('refresh token expired'));

    await expect(authorizedFetch('/api/widgets')).rejects.toThrow('refresh token expired');
    expect(clearAuthData).toHaveBeenCalled();
  });

  it('triggers exactly one refresh when two requests hit 401 concurrently', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(401))
      .mockResolvedValueOnce(jsonResponse(401))
      .mockResolvedValueOnce(jsonResponse(200))
      .mockResolvedValueOnce(jsonResponse(200));
    let resolveRefresh: (value: any) => void;
    vi.mocked(refreshApi).mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }) as any,
    );

    const first = authorizedFetch('/api/widgets');
    const second = authorizedFetch('/api/gadgets');

    // Let both requests reach their 401 and start racing for a refresh.
    await Promise.resolve();
    await Promise.resolve();
    resolveRefresh!({ accessToken: 'access-token-2', refreshToken: 'refresh-token-2' });

    const [a, b] = await Promise.all([first, second]);

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(refreshApi).toHaveBeenCalledTimes(1);
  });

  it('proactively refreshes an expired token before the request goes out', async () => {
    vi.mocked(isTokenExpired).mockReturnValue(true);
    vi.mocked(refreshApi).mockResolvedValue({ accessToken: 'access-token-2', refreshToken: 'refresh-token-2' } as any);
    vi.mocked(fetch).mockResolvedValue(jsonResponse(200));

    await authorizedFetch('/api/widgets');

    expect(refreshApi).toHaveBeenCalledTimes(1);
    const [, init] = vi.mocked(fetch).mock.calls[0];
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer access-token-2');
  });
});
