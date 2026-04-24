import { Controller, Get, Param, Query } from '@nestjs/common';
import { BalancesService } from './balances.service';

@Controller('api/v1')
export class BalancesController {
  constructor(private readonly balancesService: BalancesService) {}

  @Get('employees/:employeeId/balances')
  async getBalances(
    @Param('employeeId') employeeId: string,
    @Query('locationId') locationId?: string,
    @Query('forceRefresh') forceRefresh?: string,
  ): Promise<{ data: any[] }> {
    const balances = await this.balancesService.getBalances(
      employeeId,
      locationId,
      forceRefresh === 'true',
    );
    return { data: balances };
  }

  @Get('balances/:balanceId/audit')
  async getAuditLog(
    @Param('balanceId') balanceId: string,
  ): Promise<{ data: any[] }> {
    const entries = await this.balancesService.getAuditLog(balanceId);
    const mapped = entries.map((entry) => ({
      id: entry.id,
      balanceId: entry.balanceId,
      requestId: entry.requestId,
      previousState: {
        entitled: entry.previousEntitled,
        used: entry.previousUsed,
        pending: entry.previousPending,
      },
      newState: {
        entitled: entry.newEntitled,
        used: entry.newUsed,
        pending: entry.newPending,
      },
      changeSource: entry.changeSource,
      changeReason: entry.changeReason,
      createdAt: entry.createdAt,
    }));
    return { data: mapped };
  }
}
