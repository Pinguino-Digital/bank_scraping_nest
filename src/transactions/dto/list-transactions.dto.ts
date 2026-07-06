import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class ListTransactionsDto {
  @ApiPropertyOptional({ default: 100, minimum: 1, maximum: 1000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit: number = 100;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number = 0;

  @ApiPropertyOptional({
    description: "Filter by the bank's own (masked) account number, e.g. '0102***0036'.",
  })
  @IsOptional()
  @IsString()
  cuenta?: string;

  @ApiPropertyOptional({
    description: "Filter by our internal account label (the account's `account_name`), e.g. 'adrian-bdv'.",
  })
  @IsOptional()
  @IsString()
  account_name?: string;

  @ApiPropertyOptional({ description: 'Filter by transaction reference — matched as a suffix.' })
  @IsOptional()
  @IsString()
  referencia?: string;
}
