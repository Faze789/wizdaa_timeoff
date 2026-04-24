import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TimeOffRequest, Balance, BalanceAuditLog, Employee, Location, LeaveType } from '../common/entities';
import { BalancesModule } from '../balances/balances.module';
import { HcmModule } from '../hcm/hcm.module';
import { RequestsService } from './requests.service';
import { RequestsController } from './requests.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([TimeOffRequest, Balance, BalanceAuditLog, Employee, Location, LeaveType]),
    BalancesModule,
    HcmModule,
  ],
  providers: [RequestsService],
  controllers: [RequestsController],
})
export class RequestsModule {}
