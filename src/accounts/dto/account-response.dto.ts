import { ApiProperty } from '@nestjs/swagger';
import { BankId } from '../account.types';

/** Swagger response shape for accounts — credentials are never returned. */
export class AccountResponseDto {
  @ApiProperty()
  id!: number;

  @ApiProperty({ enum: ['vzla', 'bnc'] })
  bank!: BankId;

  @ApiProperty()
  accountName!: string;

  @ApiProperty({ nullable: true, type: String })
  ci!: string | null;

  @ApiProperty()
  createdAt!: string;
}

export class CreateAccountResponseDto {
  @ApiProperty()
  message!: string;

  @ApiProperty()
  account_id!: number;
}
