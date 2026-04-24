import { Module } from '@nestjs/common';
import { HcmClientService } from './hcm-client.service';

@Module({
  providers: [
    {
      provide: 'HCM_BASE_URL',
      useFactory: () => process.env.HCM_BASE_URL || 'http://localhost:3001',
    },
    HcmClientService,
  ],
  exports: [HcmClientService, 'HCM_BASE_URL'],
})
export class HcmModule {}
