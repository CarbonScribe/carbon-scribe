import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/api/authorizedFetch', () => ({
  authorizedFetch: vi.fn(),
}));

import { teamApi } from './teamApi';
import { authorizedFetch } from '@/lib/api/authorizedFetch';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

describe('teamApi (#907)', () => {
  beforeEach(() => {
    vi.mocked(authorizedFetch).mockReset();
  });

  it('routes requests through authorizedFetch instead of raw fetch with a manual token', async () => {
    vi.mocked(authorizedFetch).mockResolvedValue(jsonResponse(200, { id: 'member-1' }));

    const result = await teamApi.getMember('member-1');

    expect(authorizedFetch).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ id: 'member-1' });
  });

  it('throws with the server message when the request fails', async () => {
    vi.mocked(authorizedFetch).mockResolvedValue(jsonResponse(404, { message: 'Member not found' }));

    await expect(teamApi.getMember('missing')).rejects.toThrow('Member not found');
  });
});
