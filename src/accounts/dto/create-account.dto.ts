import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { BankId } from '../account.types';

export class CreateAccountDto {
  @ApiProperty({ enum: ['vzla', 'bnc'], description: 'Bank to log into.' })
  @IsIn(['vzla', 'bnc'])
  bank!: BankId;

  @ApiProperty({ description: 'Unique label used to reference this account in other endpoints.' })
  @IsString()
  @IsNotEmpty()
  account_name!: string;

  @ApiProperty({ description: 'Bank portal login username.' })
  @IsString()
  @IsNotEmpty()
  username!: string;

  @ApiProperty({ description: 'Bank portal login password (encrypted at rest).' })
  @IsString()
  @IsNotEmpty()
  password!: string;

  @ApiProperty({
    required: false,
    description: 'National ID — required for BNC (used as the "user ID" login field).',
  })
  @IsOptional()
  @IsString()
  ci?: string;
}
