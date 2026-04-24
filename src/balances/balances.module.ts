import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  Balance,
  Employee,
  Location,
  LeaveType,
  BalanceAuditLog,
} from '../common/entities';
import { HcmModule } from '../hcm/hcm.module';
import { BalancesService } from './balances.service';
import { BalancesController } from './balances.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Balance,
      Employee,
      Location,
      LeaveType,
      BalanceAuditLog,
    ]),
    HcmModule,
  ],
  providers: [BalancesService],
  controllers: [BalancesController],
  exports: [BalancesService],
})
export class BalancesModule {}
