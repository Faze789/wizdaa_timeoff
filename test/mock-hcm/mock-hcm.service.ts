import { Injectable } from '@nestjs/common';

export type MockHcmMode = 'normal' | 'silent-failure' | 'timeout' | 'error-500' | 'random';

export interface MockBalance {
  employeeId: string;
  locationId: string;
  leaveTypeId: string;
  entitled: number;
  used: number;
}

export interface DeductionRecord {
  idempotencyKey: string;
  employeeId: string;
  locationId: string;
  leaveTypeId: string;
  days: number;
  confirmationId: string;
  appliedAt: Date;
}

export interface CallRecord {
  timestamp: Date;
  method: string;
  endpoint: string;
  body?: any;
  response?: any;
  mode: MockHcmMode;
}

@Injectable()
export class MockHcmService {
  private balances = new Map<string, MockBalance>(); // key: `${employeeId}:${locationId}:${leaveTypeId}`
  private deductions = new Map<string, DeductionRecord>(); // key: idempotencyKey
  private callLog: CallRecord[] = [];
  private mode: MockHcmMode = 'normal';
  private failureRate = 0.1; // for 'random' mode
  private nextCallOverride: MockHcmMode | null = null; // override mode for next call only

  private balanceKey(employeeId: string, locationId: string, leaveTypeId: string): string {
    return `${employeeId}:${locationId}:${leaveTypeId}`;
  }

  // === Control Methods (used by tests) ===

  setMode(mode: MockHcmMode, failureRate?: number): void {
    this.mode = mode;
    if (failureRate !== undefined) this.failureRate = failureRate;
  }

  setNextCallOverride(mode: MockHcmMode): void {
    this.nextCallOverride = mode;
  }

  getMode(): MockHcmMode {
    return this.mode;
  }

  reset(): void {
    this.balances.clear();
    this.deductions.clear();
    this.callLog = [];
    this.mode = 'normal';
    this.failureRate = 0.1;
    this.nextCallOverride = null;
  }

  seedBalance(employeeId: string, locationId: string, leaveTypeId: string, entitled: number, used: number): void {
    const key = this.balanceKey(employeeId, locationId, leaveTypeId);
    this.balances.set(key, { employeeId, locationId, leaveTypeId, entitled, used });
  }

  // Simulate external balance change (e.g., work anniversary bonus)
  adjustBalance(employeeId: string, locationId: string, leaveTypeId: string, entitledDelta: number, usedDelta: number): void {
    const key = this.balanceKey(employeeId, locationId, leaveTypeId);
    const balance = this.balances.get(key);
    if (balance) {
      balance.entitled += entitledDelta;
      balance.used += usedDelta;
    }
  }

  getCallLog(): CallRecord[] {
    return [...this.callLog];
  }

  getDeductionsByKey(idempotencyKey: string): DeductionRecord | undefined {
    return this.deductions.get(idempotencyKey);
  }

  getAllBalances(): MockBalance[] {
    return Array.from(this.balances.values());
  }

  // === Determine effective mode for this call ===

  private getEffectiveMode(): MockHcmMode {
    if (this.nextCallOverride) {
      const override = this.nextCallOverride;
      this.nextCallOverride = null;
      return override;
    }
    if (this.mode === 'random') {
      return Math.random() < this.failureRate ? 'error-500' : 'normal';
    }
    return this.mode;
  }

  // === HCM API Simulation ===

  getBalance(employeeId: string, locationId: string, leaveTypeId: string): { mode: MockHcmMode; data?: { entitled: number; used: number; asOf: string } } {
    const effectiveMode = this.getEffectiveMode();
    this.callLog.push({ timestamp: new Date(), method: 'GET', endpoint: '/api/hcm/balances', body: { employeeId, locationId, leaveTypeId }, mode: effectiveMode });

    if (effectiveMode === 'error-500') return { mode: 'error-500' };
    if (effectiveMode === 'timeout') return { mode: 'timeout' };

    const key = this.balanceKey(employeeId, locationId, leaveTypeId);
    const balance = this.balances.get(key);
    if (!balance) return { mode: effectiveMode, data: undefined };

    return {
      mode: 'normal',
      data: { entitled: balance.entitled, used: balance.used, asOf: new Date().toISOString() },
    };
  }

