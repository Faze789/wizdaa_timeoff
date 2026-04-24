export interface HcmBalanceResponse {
  entitled: number;
  used: number;
  asOf: string; // ISO8601
}

export interface HcmDeductionRequest {
  employeeId: string;
  locationId: string;
  leaveTypeId: string;
  days: number;
  idempotencyKey: string;
  effectiveDate: string;
}

export interface HcmDeductionResponse {
  confirmationId: string;
  newBalance: { entitled: number; used: number };
}

export interface HcmReversalRequest {
  confirmationId: string;
  idempotencyKey: string;
}

export interface HcmReversalResponse {
  success: boolean;
}

export interface HcmBatchBalanceItem {
  employeeId: string;
  locationId: string;
  leaveTypeId: string;
  entitled: number;
  used: number;
  asOf: string;
}
