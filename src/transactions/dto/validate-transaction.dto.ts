import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

// Reads the ORIGINAL raw query value (`obj[key]`), not `value` — with the
// global ValidationPipe's `enableImplicitConversion: true`, class-transformer
// runs its own implicit boolean coercion first (`!!"false"` === `true`,
// since a non-empty string is truthy), clobbering `value` before this
// transform ever sees it. Reading straight from `obj` sidesteps that.
const toBoolean = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
  const raw = obj[key];
  return raw === true || raw === 'true';
};

/**
 * Query params for GET /transaction/validate — same shape as the FastAPI
 * version (`set_used`, `get_used`, `account_name`, `reference`, `date`),
 * booleans coerced explicitly since query strings arrive as `"true"`/`"false"`.
 *
 * `date` accepts ISO `YYYY-MM-DD` or `DD/MM/YYYY` / `DD-MM-YYYY` — see
 * `parseQueryDateToDayRange` in scrapers/date.util.ts for the exact parsing.
 */
export class ValidateTransactionDto {
  @ApiProperty({ description: 'If true, marks the matched transaction as used.' })
  @Transform(toBoolean)
  @IsBoolean()
  set_used!: boolean;

  @ApiProperty({ description: 'If true, only matches transactions already marked used.' })
  @Transform(toBoolean)
  @IsBoolean()
  get_used!: boolean;

  @ApiProperty({ description: 'Account label to look up / scrape on miss.' })
  @IsString()
  @IsNotEmpty()
  account_name!: string;

  @ApiProperty({
    description:
      'Transaction reference — matched by its last 6 digits, since the receiving ' +
      "bank's internal reference for a transfer often differs from the one shown on " +
      "the payer's own receipt (only the tail tends to line up). You can pass just " +
      'the last 6 digits directly, or the full reference — only the tail is used.',
  })
  @IsString()
  @IsNotEmpty()
  reference!: string;

  @ApiProperty({ description: 'Transaction date, YYYY-MM-DD or DD/MM/YYYY.' })
  @IsString()
  @Matches(/^\d{4}-\d{1,2}-\d{1,2}$|^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/, {
    message: 'date must be YYYY-MM-DD or DD/MM/YYYY',
  })
  date!: string;

  @ApiPropertyOptional({
    description:
      'Expected amount. Optional, but since reference matching only checks the ' +
      "trailing digits (see `reference`), passing this closes off the small chance " +
      'of matching the wrong transaction when two references share a tail.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  monto?: number;

  @ApiPropertyOptional({
    description:
      'Who is consuming the transaction (with `set_used=true`), e.g. `siembra:25200`. ' +
      'Makes the claim idempotent: if the call is cut off after the transaction was ' +
      'marked used, retrying with the same `used_by` answers 200 instead of 409. ' +
      'A different (or missing) `used_by` still gets the 409.',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  used_by?: string;
}
