import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AppService } from './app.service';
import { Public } from './common/auth/public.decorator';

@ApiTags('meta')
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @ApiOperation({ summary: 'Service info. No auth required.' })
  @Public()
  @Get()
  getInfo() {
    return this.appService.getInfo();
  }

  @ApiOperation({ summary: 'Health check — pings Supabase. No auth required.' })
  @Public()
  @Get('health')
  getHealth() {
    return this.appService.getHealth();
  }
}
