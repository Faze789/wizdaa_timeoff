import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import {
  SyncRun,
  Discrepancy,
  Balance,
  Employee,
  Location,
  LeaveType,
  TimeOffRequest,
} from '../common/entities';
import { HcmClientService } from '../hcm/hcm-client.service';
import { BalancesService } from '../balances/balances.service';
import { ResolveDiscrepancyDto } from '../common/dto';

@Injectable()
export class SyncService {
  constructor(
    @InjectRepository(SyncRun)
    private syncRunRepo: Repository<SyncRun>,
    @InjectRepository(Discrepancy)
    private discrepancyRepo: Repository<Discrepancy>,
    @InjectRepository(Balance)
    private balanceRepo: Repository<Balance>,
    @InjectRepository(Employee)
    private employeeRepo: Repository<Employee>,
    @InjectRepository(Location)
    private locationRepo: Repository<Location>,
    @InjectRepository(LeaveType)
    private leaveTypeRepo: Repository<LeaveType>,
    @InjectRepository(TimeOffRequest)
    private timeOffRequestRepo: Repository<TimeOffRequest>,
    private hcmClient: HcmClientService,
    private balancesService: BalancesService,
    private dataSource: DataSource,
  ) {}

  async triggerBatchSync(): Promise<any> {
    const syncRun = this.syncRunRepo.create({
      syncType: 'BATCH_FULL',
      status: 'RUNNING',
    });
    await this.syncRunRepo.save(syncRun);

    // Fire-and-forget the reconciliation
    this.runReconciliation(syncRun.id).catch((err) => {
      console.error('Reconciliation failed:', err);
    });

    return {
      syncRunId: syncRun.id,
      status: syncRun.status,
      startedAt: syncRun.startedAt,
    };
  }

  private async runReconciliation(syncRunId: string): Promise<void> {
    const syncRun = await this.syncRunRepo.findOneBy({ id: syncRunId });
    if (!syncRun) return;

    let hcmBalances;
    try {
      hcmBalances = await this.hcmClient.getBatchBalances();
    } catch {
      syncRun.status = 'FAILED';
      syncRun.errorMessage = 'HCM batch endpoint failed';
      syncRun.completedAt = new Date();
      await this.syncRunRepo.save(syncRun);
      return;
    }

    syncRun.recordsReceived = hcmBalances.length;

    for (const item of hcmBalances) {
      // Find local Employee by hcmEmployeeId
      const employee = await this.employeeRepo.findOneBy({
        hcmEmployeeId: item.employeeId,
      });
      if (!employee) continue;

      // Find local Location by hcmLocationId
      const location = await this.locationRepo.findOneBy({
        hcmLocationId: item.locationId,
      });
      if (!location) continue;

      // Find local LeaveType by name
      const leaveType = await this.leaveTypeRepo.findOneBy({
        name: item.leaveTypeId,
      });
      if (!leaveType) continue;

      // Find local Balance
      const balance = await this.balanceRepo.findOneBy({
        employeeId: employee.id,
        locationId: location.id,
        leaveTypeId: leaveType.id,
      });
      if (!balance) continue;

      // Check for in-flight requests
      const inFlightRequests = await this.timeOffRequestRepo.findBy({
        balanceId: balance.id,
        status: 'PENDING_HCM_SYNC',
      });
      if (inFlightRequests.length > 0) continue;

      // Compare
      const entitledMatch = balance.entitledDays === item.entitled;
      const usedMatch = balance.usedDays === item.used;

      if (entitledMatch && usedMatch) {
        // In sync
        balance.lastSyncedAt = new Date();
        balance.syncStatus = 'SYNCED';
        await this.balanceRepo.save(balance);
        continue;
      }

      // Mismatch detected
      const prev = {
        entitled: balance.entitledDays,
        used: balance.usedDays,
        pending: balance.pendingDays,
      };

      const hasPendingHolds = balance.pendingDays > 0;
      const hcmUsedDecrease = item.used < balance.usedDays;

      if (hcmUsedDecrease || hasPendingHolds) {
        // Suspicious or has pending holds - flag for manual review
        const discrepancy = this.discrepancyRepo.create({
          syncRunId: syncRun.id,
          balanceId: balance.id,
          localEntitled: balance.entitledDays,
          localUsed: balance.usedDays,
          hcmEntitled: item.entitled,
          hcmUsed: item.used,
          resolution: 'FLAGGED',
        });
        await this.discrepancyRepo.save(discrepancy);

        balance.syncStatus = 'DIVERGED';
        await this.balanceRepo.save(balance);
        syncRun.discrepanciesFound++;
      } else {
        // Safe to auto-correct
        const discrepancy = this.discrepancyRepo.create({
          syncRunId: syncRun.id,
          balanceId: balance.id,
          localEntitled: balance.entitledDays,
          localUsed: balance.usedDays,
          hcmEntitled: item.entitled,
          hcmUsed: item.used,
          resolution: 'AUTO_CORRECTED',
        });
        await this.discrepancyRepo.save(discrepancy);

        balance.entitledDays = item.entitled;
        balance.usedDays = item.used;
        balance.lastSyncedAt = new Date();
        balance.syncStatus = 'SYNCED';
        await this.balanceRepo.save(balance);

        // Log audit
        await this.balancesService.logAudit(
          balance.id,
          null,
          prev,
          {
            entitled: balance.entitledDays,
            used: balance.usedDays,
            pending: balance.pendingDays,
          },
          'BATCH_RECONCILIATION',
          'Auto-corrected from batch sync',
        );

        syncRun.recordsUpdated++;
        syncRun.discrepanciesFound++;
      }
    }

    // Mark as completed
    syncRun.status = 'COMPLETED';
    syncRun.completedAt = new Date();
    await this.syncRunRepo.save(syncRun);
  }

