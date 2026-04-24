import {
  Injectable,
  Inject,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import {
  HcmBalanceResponse,
  HcmDeductionRequest,
  HcmDeductionResponse,
  HcmReversalRequest,
  HcmReversalResponse,
  HcmBatchBalanceItem,
} from '../common/interfaces/hcm.interfaces';

enum CircuitState {
  CLOSED = 'CLOSED',
  OPEN = 'OPEN',
  HALF_OPEN = 'HALF_OPEN',
}

class CircuitBreaker {
  private state: CircuitState = CircuitState.CLOSED;
  private failureCount = 0;
  private lastFailureTime = 0;
  private readonly failureThreshold: number;
  private readonly resetTimeout: number;

  constructor(failureThreshold = 5, resetTimeout = 30000) {
    this.failureThreshold = failureThreshold;
    this.resetTimeout = resetTimeout;
  }

  canProceed(): boolean {
    if (this.state === CircuitState.CLOSED) {
      return true;
    }

    if (this.state === CircuitState.OPEN) {
      const now = Date.now();
      if (now - this.lastFailureTime >= this.resetTimeout) {
        this.state = CircuitState.HALF_OPEN;
        return true;
      }
      return false;
    }

    // HALF_OPEN: allow one probe request
    return true;
  }

  recordSuccess(): void {
    this.failureCount = 0;
    this.state = CircuitState.CLOSED;
  }

  recordFailure(): void {
    this.failureCount++;
    this.lastFailureTime = Date.now();
    if (this.failureCount >= this.failureThreshold) {
      this.state = CircuitState.OPEN;
    }
  }

  isOpen(): boolean {
    return this.state === CircuitState.OPEN;
  }
}

@Injectable()
export class HcmClientService {
  private readonly circuitBreaker = new CircuitBreaker(5, 30000);

  constructor(
    @Inject('HCM_BASE_URL') private readonly baseUrl: string,
  ) {}

  async getBalance(
    employeeId: string,
    locationId: string,
    leaveTypeId: string,
  ): Promise<HcmBalanceResponse> {
    this.ensureCircuitClosed();

    const url = `${this.baseUrl}/api/hcm/balances?employeeId=${encodeURIComponent(employeeId)}&locationId=${encodeURIComponent(locationId)}&leaveTypeId=${encodeURIComponent(leaveTypeId)}`;

    try {
      const response = await this.fetchWithTimeout(url);

      if (!response.ok) {
        this.circuitBreaker.recordFailure();
        throw new HttpException(
          `HCM balance request failed with status ${response.status}`,
          response.status,
        );
      }

      this.circuitBreaker.recordSuccess();
      const data: HcmBalanceResponse = await response.json();
      return data;
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      this.circuitBreaker.recordFailure();
      throw new HttpException(
        `HCM balance request failed: ${(error as Error).message}`,
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  async sendDeduction(
    request: HcmDeductionRequest,
  ): Promise<HcmDeductionResponse> {
    this.ensureCircuitClosed();

    const url = `${this.baseUrl}/api/hcm/deductions`;
    const options: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': request.idempotencyKey,
      },
      body: JSON.stringify(request),
    };

    // First attempt
    try {
      const response = await this.fetchWithTimeout(url, options);

      if (!response.ok) {
        this.circuitBreaker.recordFailure();
        throw new HttpException(
          `HCM deduction request failed with status ${response.status}`,
          response.status,
        );
      }

      this.circuitBreaker.recordSuccess();
      const data: HcmDeductionResponse = await response.json();
      return data;
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      // Timeout or network error — retry once
      this.circuitBreaker.recordFailure();

      try {
        const retryResponse = await this.fetchWithTimeout(url, options);

        if (!retryResponse.ok) {
          this.circuitBreaker.recordFailure();
          throw new HttpException(
            `HCM deduction retry failed with status ${retryResponse.status}`,
            retryResponse.status,
          );
        }

        this.circuitBreaker.recordSuccess();
        const data: HcmDeductionResponse = await retryResponse.json();
        return data;
      } catch (retryError) {
        if (retryError instanceof HttpException) {
          throw retryError;
        }
        this.circuitBreaker.recordFailure();
        throw new HttpException(
          `HCM deduction request failed after retry: ${(retryError as Error).message}`,
          HttpStatus.BAD_GATEWAY,
        );
      }
    }
  }

  async sendReversal(
    request: HcmReversalRequest,
  ): Promise<HcmReversalResponse> {
    this.ensureCircuitClosed();

    const url = `${this.baseUrl}/api/hcm/reversals`;
    const options: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
    };

    try {
      const response = await this.fetchWithTimeout(url, options);

      if (!response.ok) {
        this.circuitBreaker.recordFailure();
        throw new HttpException(
          `HCM reversal request failed with status ${response.status}`,
          response.status,
        );
      }

      this.circuitBreaker.recordSuccess();
      const data: HcmReversalResponse = await response.json();
      return data;
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      this.circuitBreaker.recordFailure();
      throw new HttpException(
        `HCM reversal request failed: ${(error as Error).message}`,
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  async getBatchBalances(): Promise<HcmBatchBalanceItem[]> {
    this.ensureCircuitClosed();

    const url = `${this.baseUrl}/api/hcm/batch/balances`;
    const options: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    };

    try {
      const response = await this.fetchWithTimeout(url, options);

      if (!response.ok) {
        this.circuitBreaker.recordFailure();
        throw new HttpException(
          `HCM batch balances request failed with status ${response.status}`,
          response.status,
        );
      }

      this.circuitBreaker.recordSuccess();
      const data: HcmBatchBalanceItem[] = await response.json();
      return data;
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      this.circuitBreaker.recordFailure();
      throw new HttpException(
        `HCM batch balances request failed: ${(error as Error).message}`,
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  private ensureCircuitClosed(): void {
    if (!this.circuitBreaker.canProceed()) {
      throw new HttpException(
        'HCM service circuit breaker is open',
        HttpStatus.BAD_GATEWAY,
      );
    }
  }

  private async fetchWithTimeout(
    url: string,
    options?: RequestInit,
    timeoutMs = 3000,
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      return response;
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
