import { Controller, Put, Post, Get, Body, Param, HttpCode, HttpStatus } from '@nestjs/common';
import { MockHcmService, MockHcmMode } from './mock-hcm.service';

@Controller('api/mock')
export class MockHcmControlController {
  constructor(private readonly hcmService: MockHcmService) {}

  @Put('config')
  @HttpCode(HttpStatus.OK)
  setConfig(@Body() body: { mode: MockHcmMode; failureRate?: number }) {
    this.hcmService.setMode(body.mode, body.failureRate);
    return { mode: body.mode, failureRate: body.failureRate };
  }

  @Put('next-call-override')
  @HttpCode(HttpStatus.OK)
  setNextCallOverride(@Body() body: { mode: MockHcmMode }) {
    this.hcmService.setNextCallOverride(body.mode);
    return { nextCallOverride: body.mode };
  }

  @Post('reset')
  @HttpCode(HttpStatus.OK)
  reset() {
    this.hcmService.reset();
    return { status: 'reset' };
  }

  @Post('seed')
  @HttpCode(HttpStatus.CREATED)
  seed(@Body() body: { employeeId: string; locationId: string; leaveTypeId: string; entitled: number; used: number }) {
    this.hcmService.seedBalance(body.employeeId, body.locationId, body.leaveTypeId, body.entitled, body.used);
    return { status: 'seeded', ...body };
  }

  @Put('balances/:employeeId/:locationId/:leaveTypeId')
  adjustBalance(
    @Param('employeeId') employeeId: string,
    @Param('locationId') locationId: string,
    @Param('leaveTypeId') leaveTypeId: string,
    @Body() body: { entitledDelta: number; usedDelta: number },
  ) {
    this.hcmService.adjustBalance(employeeId, locationId, leaveTypeId, body.entitledDelta, body.usedDelta);
    return { status: 'adjusted' };
  }

  @Get('calls')
  getCallLog() {
    return this.hcmService.getCallLog();
  }

  @Get('deductions/:idempotencyKey')
  getDeduction(@Param('idempotencyKey') idempotencyKey: string) {
    const record = this.hcmService.getDeductionsByKey(idempotencyKey);
    return record || { error: 'not found' };
  }

  @Get('balances')
  getAllBalances() {
    return this.hcmService.getAllBalances();
  }
}
