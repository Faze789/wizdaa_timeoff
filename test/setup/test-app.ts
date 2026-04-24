import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import request from 'supertest';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { MockHcmModule } from '../mock-hcm/mock-hcm.module';
import { MockHcmService } from '../mock-hcm/mock-hcm.service';

import { Employee } from '../../src/common/entities/employee.entity';
import { Location } from '../../src/common/entities/location.entity';
import { LeaveType } from '../../src/common/entities/leave-type.entity';
import { Balance } from '../../src/common/entities/balance.entity';
import { TimeOffRequest } from '../../src/common/entities/time-off-request.entity';
import { BalanceAuditLog } from '../../src/common/entities/balance-audit-log.entity';
import { SyncRun } from '../../src/common/entities/sync-run.entity';
import { Discrepancy } from '../../src/common/entities/discrepancy.entity';

import { BalancesModule } from '../../src/balances/balances.module';
import { RequestsModule } from '../../src/requests/requests.module';
import { SyncModule } from '../../src/sync/sync.module';
import { HcmModule } from '../../src/hcm/hcm.module';

const ALL_ENTITIES = [Employee, Location, LeaveType, Balance, TimeOffRequest, BalanceAuditLog, SyncRun, Discrepancy];

export interface TestContext {
  app: INestApplication;
  mockHcmApp: INestApplication;
  mockHcmService: MockHcmService;
  request: ReturnType<typeof request>;
  mockHcmRequest: ReturnType<typeof request>;
}

export async function createTestContext(): Promise<TestContext> {
  const mockHcmApp = await NestFactory.create(MockHcmModule, { logger: false });
  await mockHcmApp.listen(0);
  const mockHcmUrl = await mockHcmApp.getUrl();
  const mockHcmService = mockHcmApp.get(MockHcmService);

  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: ALL_ENTITIES,
        synchronize: true,
      }),
      TypeOrmModule.forFeature(ALL_ENTITIES),
      BalancesModule,
      RequestsModule,
      SyncModule,
      HcmModule,
    ],
  })
    .overrideProvider('HCM_BASE_URL')
    .useValue(mockHcmUrl)
    .compile();

  const app = moduleFixture.createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();

  return {
    app,
    mockHcmApp,
    mockHcmService,
    request: request(app.getHttpServer()),
    mockHcmRequest: request(mockHcmApp.getHttpServer()),
  };
}

export async function destroyTestContext(ctx: TestContext): Promise<void> {
  await ctx.app.close();
  await ctx.mockHcmApp.close();
}

export async function seedTestData(ctx: TestContext): Promise<{
  employeeId: string;
  locationId: string;
  leaveTypeId: string;
}> {
  const dataSource = ctx.app.get(DataSource);

  // Clean transactional data (order matters for foreign keys)
  await dataSource.createQueryBuilder().delete().from(BalanceAuditLog).execute();
  await dataSource.createQueryBuilder().delete().from(Discrepancy).execute();
  await dataSource.createQueryBuilder().delete().from(SyncRun).execute();
  await dataSource.createQueryBuilder().delete().from(TimeOffRequest).execute();

  // Find or create Employee
  let employee = await dataSource.getRepository(Employee).findOneBy({ hcmEmployeeId: 'emp-001' });
  if (!employee) {
    employee = await dataSource.getRepository(Employee).save({
      hcmEmployeeId: 'emp-001',
      email: 'emp001@example.com',
      name: 'Test Employee',
    });
  }

  // Find or create Location
  let location = await dataSource.getRepository(Location).findOneBy({ hcmLocationId: 'loc-nyc' });
  if (!location) {
    location = await dataSource.getRepository(Location).save({
      hcmLocationId: 'loc-nyc',
      name: 'New York',
    });
  }

  // Find or create LeaveType
  let leaveType = await dataSource.getRepository(LeaveType).findOneBy({ name: 'lt-pto' });
  if (!leaveType) {
    leaveType = await dataSource.getRepository(LeaveType).save({
      name: 'lt-pto',
      description: 'Paid Time Off',
    });
  }

  // Find or create Balance, reset to initial values
  let balance = await dataSource.getRepository(Balance).findOneBy({
    employeeId: employee.id,
    locationId: location.id,
    leaveTypeId: leaveType.id,
  });
  if (!balance) {
    balance = dataSource.getRepository(Balance).create({
      employeeId: employee.id,
      locationId: location.id,
      leaveTypeId: leaveType.id,
    });
  }
  balance.entitledDays = 15;
  balance.usedDays = 3;
  balance.pendingDays = 0;
  balance.lastSyncedAt = new Date();
  balance.syncStatus = 'SYNCED';
  balance.hcmBalanceHash = null as any;
  await dataSource.getRepository(Balance).save(balance);

  // Seed mock HCM with matching data
  ctx.mockHcmService.seedBalance('emp-001', 'loc-nyc', 'lt-pto', 15, 3);

  return { employeeId: 'emp-001', locationId: 'loc-nyc', leaveTypeId: 'lt-pto' };
}
