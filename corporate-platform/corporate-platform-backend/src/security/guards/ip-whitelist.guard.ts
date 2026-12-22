import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Request } from 'express';
import { SecurityService } from '../security.service';
import { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { SecurityEvents } from '../constants/security-events.constants';
import {
  firstHeaderValue,
  matchBypassTokenIndex,
  parseBypassTokenList,
} from '../utils/secure-token.util';

@Injectable()
export class IpWhitelistGuard implements CanActivate {
  constructor(private readonly securityService: SecurityService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();

    const user = request.user as JwtPayload | undefined;
    const companyId = user?.companyId ?? null;
    // request.ip is resolved by Express through the configured `trust
    // proxy` setting — never read x-forwarded-for directly, since clients
    // can spoof it (#918).
    const clientIp = request.ip ?? '';

    const overrideTokens = parseBypassTokenList(
      process.env.ADMIN_SECURITY_OVERRIDE_TOKEN,
    );
    const providedToken = firstHeaderValue(
      request.headers['x-admin-override'],
    );
    const tokenIndex = matchBypassTokenIndex(providedToken, overrideTokens);

    if (tokenIndex >= 0) {
      await this.securityService.logEvent({
        eventType: SecurityEvents.IpAdminOverrideUsed,
        companyId: companyId ?? undefined,
        userId: user?.sub,
        ipAddress: clientIp,
        userAgent: request.headers['user-agent'] as string,
        resource: request.originalUrl || request.url,
        method: request.method,
        details: {
          tokenId: `admin-security-override#${tokenIndex}`,
          tokenIndex,
        },
        status: 'success',
      });
      return true;
    }

    const allowed = await this.securityService.isIpAllowed(companyId, clientIp);

    if (!allowed) {
      await this.securityService.logEvent({
        eventType: SecurityEvents.IpBlocked,
        companyId: companyId ?? undefined,
        userId: user?.sub,
        ipAddress: clientIp,
        userAgent: request.headers['user-agent'] as string,
        resource: request.originalUrl || request.url,
        method: request.method,
        status: 'blocked',
        statusCode: 403,
      });
      throw new ForbiddenException('IP not allowed');
    }

    return true;
  }
}
