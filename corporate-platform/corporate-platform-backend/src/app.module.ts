import * as dotenv from 'dotenv';

dotenv.config();

import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { RetirementModule } from './retirement/retirement.module';
import { ComplianceModule } from './compliance/compliance.module';
import { MarketplaceModule } from './marketplace/marketplace.module';
import { StellarModule } from './stellar/stellar.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { CacheModule } from './cache/cache.module';
import { AuthModule } from './auth/auth.module';
import { AuctionModule } from './auction/auction.module';
import { ConfigModule } from './config/config.module';
import { LoggerModule } from './logger/logger.module';
import { RequestLoggerMiddleware } from './logger/middleware/request-logger.middleware';
import { SecurityModule } from './security/security.module';
import { EventBusModule } from './event-bus/event-bus.module';
import { ApiKeyModule } from './api-key/api-key.module';
import { PortfolioModule } from './portfolio/portfolio.module';
import { IpfsModule } from './ipfs/ipfs.module';
import { RbacModule } from './rbac/rbac.module';
import { CreditModule } from './credit/credit.module';
import { FrameworkRegistryModule } from './framework-registry/framework-registry.module';
import { CsrdModule } from './csrd/csrd.module';
import { DatabaseModule } from './shared/database/database.module';
import { ScheduleModule } from '@nestjs/schedule';
import { TenantModule } from './multi-tenant/tenant.module';
import { TenantMiddleware } from './multi-tenant/middleware/tenant.middleware';
import { OrderModule } from './order/order.module';
import { TeamManagementModule } from './team-management/team-management.module';
import { OwnershipHistoryModule } from './audit/ownership-history/ownership-history.module';
import { CorsiaModule } from './corsia/corsia.module';
import { AuditTrailModule } from './audit-trail/audit-trail.module';
import { GhgProtocolModule } from './ghg-protocol/ghg-protocol.module';
import { TeamCollaborationModule } from './team-collaboration/team-collaboration.module';
import { CbamModule } from './cbam/cbam.module';
import { SbtiModule } from './sbti/sbti.module';
import { HealthModule } from './health/health.module';
import { DevBootstrapModule } from './dev/dev-bootstrap.module';
import { RateLimitModule } from './rate-limit/rate-limit.module';
import { IdempotencyModule } from './shared/idempotency/idempotency.module';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { HttpExceptionFilter } from './shared/filters/http-exception.filter';
import { ExceptionMappingInterceptor } from './shared/interceptors/exception-mapping.interceptor';
import { RequestTimeoutInterceptor } from './shared/interceptors/request-timeout.interceptor';

const devBootstrapModules =
  process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test'
    ? [DevBootstrapModule]
    : [];

@Module({
  imports: [
    ConfigModule,
    LoggerModule,
    DatabaseModule,
    SecurityModule,
    RbacModule,
    ScheduleModule.forRoot(),
    RetirementModule,
    ComplianceModule,
    MarketplaceModule,
    StellarModule,
    WebhooksModule,
    AnalyticsModule,
    CacheModule,
    AuthModule,
    AuctionModule,
    EventBusModule,
    ApiKeyModule,
    PortfolioModule,
    IpfsModule,
    CreditModule,
    FrameworkRegistryModule,
    TenantModule,
    CsrdModule,
    OrderModule,
    TeamManagementModule,
    OwnershipHistoryModule,
    CorsiaModule,
    AuditTrailModule,
    GhgProtocolModule,
    TeamCollaborationModule,
    CbamModule,
    SbtiModule,
    HealthModule,
    RateLimitModule,
    IdempotencyModule,
    ...devBootstrapModules,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // Global exception filter registration
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
    // Global interceptor registration
    {
      provide: APP_INTERCEPTOR,
      useClass: ExceptionMappingInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: RequestTimeoutInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestLoggerMiddleware, TenantMiddleware).forRoutes('*');
  }
}
