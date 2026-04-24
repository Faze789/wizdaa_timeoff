import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  Employee,
  Location,
  LeaveType,
  Balance,
  TimeOffRequest,
  BalanceAuditLog,
  SyncRun,
  Discrepancy,
} from '../common/entities';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: process.env.DB_PATH || ':memory:',
      entities: [
        Employee,
        Location,
        LeaveType,
        Balance,
        TimeOffRequest,
        BalanceAuditLog,
        SyncRun,
        Discrepancy,
      ],
      synchronize: true,
    }),
  ],
  exports: [TypeOrmModule],
})
export class DatabaseModule {}
