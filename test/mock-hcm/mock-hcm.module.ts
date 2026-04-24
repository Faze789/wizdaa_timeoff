import { Module } from '@nestjs/common';
import { MockHcmService } from './mock-hcm.service';
import { MockHcmController } from './mock-hcm.controller';
import { MockHcmControlController } from './mock-hcm-control.controller';

@Module({
  controllers: [MockHcmController, MockHcmControlController],
  providers: [MockHcmService],
  exports: [MockHcmService],
})
export class MockHcmModule {}
