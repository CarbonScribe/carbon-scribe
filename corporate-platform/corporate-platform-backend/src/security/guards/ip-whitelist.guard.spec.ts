import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Request } from 'express';
import { IpWhitelistGuard } from './ip-whitelist.guard';
import { SecurityService } from '../security.service';
import { SecurityEvents } from '../constants/security-events.constants';

const OVERRIDE_TOKEN = 'o'.repeat(40);
const NEXT_OVERRIDE_TOKEN = 'n'.repeat(40);

describe('IpWhitelistGuard', () => {
  let guard: IpWhitelistGuard;
  let securityService: {
    isIpAllowed: jest.Mock;
    logEvent: jest.Mock;
  };

  function buildContext(request: Partial<Request>): ExecutionContext {
    return {
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    } as unknown as ExecutionContext;
  }

  function buildRequest(overrides: Partial<Request> = {}): Request {
    return {
      method: 'GET',
      originalUrl: '/api/v1/portfolio',
      url: '/api/v1/portfolio',
      ip: '203.0.113.10',
      headers: {},
      ...overrides,
    } as Request;
  }

  beforeEach(() => {
    securityService = {
      isIpAllowed: jest.fn().mockResolvedValue(true),
      logEvent: jest.fn().mockResolvedValue(undefined),
    };
    guard = new IpWhitelistGuard(
      securityService as unknown as SecurityService,
    );
    delete process.env.ADMIN_SECURITY_OVERRIDE_TOKEN;
  });

  afterEach(() => {
    delete process.env.ADMIN_SECURITY_OVERRIDE_TOKEN;
  });

  it('allows the request and audits the bypass when a valid override token is presented', async () => {
    process.env.ADMIN_SECURITY_OVERRIDE_TOKEN = OVERRIDE_TOKEN;
    const request = buildRequest({
      headers: { 'x-admin-override': OVERRIDE_TOKEN },
      user: { sub: 'user-1', companyId: 'company-1' } as any,
    });

    const result = await guard.canActivate(buildContext(request));

    expect(result).toBe(true);
    expect(securityService.isIpAllowed).not.toHaveBeenCalled();
    expect(securityService.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: SecurityEvents.IpAdminOverrideUsed,
        companyId: 'company-1',
        userId: 'user-1',
        ipAddress: '203.0.113.10',
        resource: '/api/v1/portfolio',
        method: 'GET',
        details: expect.objectContaining({
          tokenId: 'admin-security-override#0',
        }),
      }),
    );
  });

  it('rejects a wrong override token and falls through to the IP allowlist', async () => {
    process.env.ADMIN_SECURITY_OVERRIDE_TOKEN = OVERRIDE_TOKEN;
    securityService.isIpAllowed.mockResolvedValue(false);
    const request = buildRequest({
      headers: { 'x-admin-override': 'definitely-wrong' },
    });

    await expect(guard.canActivate(buildContext(request))).rejects.toThrow(
      ForbiddenException,
    );
    expect(securityService.isIpAllowed).toHaveBeenCalledWith(
      null,
      '203.0.113.10',
    );
    expect(securityService.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: SecurityEvents.IpBlocked }),
    );
  });

  it('accepts any token in a comma-separated rotation list', async () => {
    process.env.ADMIN_SECURITY_OVERRIDE_TOKEN = `${OVERRIDE_TOKEN},${NEXT_OVERRIDE_TOKEN}`;
    const request = buildRequest({
      headers: { 'x-admin-override': NEXT_OVERRIDE_TOKEN },
    });

    const result = await guard.canActivate(buildContext(request));

    expect(result).toBe(true);
    expect(securityService.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({
          tokenId: 'admin-security-override#1',
        }),
      }),
    );
  });

  it('uses request.ip (trust-proxy resolved) and ignores a spoofed x-forwarded-for header', async () => {
    const request = buildRequest({
      ip: '198.51.100.7',
      headers: { 'x-forwarded-for': '1.2.3.4' },
    });

    await guard.canActivate(buildContext(request));

    expect(securityService.isIpAllowed).toHaveBeenCalledWith(
      null,
      '198.51.100.7',
    );
  });

  it('does not bypass when no override token is configured', async () => {
    const request = buildRequest({
      headers: { 'x-admin-override': OVERRIDE_TOKEN },
    });

    const result = await guard.canActivate(buildContext(request));

    expect(result).toBe(true);
    expect(securityService.isIpAllowed).toHaveBeenCalled();
    expect(securityService.logEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: SecurityEvents.IpAdminOverrideUsed,
      }),
    );
  });
});
