import {
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import {
  Balance,
  Employee,
  Location,
  LeaveType,
  BalanceAuditLog,
} from '../common/entities';
import { HcmClientService } from '../hcm/hcm-client.service';

@Injectable()
export class BalancesService {
  constructor(
    @InjectRepository(Balance)
    private balanceRepo: Repository<Balance>,
    @InjectRepository(Employee)
    private employeeRepo: Repository<Employee>,
    @InjectRepository(Location)
    private locationRepo: Repository<Location>,
    @InjectRepository(LeaveType)
    private leaveTypeRepo: Repository<LeaveType>,
    @InjectRepository(BalanceAuditLog)
    private auditRepo: Repository<BalanceAuditLog>,
    private hcmClient: HcmClientService,
    private dataSource: DataSource,
  ) {}

  async getBalances(
    hcmEmployeeId: string,
    hcmLocationId?: string,
    forceRefresh?: boolean,
  ): Promise<any[]> {
    const employee = await this.employeeRepo.findOne({
      where: { hcmEmployeeId },
    });
    if (!employee) {
      throw new NotFoundException(
        `Employee with hcmEmployeeId "${hcmEmployeeId}" not found`,
      );
    }

    const where: any = { employeeId: employee.id };

    if (hcmLocationId) {
      const location = await this.locationRepo.findOne({
        where: { hcmLocationId },
      });
      if (!location) {
        throw new NotFoundException(
          `Location with hcmLocationId "${hcmLocationId}" not found`,
        );
      }
      where.locationId = location.id;
    }

    const balances = await this.balanceRepo.find({
      where,
      relations: ['employee', 'location', 'leaveType'],
    });

    if (forceRefresh) {
      for (let i = 0; i < balances.length; i++) {
        try {
          balances[i] = await this.refreshFromHcm(balances[i]);
        } catch {
          // Mark as stale when HCM refresh fails
          balances[i].syncStatus = 'STALE';
          await this.balanceRepo.save(balances[i]);
        }
      }
    }

    return balances.map((balance) => ({
      id: balance.id,
      employeeId: balance.employee.hcmEmployeeId,
      locationId: balance.location.hcmLocationId,
      leaveType: {
        id: balance.leaveType.id,
        name: balance.leaveType.name,
      },
      entitled: balance.entitledDays,
      used: balance.usedDays,
      pending: balance.pendingDays,
      available:
        balance.entitledDays - balance.usedDays - balance.pendingDays,
      lastSyncedAt: balance.lastSyncedAt,
      syncStatus: balance.syncStatus,
      isFresh: balance.lastSyncedAt
        ? Date.now() - new Date(balance.lastSyncedAt).getTime() <
          15 * 60 * 1000
        : false,
    }));
  }

  async getLocalBalance(balanceId: string): Promise<Balance> {
    const balance = await this.balanceRepo.findOne({
      where: { id: balanceId },
    });
    if (!balance) {
      throw new NotFoundException(
        `Balance with id "${balanceId}" not found`,
      );
    }
    return balance;
  }

  async refreshFromHcm(balance: Balance): Promise<Balance> {
    // Load relations if not loaded
    if (!balance.employee) {
      balance.employee = await this.employeeRepo.findOneOrFail({
        where: { id: balance.employeeId },
      });
    }
    if (!balance.location) {
      balance.location = await this.locationRepo.findOneOrFail({
        where: { id: balance.locationId },
      });
    }
    if (!balance.leaveType) {
      balance.leaveType = await this.leaveTypeRepo.findOneOrFail({
        where: { id: balance.leaveTypeId },
      });
    }

    const hcmBalance = await this.hcmClient.getBalance(
      balance.employee.hcmEmployeeId,
      balance.location.hcmLocationId,
      balance.leaveType.name,
    );

    // Update only HCM-sourced fields to avoid overwriting concurrent pendingDays changes
    await this.balanceRepo
      .createQueryBuilder()
      .update(Balance)
      .set({
        entitledDays: hcmBalance.entitled,
        usedDays: hcmBalance.used,
        lastSyncedAt: new Date(),
        syncStatus: 'SYNCED',
      })
      .where('id = :id', { id: balance.id })
      .execute();

    return this.balanceRepo.findOneOrFail({
      where: { id: balance.id },
      relations: ['employee', 'location', 'leaveType'],
    });
  }

  async placeHold(balanceId: string, days: number): Promise<Balance> {
    // Read previous state before the atomic update
    const prev = await this.balanceRepo.findOneBy({ id: balanceId });
    if (!prev) {
      throw new NotFoundException(`Balance with id "${balanceId}" not found`);
    }
    const prevState = {
      entitled: prev.entitledDays,
      used: prev.usedDays,
      pending: prev.pendingDays,
    };

    // Atomic check-and-update: single SQL statement prevents race conditions
    const result = await this.balanceRepo
      .createQueryBuilder()
      .update(Balance)
      .set({ pendingDays: () => `pendingDays + ${Number(days)}` })
      .where('id = :id', { id: balanceId })
      .andWhere('entitledDays - usedDays - pendingDays >= :days', { days })
      .execute();

    if (!result.affected) {
      throw new ConflictException('Insufficient balance');
    }

    const updated = await this.balanceRepo.findOneBy({ id: balanceId });

    await this.logAudit(
      balanceId,
      null,
      prevState,
      {
        entitled: updated!.entitledDays,
        used: updated!.usedDays,
        pending: updated!.pendingDays,
      },
      'REQUEST_CREATED',
      'Balance hold placed',
    );

    return updated!;
  }

  async releaseHold(balanceId: string, days: number): Promise<Balance> {
    const balance = await this.getLocalBalance(balanceId);

    const prev = {
      entitled: balance.entitledDays,
      used: balance.usedDays,
      pending: balance.pendingDays,
    };

    balance.pendingDays = Math.max(0, balance.pendingDays - days);

    await this.balanceRepo.save(balance);

    return balance;
  }

  async convertHoldToUsed(
    balanceId: string,
    days: number,
  ): Promise<Balance> {
    const balance = await this.getLocalBalance(balanceId);

    const prev = {
      entitled: balance.entitledDays,
      used: balance.usedDays,
      pending: balance.pendingDays,
    };

    balance.pendingDays = Math.max(0, balance.pendingDays - days);
    balance.usedDays += days;

    await this.balanceRepo.save(balance);

    return balance;
  }

  async logAudit(
    balanceId: string,
    requestId: string | null,
    prev: { entitled: number; used: number; pending: number },
    curr: { entitled: number; used: number; pending: number },
    source: string,
    reason: string,
  ): Promise<void> {
    const auditLog = this.auditRepo.create({
      balanceId,
      requestId: requestId ?? undefined,
      previousEntitled: prev.entitled,
      previousUsed: prev.used,
      previousPending: prev.pending,
      newEntitled: curr.entitled,
      newUsed: curr.used,
      newPending: curr.pending,
      changeSource: source,
      changeReason: reason,
    } as Partial<BalanceAuditLog>);
    await this.auditRepo.save(auditLog);
  }

  async getAuditLog(balanceId: string): Promise<BalanceAuditLog[]> {
    return this.auditRepo.find({
      where: { balanceId },
      order: { createdAt: 'DESC' },
    });
  }

  async resolveEmployee(hcmEmployeeId: string): Promise<Employee> {
    const employee = await this.employeeRepo.findOne({
      where: { hcmEmployeeId },
    });
    if (!employee) {
      throw new NotFoundException(
        `Employee with hcmEmployeeId "${hcmEmployeeId}" not found`,
      );
    }
    return employee;
  }

  async resolveLocation(hcmLocationId: string): Promise<Location> {
    const location = await this.locationRepo.findOne({
      where: { hcmLocationId },
    });
    if (!location) {
      throw new NotFoundException(
        `Location with hcmLocationId "${hcmLocationId}" not found`,
      );
    }
    return location;
  }

  async resolveLeaveType(name: string): Promise<LeaveType> {
    const leaveType = await this.leaveTypeRepo.findOne({
      where: { name },
    });
    if (!leaveType) {
      throw new NotFoundException(
        `LeaveType with name "${name}" not found`,
      );
    }
    return leaveType;
  }

  async findBalance(
    employeeId: string,
    locationId: string,
    leaveTypeId: string,
  ): Promise<Balance | null> {
    return this.balanceRepo.findOne({
      where: { employeeId, locationId, leaveTypeId },
    });
  }
}