  async listSyncRuns(): Promise<SyncRun[]> {
    return this.syncRunRepo.find({
      order: { startedAt: 'DESC' },
    });
  }

  async listDiscrepancies(query?: { resolution?: string }): Promise<any[]> {
    if (query?.resolution === 'unresolved') {
      return this.discrepancyRepo.find({
        where: { resolution: undefined as any },
        relations: ['balance'],
      });
    } else if (query?.resolution) {
      return this.discrepancyRepo.find({
        where: { resolution: query.resolution },
        relations: ['balance'],
      });
    }
    return this.discrepancyRepo.find({
      relations: ['balance'],
    });
  }

  async resolveDiscrepancy(
    id: string,
    dto: ResolveDiscrepancyDto,
  ): Promise<any> {
    const discrepancy = await this.discrepancyRepo.findOne({
      where: { id },
      relations: ['balance'],
    });
    if (!discrepancy) {
      throw new NotFoundException(`Discrepancy with id "${id}" not found`);
    }

    const balance = await this.balanceRepo.findOneBy({
      id: discrepancy.balanceId,
    });
    if (!balance) {
      throw new NotFoundException(
        `Balance with id "${discrepancy.balanceId}" not found`,
      );
    }

    // Apply action
    if (dto.action === 'ACCEPT_HCM') {
      balance.entitledDays = discrepancy.hcmEntitled;
      balance.usedDays = discrepancy.hcmUsed;
    } else if (dto.action === 'ACCEPT_LOCAL') {
      // No balance change
    } else if (dto.action === 'CUSTOM') {
      balance.entitledDays = dto.customEntitled ?? balance.entitledDays;
      balance.usedDays = dto.customUsed ?? balance.usedDays;
    }

    balance.syncStatus = 'SYNCED';
    balance.lastSyncedAt = new Date();
    await this.balanceRepo.save(balance);

    discrepancy.resolution = dto.resolution;
    discrepancy.resolvedAt = new Date();
    await this.discrepancyRepo.save(discrepancy);

    return discrepancy;
  }
}
