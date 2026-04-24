import { IsString, IsIn, IsOptional, IsNumber } from 'class-validator';

export class ResolveDiscrepancyDto {
  @IsString()
  @IsIn(['MANUAL_RESOLVED'])
  resolution: string;

  @IsString()
  @IsIn(['ACCEPT_HCM', 'ACCEPT_LOCAL', 'CUSTOM'])
  action: string;

  @IsOptional()
  @IsNumber()
  customEntitled?: number;

  @IsOptional()
  @IsNumber()
  customUsed?: number;

  @IsOptional()
  @IsString()
  reason?: string;
}
