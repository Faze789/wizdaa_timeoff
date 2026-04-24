import { Injectable, ConflictException, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { randomUUID } from 'crypto';
import { TimeOffRequest } from '../common/entities/time-off-request.entity';
import { Balance } from '../common/entities/balance.entity';
import { RequestStatus, ChangeSource } from '../common/enums';
import { BalancesService } from '../balances/balances.service';
import { HcmClientService } from '../hcm/hcm-client.service';
import {
  CreateTimeOffRequestDto,
  ApproveRequestDto,
  RejectRequestDto,
  CancelRequestDto,
} from '../common/dto';

@Injectable()
export class RequestsService {
  constructor(
    @InjectRepository(TimeOffRequest)
    private requestRepo: Repository<TimeOffRequest>,
    @InjectRepository(Balance)
    private balanceRepo: Repository<Balance>,
    private balancesService: BalancesService,
    private hcmClient: HcmClientService,
  ) {}

  async create(dto: CreateTimeOffRequestDto): Promise<any> {
    // 1. Resolve entities
    const employee = await this.balancesService.resolveEmployee(dto.employeeId);
    const location = await this.balancesService.resolveLocation(dto.locationId);
    const leaveType = await this.balancesService.resolveLeaveType(dto.leaveTypeId);

    // 2. Find balance
    let balance = await this.balancesService.findBalance(
      employee.id,
      location.id,
      leaveType.id,
    );
    if (!balance) {
      throw new NotFoundException('Balance not found');
    }

    // 3. Local pre-check
    if (
      balance.entitledDays - balance.usedDays - balance.pendingDays <
      dto.daysRequested
    ) {
      throw new ConflictException('Insufficient balance');
    }

    // 4. HCM pre-check (best-effort)
    try {
      const refreshedBalance = await this.balancesService.refreshFromHcm(balance);
      if (
        refreshedBalance.entitledDays -
          refreshedBalance.usedDays -
          refreshedBalance.pendingDays <
        dto.daysRequested
      ) {
        throw new ConflictException('Insufficient balance after HCM refresh');
      }
      balance = refreshedBalance;
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      // HCM unavailable - proceed with cached balance
    }

    // 5. Place hold
    const updatedBalance = await this.balancesService.placeHold(
      balance.id,
      dto.daysRequested,
    );

    // 6. Create request record
    const request = this.requestRepo.create({
      employeeId: employee.id,
      locationId: location.id,
      leaveTypeId: leaveType.id,
      balanceId: balance.id,
      startDate: dto.startDate,
      endDate: dto.endDate,
      daysRequested: dto.daysRequested,
      reason: dto.reason ?? undefined,
      status: RequestStatus.PENDING_APPROVAL,
      idempotencyKey: randomUUID(),
      createdBy: dto.employeeId,
    });
    const saved = await this.requestRepo.save(request);

    // 7. Log audit
    const prev = {
      entitled: balance.entitledDays,
      used: balance.usedDays,
      pending: balance.pendingDays,
    };
    const curr = {
      entitled: updatedBalance.entitledDays,
      used: updatedBalance.usedDays,
      pending: updatedBalance.pendingDays,
    };
    await this.balancesService.logAudit(
      balance.id,
      saved.id,
      prev,
      curr,
      ChangeSource.REQUEST_CREATED,
      'Hold placed',
    );

    // 8. Return mapped response
    return {
      id: saved.id,
      employeeId: dto.employeeId,
      locationId: dto.locationId,
      leaveTypeId: dto.leaveTypeId,
      status: saved.status,
      daysRequested: saved.daysRequested,
      startDate: saved.startDate,
      endDate: saved.endDate,
      reason: saved.reason,
      idempotencyKey: saved.idempotencyKey,
      createdBy: saved.createdBy,
      createdAt: saved.createdAt,
      balanceAfterHold: {
        entitled: updatedBalance.entitledDays,
        used: updatedBalance.usedDays,
        pending: updatedBalance.pendingDays,
        available:
          updatedBalance.entitledDays -
          updatedBalance.usedDays -
          updatedBalance.pendingDays,
      },
    };
  }

  async list(query: { employeeId?: string; status?: string }): Promise<any[]> {
    const where: any = {};

    if (query.employeeId) {
      const employee = await this.balancesService.resolveEmployee(
        query.employeeId,
      );
      where.employeeId = employee.id;
    }

    if (query.status) {
      const statuses = query.status.split(',').map((s) => s.trim());
      where.status = statuses.length === 1 ? statuses[0] : In(statuses);
    }

    const requests = await this.requestRepo.find({
      where,
      relations: ['employee', 'location', 'leaveType'],
    });

    return requests.map((req) => this.mapToResponse(req));
  }

  async getById(id: string): Promise<any> {
    const req = await this.requestRepo.findOne({
      where: { id },
      relations: ['employee', 'location', 'leaveType'],
    });
    if (!req) {
      throw new NotFoundException(`Request with id "${id}" not found`);
    }
    return this.mapToResponse(req);
  }

  async approve(id: string, dto: ApproveRequestDto): Promise<any> {
    const request = await this.requestRepo.findOne({
      where: { id },
      relations: ['employee', 'location', 'leaveType'],
    });
    if (!request) {
      throw new NotFoundException(`Request with id "${id}" not found`);
    }

    if (request.status !== RequestStatus.PENDING_APPROVAL) {
      throw new ConflictException('Invalid state transition');
    }

    request.status = RequestStatus.APPROVED;
    request.approvedBy = dto.approvedBy;
    request.approvedAt = new Date();

    const saved = await this.requestRepo.save(request);

    // Capture response BEFORE fire-and-forget can mutate the entity
    const responseData = this.mapToResponse(saved);

    // Fire-and-forget HCM sync
    this.processHcmSync(saved).catch(() => {
      // log error silently
    });

    return responseData;
  }

  async reject(id: string, dto: RejectRequestDto): Promise<any> {
    const request = await this.requestRepo.findOne({
      where: { id },
      relations: ['employee', 'location', 'leaveType'],
    });
    if (!request) {
      throw new NotFoundException(`Request with id "${id}" not found`);
    }

    if (request.status !== RequestStatus.PENDING_APPROVAL) {
      throw new ConflictException('Invalid state transition');
    }

    request.status = RequestStatus.REJECTED;
    request.rejectionReason = dto.reason;

    const saved = await this.requestRepo.save(request);

    await this.balancesService.releaseHold(
      request.balanceId,
      request.daysRequested,
    );

    return this.mapToResponse(saved);
  }

  async cancel(id: string, dto: CancelRequestDto): Promise<any> {
    const request = await this.requestRepo.findOne({
      where: { id },
      relations: ['employee', 'location', 'leaveType'],
    });
    if (!request) {
      throw new NotFoundException(`Request with id "${id}" not found`);
    }

    const allowedStatuses = [
      RequestStatus.PENDING_APPROVAL,
      RequestStatus.APPROVED,
      RequestStatus.HCM_CONFIRMED,
      RequestStatus.COMPLETED,
    ];
    if (!allowedStatuses.includes(request.status as RequestStatus)) {
      throw new ConflictException('Invalid state transition');
    }

    const previousStatus = request.status;

    request.status = RequestStatus.CANCELLED;

    const saved = await this.requestRepo.save(request);

    if (
      previousStatus === RequestStatus.PENDING_APPROVAL ||
      previousStatus === RequestStatus.APPROVED
    ) {
      await this.balancesService.releaseHold(
        request.balanceId,
        request.daysRequested,
      );
    }

    if (
      previousStatus === RequestStatus.HCM_CONFIRMED ||
      previousStatus === RequestStatus.COMPLETED
    ) {
      // Decrease usedDays directly since hold was already converted
      const balance = await this.balanceRepo.findOne({
        where: { id: request.balanceId },
      });
      if (balance) {
        balance.usedDays = Math.max(
          0,
          balance.usedDays - request.daysRequested,
        );
        await this.balanceRepo.save(balance);
      }

      // Try HCM reversal (best-effort)
      if (request.hcmConfirmationId) {
        await this.hcmClient
          .sendReversal({
            confirmationId: request.hcmConfirmationId,
            idempotencyKey: randomUUID(),
          })
          .catch(() => {
            // reversal failed silently
          });
      }
    }

    const response = this.mapToResponse(saved);
    return { ...response, previousStatus };
  }

  private async processHcmSync(request: TimeOffRequest): Promise<void> {
    try {
      // 1. Load relations if needed
      if (!request.employee) {
        const loaded = await this.requestRepo.findOne({
          where: { id: request.id },
          relations: ['employee', 'location', 'leaveType', 'balance'],
        });
        if (!loaded) return;
        request = loaded;
      }

      const employee = request.employee;
      const location = request.location;
      const leaveType = request.leaveType;

      // 2. Mark as PENDING_HCM_SYNC
      request.status = RequestStatus.PENDING_HCM_SYNC;
      await this.requestRepo.save(request);

      // 3. Get current balance state
      const balance = await this.balancesService.getLocalBalance(
        request.balanceId,
      );

      // 4. Expected used after deduction
      const expectedUsed = balance.usedDays + request.daysRequested;

      // 5. Try sendDeduction
      let result: { confirmationId: string; newBalance: { entitled: number; used: number } };
      try {
        result = await this.hcmClient.sendDeduction({
          employeeId: employee.hcmEmployeeId,
          locationId: location.hcmLocationId,
          leaveTypeId: leaveType.name,
          days: request.daysRequested,
          idempotencyKey: request.idempotencyKey,
          effectiveDate: request.startDate,
        });
        request.hcmConfirmationId = result.confirmationId;
        request.hcmSyncedAt = new Date();
      } catch {
        // HCM rejected or unavailable
        request.status = RequestStatus.HCM_REJECTED;
        await this.requestRepo.save(request);
        await this.balancesService.releaseHold(
          request.balanceId,
          request.daysRequested,
        );
        return;
      }

      // 6. Verify-After-Write (200ms settling period)
      await new Promise((resolve) => setTimeout(resolve, 200));

      try {
        const verifyBalance = await this.hcmClient.getBalance(
          employee.hcmEmployeeId,
          location.hcmLocationId,
          leaveType.name,
        );

        request.verifiedAfterSync = true;
        const tolerance = 0.1;

        if (Math.abs(verifyBalance.used - expectedUsed) <= tolerance) {
          // Verification passed
          request.verificationMatch = true;
          request.status = RequestStatus.COMPLETED;
          await this.balancesService.convertHoldToUsed(
            request.balanceId,
            request.daysRequested,
          );
        } else {
          // Silent HCM failure detected
          request.verificationMatch = false;
          request.status = RequestStatus.HCM_VERIFICATION_FAILED;
          // Keep hold in place (safety buffer)
        }
      } catch {
        // Can't verify - mark as confirmed but unverified
        request.status = RequestStatus.HCM_CONFIRMED;
      }

      // 7. Save request
      await this.requestRepo.save(request);
    } catch {
      // Catch-all: do not let errors crash the process
    }
  }

  private mapToResponse(req: TimeOffRequest): any {
    return {
      id: req.id,
      employeeId: req.employee?.hcmEmployeeId,
      locationId: req.location?.hcmLocationId,
      leaveTypeId: req.leaveType?.name,
      startDate: req.startDate,
      endDate: req.endDate,
      daysRequested: req.daysRequested,
      reason: req.reason,
      status: req.status,
      idempotencyKey: req.idempotencyKey,
      hcmConfirmationId: req.hcmConfirmationId,
      hcmSyncedAt: req.hcmSyncedAt,
      verifiedAfterSync: req.verifiedAfterSync,
      verificationMatch: req.verificationMatch,
      createdBy: req.createdBy,
      approvedBy: req.approvedBy,
      approvedAt: req.approvedAt,
      rejectionReason: req.rejectionReason,
      createdAt: req.createdAt,
      updatedAt: req.updatedAt,
    };
  }
}
