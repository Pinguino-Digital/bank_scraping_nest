import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { UsersRepository } from './users.repository';
import { UsersSupabaseRepository } from './users.supabase.repository';
import { PasswordService } from './password.service';

@Module({
  controllers: [UsersController],
  providers: [
    UsersService,
    PasswordService,
    { provide: UsersRepository, useClass: UsersSupabaseRepository },
  ],
  // Exported so AuthModule/AuthGuard can look up users by token hash.
  exports: [UsersService, UsersRepository],
})
export class UsersModule {}
