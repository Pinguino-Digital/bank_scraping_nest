import { ApiProperty } from '@nestjs/swagger';

export class TransactionResponseDto {
  @ApiProperty()
  id!: number;

  @ApiProperty({ nullable: true, type: String, description: "Bank's own (masked) account number." })
  cuenta!: string | null;

  @ApiProperty({ description: 'Our internal account label (accounts.account_name).' })
  accountName!: string;

  @ApiProperty({ description: 'ISO timestamptz' })
  fecha!: string;

  @ApiProperty()
  referencia!: string;

  @ApiProperty({ nullable: true, type: String })
  descripcion!: string | null;

  @ApiProperty({ nullable: true, type: String })
  tipo!: string | null;

  @ApiProperty()
  monto!: number;

  @ApiProperty({ nullable: true, type: Number })
  saldo!: number | null;

  @ApiProperty()
  scrapedAt!: string;

  @ApiProperty()
  used!: boolean;
}

class ValidateTransactionDataDto {
  @ApiProperty()
  referencia!: string;

  @ApiProperty()
  monto!: number;

  @ApiProperty({ nullable: true, type: String })
  tipo_movimieto!: string | null;

  @ApiProperty({ nullable: true, type: String })
  descripcion!: string | null;

  @ApiProperty()
  fecha!: string;

  @ApiProperty()
  used!: boolean;
}

export class ValidateTransactionResponseDto {
  @ApiProperty()
  success!: boolean;

  @ApiProperty({ type: ValidateTransactionDataDto })
  data!: ValidateTransactionDataDto;
}
