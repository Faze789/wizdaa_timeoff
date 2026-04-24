import { Controller, Get, Post, Query, Body, Res, HttpStatus } from '@nestjs/common';
import { Response } from 'express';
import { MockHcmService } from './mock-hcm.service';

@Controller('api/hcm')
export class MockHcmController {
  constructor(private readonly hcmService: MockHcmService) {}

  @Get('balances')
  getBalance(
    @Query('employeeId') employeeId: string,
    @Query('locationId') locationId: string,
    @Query('leaveTypeId') leaveTypeId: string,
    @Res() res: Response,
  ) {
    const result = this.hcmService.getBalance(employeeId, locationId, leaveTypeId);

    if (result.mode === 'timeout') {
      // Simulate timeout: don't respond for 30 seconds (test should have a shorter timeout)
      return new Promise((resolve) => setTimeout(() => {
        res.status(HttpStatus.GATEWAY_TIMEOUT).json({ error: 'timeout' });
        resolve(undefined);
      }, 30000));
    }

    if (result.mode === 'error-500') {
      return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: 'Internal HCM Error' });
    }

    if (!result.data) {
      return res.status(HttpStatus.NOT_FOUND).json({ error: 'Balance not found' });
    }

    return res.status(HttpStatus.OK).json(result.data);
  }

  @Post('deductions')
  processDeduction(@Body() body: any, @Res() res: Response) {
    const result = this.hcmService.processDeduction(body);

    if (result.mode === 'timeout') {
      return new Promise((resolve) => setTimeout(() => {
        res.status(HttpStatus.GATEWAY_TIMEOUT).json({ error: 'timeout' });
        resolve(undefined);
      }, 30000));
    }

    if (result.mode === 'error-500') {
      return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: 'Internal HCM Error' });
    }

    return res.status(HttpStatus.OK).json(result.data);
  }

  @Post('reversals')
  processReversal(@Body() body: any, @Res() res: Response) {
    const result = this.hcmService.processReversal(body);

    if (result.mode === 'timeout') {
      return new Promise((resolve) => setTimeout(() => {
        res.status(HttpStatus.GATEWAY_TIMEOUT).json({ error: 'timeout' });
        resolve(undefined);
      }, 30000));
    }

    if (result.mode === 'error-500') {
      return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: 'Internal HCM Error' });
    }

    return res.status(HttpStatus.OK).json(result.data);
  }

  @Post('batch/balances')
  getBatchBalances(@Res() res: Response) {
    const result = this.hcmService.getBatchBalances();

    if (result.mode === 'timeout') {
      return new Promise((resolve) => setTimeout(() => {
        res.status(HttpStatus.GATEWAY_TIMEOUT).json({ error: 'timeout' });
        resolve(undefined);
      }, 30000));
    }

    if (result.mode === 'error-500') {
      return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: 'Internal HCM Error' });
    }

    return res.status(HttpStatus.OK).json(result.data);
  }
}
