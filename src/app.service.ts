import { Injectable } from '@nestjs/common';
import { SupabaseService } from './database/supabase.service';

@Injectable()
export class AppService {
  constructor(private readonly supabase: SupabaseService) {}

  getInfo() {
    return { message: 'Bank Automation API', version: '1.0.0' };
  }

  async getHealth() {
    const healthy = await this.supabase.ping();
    return { status: healthy ? 'healthy' : 'unhealthy', database: healthy ? 'connected' : 'unreachable' };
  }
}
