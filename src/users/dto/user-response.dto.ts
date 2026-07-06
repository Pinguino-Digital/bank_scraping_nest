import { ApiProperty } from '@nestjs/swagger';

/** Swagger response shape for users — password/token hashes are never returned. */
export class UserResponseDto {
  @ApiProperty()
  id!: number;

  @ApiProperty()
  username!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  admin!: boolean;

  @ApiProperty()
  active!: boolean;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty({ nullable: true, type: String })
  lastLogin!: string | null;
}
