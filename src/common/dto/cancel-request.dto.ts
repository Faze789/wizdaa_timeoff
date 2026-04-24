import { IsString, IsNotEmpty, IsOptional } from 'class-validator';

export class CancelRequestDto {
  @IsString()
  @IsNotEmpty()
  cancelledBy: string;

  @IsOptional()
  @IsString()
  reason?: string;
}
