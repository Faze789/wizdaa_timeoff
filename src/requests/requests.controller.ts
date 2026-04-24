import { Controller, Post, Get, Patch, Param, Query, Body } from '@nestjs/common';
import {
  CreateTimeOffRequestDto,
  ApproveRequestDto,
  RejectRequestDto,
  CancelRequestDto,
} from '../common/dto';
import { RequestsService } from './requests.service';

@Controller('api/v1/time-off-requests')
export class RequestsController {
  constructor(private readonly requestsService: RequestsService) {}

  @Post()
  async create(@Body() dto: CreateTimeOffRequestDto) {
    const result = await this.requestsService.create(dto);
    return { data: result };
  }

  @Get()
  async list(@Query() query: any) {
    const result = await this.requestsService.list(query);
    return { data: result };
  }

  @Get(':id')
  async getById(@Param('id') id: string) {
    const result = await this.requestsService.getById(id);
    return { data: result };
  }

  @Patch(':id/approve')
  async approve(@Param('id') id: string, @Body() dto: ApproveRequestDto) {
    const result = await this.requestsService.approve(id, dto);
    return { data: result };
  }

  @Patch(':id/reject')
  async reject(@Param('id') id: string, @Body() dto: RejectRequestDto) {
    const result = await this.requestsService.reject(id, dto);
    return { data: result };
  }

  @Patch(':id/cancel')
  async cancel(@Param('id') id: string, @Body() dto: CancelRequestDto) {
    const result = await this.requestsService.cancel(id, dto);
    return { data: result };
  }
}
