import { Module } from '@nestjs/common';
import { CartService } from './cart.service';
import { CartCrudService } from './services/cart-crud.service';
import { OrderService } from './services/order.service';
import { CheckoutService } from './services/checkout.service';
import { PaymentService } from './services/payment.service';
import { ReservationService } from './services/reservation.service';
import { AuditService } from './services/audit.service';
import { RetirementModule } from '../retirement/retirement.module';
import { CreditModule } from '../credit/credit.module';
import { EventBusModule } from '../event-bus/event-bus.module';
import { IdempotencyModule } from '../shared/idempotency/idempotency.module';

/** Cart, checkout and payment services without the HTTP routes. */
@Module({
  imports: [RetirementModule, CreditModule, EventBusModule, IdempotencyModule],
  providers: [
    CartService,
    CartCrudService,
    OrderService,
    CheckoutService,
    PaymentService,
    ReservationService,
    AuditService,
  ],
  exports: [CartService],
})
export class CartCoreModule {}
