import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/api/authorizedFetch', () => ({
  authorizedFetch: vi.fn(),
}));

vi.mock('@/lib/api/auth-http', () => ({
  authApiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), patch: vi.fn() },
}));

import { exportAuditEvents } from './audit.api';
import { authorizedFetch } from '@/lib/api/authorizedFetch';

describe('exportAuditEvents (#907)', () => {
  beforeEach(() => {
    vi.mocked(authorizedFetch).mockReset();
  });

  it('downloads the export through authorizedFetch, not a raw fetch with a manual token', async () => {
    vi.mocked(authorizedFetch).mockResolvedValue(new Response('id,action\n1,login', { status: 200 }));

    const result = await exportAuditEvents({ format: 'csv' });

    expect(authorizedFetch).toHaveBeenCalledTimes(1);
    const [calledUrl] = vi.mocked(authorizedFetch).mock.calls[0];
    expect(String(calledUrl)).toContain('/export');
    expect(typeof result.text).toBe('function');
    expect(await result.text()).toBe('id,action\n1,login');
  });

  it('throws when the export request fails', async () => {
    vi.mocked(authorizedFetch).mockResolvedValue(new Response(null, { status: 500 }));

    await expect(exportAuditEvents()).rejects.toThrow('Failed to export audit events');
  });
});
