import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  SyncRun,
  Discrepancy,
  Balance,
  Employee,
  Location,
  LeaveType,
  TimeOffRequest,
} from '../common/entities';
import { BalancesModule } from '../balances/balances.module';
import { HcmModule } from '../hcm/hcm.module';
import { SyncService } from './sync.service';
import { SyncController } from './sync.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      SyncRun,
      Discrepancy,
      Balance,
      Employee,
      Location,
      LeaveType,
      TimeOffRequest,
    ]),
    BalancesModule,
    HcmModule,
  ],
  providers: [SyncService],
  controllers: [SyncController],
})
export class SyncModule {}
