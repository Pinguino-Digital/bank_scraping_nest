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

  @ApiProperty({
    nullable: true,
    type: String,
    description: "Latest scrape outcome: 'ok' or a failure reason (e.g. 'bot_challenge').",
  })
  lastScrapeStatus!: string | null;

  @ApiProperty({ nullable: true, type: String })
  lastScrapeAt!: string | null;

  @ApiProperty({
    description: "True while this account's payments must be validated by hand.",
  })
  needsManualReview!: boolean;
}

export class CreateAccountResponseDto {
  @ApiProperty()
  message!: string;

  @ApiProperty()
  account_id!: number;
}
