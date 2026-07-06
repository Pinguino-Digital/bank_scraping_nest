import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AccountsService } from './accounts.service';
import { CreateAccountDto } from './dto/create-account.dto';
import { AccountResponseDto, CreateAccountResponseDto } from './dto/account-response.dto';

@ApiTags('accounts')
@ApiBearerAuth('bearer')
@Controller('account')
export class AccountsController {
  constructor(private readonly accountsService: AccountsService) {}

  @ApiOperation({ summary: 'List all stored bank accounts (credentials never returned).' })
  @ApiOkResponse({ type: AccountResponseDto, isArray: true })
  @Get()
  findAll() {
    return this.accountsService.findAll();
  }

  @ApiOperation({ summary: 'Register a new bank account with encrypted credentials.' })
  @ApiOkResponse({ type: CreateAccountResponseDto })
  @Post()
  create(@Body() dto: CreateAccountDto) {
    return this.accountsService.create(dto);
  }
}
