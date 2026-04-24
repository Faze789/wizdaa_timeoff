import {
  Controller,
  Post,
  Get,
  Patch,
  Param,
  Query,
  Body,
  HttpCode,
} from '@nestjs/common';
import { SyncService } from './sync.service';
import { ResolveDiscrepancyDto } from '../common/dto';

@Controller('api/v1/sync')
export class SyncController {
  constructor(private readonly syncService: SyncService) {}

  @Post('batch')
  @HttpCode(202)
  async triggerBatchSync() {
    const result = await this.syncService.triggerBatchSync();
    return { data: result };
  }

  @Get('runs')
  async listSyncRuns() {
    const result = await this.syncService.listSyncRuns();
    return { data: result };
  }

  @Get('discrepancies')
  async listDiscrepancies(@Query() query: any) {
    const result = await this.syncService.listDiscrepancies(query);
    return { data: result };
  }

  @Patch('discrepancies/:id/resolve')
  async resolveDiscrepancy(
    @Param('id') id: string,
    @Body() dto: ResolveDiscrepancyDto,
  ) {
    const result = await this.syncService.resolveDiscrepancy(id, dto);
    return { data: result };
  }
}
