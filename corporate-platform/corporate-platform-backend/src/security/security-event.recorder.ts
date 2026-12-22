import * as http from 'http';
import * as https from 'https';
import { PrismaService } from '../shared/database/prisma.service';
import {
  EventSeverityMap,
  SecurityEvents,
  SecuritySeverity,
} from './constants/security-events.constants';
import { SecurityEventInput } from './interfaces/security-event.interface';

/**
 * Writes a security audit event and applies the same post-write behavior
 * as SecurityService.logEvent (critical alert webhook + retention
 * enforcement). Extracted so modules that cannot inject SecurityService
 * (e.g. TenantModule, which sits below DatabaseModule in the module
 * graph) can still record bypass usage through the global PrismaService.
 */
export async function recordSecurityEvent(
  prisma: PrismaService,
  input: SecurityEventInput,
): Promise<void> {
  const severity =
    input.severity ||
    EventSeverityMap[input.eventType] ||
    SecuritySeverity.Info;

  const timestamp = input.timestamp || new Date();

  await prisma.auditLog.create({
    data: {
      companyId: input.companyId ?? null,
      userId: input.userId ?? null,
      eventType: input.eventType,
      severity,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
      resource: input.resource ?? null,
      method: input.method ?? null,
      details: input.details ?? undefined,
      oldValue: input.oldValue ?? undefined,
      newValue: input.newValue ?? undefined,
      status: input.status,
      statusCode: input.statusCode ?? null,
      timestamp,
    },
  });

  if (severity === SecuritySeverity.Critical) {
    triggerSecurityAlert(input, severity);
  }

  await enforceSecurityRetention(prisma);
}

function triggerSecurityAlert(
  event: SecurityEventInput,
  severity: string,
): void {
  const webhookUrl = process.env.SECURITY_ALERT_WEBHOOK_URL;
  if (!webhookUrl) {
    return;
  }

  try {
    const url = new URL(webhookUrl);
    const payload = JSON.stringify({
      eventType: event.eventType,
      severity,
      companyId: event.companyId,
      userId: event.userId,
      status: event.status,
      statusCode: event.statusCode,
      timestamp: (event.timestamp || new Date()).toISOString(),
    });

    const isHttps = url.protocol === 'https:';
    const client = isHttps ? https : http;

    const request = client.request(
      {
        method: 'POST',
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res: any) => {
        res.on('data', () => undefined);
      },
    );

    request.on('error', () => undefined);
    request.write(payload);
    request.end();
  } catch {
    return;
  }
}

async function enforceSecurityRetention(prisma: PrismaService): Promise<void> {
  const retentionDays =
    Number(process.env.SECURITY_LOG_RETENTION_DAYS || '90') || 90;
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  await prisma.auditLog.deleteMany({
    where: {
      timestamp: {
        lt: cutoff,
      },
    },
  });
}
