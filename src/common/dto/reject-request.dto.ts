import { IsString, IsNotEmpty } from 'class-validator';

export class RejectRequestDto {
  @IsString()
  @IsNotEmpty()
  rejectedBy: string;

  @IsString()
  @IsNotEmpty()
  reason: string;
}