  processDeduction(body: { employeeId: string; locationId: string; leaveTypeId: string; days: number; idempotencyKey: string; effectiveDate: string }): { mode: MockHcmMode; data?: { confirmationId: string; newBalance: { entitled: number; used: number } } } {
    const effectiveMode = this.getEffectiveMode();
    this.callLog.push({ timestamp: new Date(), method: 'POST', endpoint: '/api/hcm/deductions', body, mode: effectiveMode });

    // Idempotency: if we already processed this key, return cached result
    const existing = this.deductions.get(body.idempotencyKey);
    if (existing) {
      const key = this.balanceKey(body.employeeId, body.locationId, body.leaveTypeId);
      const balance = this.balances.get(key)!;
      return { mode: 'normal', data: { confirmationId: existing.confirmationId, newBalance: { entitled: balance.entitled, used: balance.used } } };
    }

    if (effectiveMode === 'error-500') return { mode: 'error-500' };
    if (effectiveMode === 'timeout') return { mode: 'timeout' };

    const key = this.balanceKey(body.employeeId, body.locationId, body.leaveTypeId);
    const balance = this.balances.get(key);
    if (!balance) return { mode: 'error-500' }; // unknown balance

    if (effectiveMode === 'silent-failure') {
      // Return 200 OK but DON'T actually deduct — this is the dangerous scenario
      const confirmationId = `hcm-confirm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      // NOTE: we do NOT modify balance.used here. That's the point of silent failure.
      // But we still record the deduction to handle idempotency
      this.deductions.set(body.idempotencyKey, {
        idempotencyKey: body.idempotencyKey, employeeId: body.employeeId, locationId: body.locationId,
        leaveTypeId: body.leaveTypeId, days: body.days, confirmationId, appliedAt: new Date(),
      });
      return { mode: 'normal', data: { confirmationId, newBalance: { entitled: balance.entitled, used: balance.used } } };
    }

    // Normal mode: actually deduct
    if (balance.used + body.days > balance.entitled) {
      return { mode: 'error-500' }; // insufficient balance
    }

    balance.used += body.days;
    const confirmationId = `hcm-confirm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.deductions.set(body.idempotencyKey, {
      idempotencyKey: body.idempotencyKey, employeeId: body.employeeId, locationId: body.locationId,
      leaveTypeId: body.leaveTypeId, days: body.days, confirmationId, appliedAt: new Date(),
    });

    return { mode: 'normal', data: { confirmationId, newBalance: { entitled: balance.entitled, used: balance.used } } };
  }

  processReversal(body: { confirmationId: string; idempotencyKey: string }): { mode: MockHcmMode; data?: { success: boolean } } {
    const effectiveMode = this.getEffectiveMode();
    this.callLog.push({ timestamp: new Date(), method: 'POST', endpoint: '/api/hcm/reversals', body, mode: effectiveMode });

    if (effectiveMode === 'error-500') return { mode: 'error-500' };
    if (effectiveMode === 'timeout') return { mode: 'timeout' };

    // Find the original deduction by confirmationId
    for (const [, record] of this.deductions) {
      if (record.confirmationId === body.confirmationId) {
        const key = this.balanceKey(record.employeeId, record.locationId, record.leaveTypeId);
        const balance = this.balances.get(key);
        if (balance) {
          balance.used = Math.max(0, balance.used - record.days);
        }
        return { mode: 'normal', data: { success: true } };
      }
    }

    return { mode: 'normal', data: { success: false } };
  }

  getBatchBalances(): { mode: MockHcmMode; data?: Array<{ employeeId: string; locationId: string; leaveTypeId: string; entitled: number; used: number; asOf: string }> } {
    const effectiveMode = this.getEffectiveMode();
    this.callLog.push({ timestamp: new Date(), method: 'POST', endpoint: '/api/hcm/batch/balances', mode: effectiveMode });

    if (effectiveMode === 'error-500') return { mode: 'error-500' };
    if (effectiveMode === 'timeout') return { mode: 'timeout' };

    const data = Array.from(this.balances.values()).map(b => ({
      ...b, asOf: new Date().toISOString(),
    }));

    return { mode: 'normal', data };
  }
}
