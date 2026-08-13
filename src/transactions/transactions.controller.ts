import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { TransactionsService } from './transactions.service';
import { ListTransactionsDto } from './dto/list-transactions.dto';
import { ValidateTransactionDto } from './dto/validate-transaction.dto';
import { TransactionResponseDto, ValidateTransactionResponseDto } from './dto/transaction-response.dto';

@ApiTags('transactions')
@ApiBearerAuth('bearer')
@Controller('transaction')
export class TransactionsController {
  constructor(private readonly transactionsService: TransactionsService) {}

  @ApiOperation({ summary: 'List stored transactions, optionally filtered by account/reference.' })
  @ApiOkResponse({ type: TransactionResponseDto, isArray: true })
  @Get()
  list(@Query() dto: ListTransactionsDto) {
    return this.transactionsService.list(dto);
  }

  @ApiOperation({
    summary: 'Look up a transaction by reference/date; scrapes the bank on a miss.',
  })
  @ApiOkResponse({ type: ValidateTransactionResponseDto })
  @ApiResponse({
    status: 409,
    description:
      "Transaction exists but is already used (reason: 'already_used'). The `used` " +
      'flag is global, so a bank transaction can only be consumed once across all projects.',
  })
  @ApiResponse({
    status: 429,
    description: 'This account was scraped less than 60s ago — retry after the cooldown.',
  })
  @Get('validate')
  validate(@Query() dto: ValidateTransactionDto) {
    return this.transactionsService.validate(dto);
  }
}
