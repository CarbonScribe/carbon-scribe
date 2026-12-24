import { Module } from '@nestjs/common';
import { CartCoreModule } from './cart-core.module';
import { CartController } from './cart.controller';

@Module({
  imports: [CartCoreModule],
  controllers: [CartController],
  exports: [CartCoreModule],
})
export class CartModule {}
