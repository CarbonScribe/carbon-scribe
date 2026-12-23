import { Module } from '@nestjs/common';
import { DevBootstrapSeedService } from './dev-bootstrap-seed.service';

@Module({
  providers: [DevBootstrapSeedService],
})
export class DevBootstrapModule {}
