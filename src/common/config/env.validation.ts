import {
  IsBooleanString,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  validateSync,
} from 'class-validator';
import { plainToInstance } from 'class-transformer';

/**
 * Fails fast at boot if required configuration is missing, instead of
 * surfacing a confusing runtime error the first time a route touches it.
 */
class EnvironmentVariables {
  @IsOptional()
  @IsNumberString()
  PORT?: string;

  @IsString()
  @IsNotEmpty()
  SUPABASE_URL!: string;

  @IsString()
  @IsNotEmpty()
  SUPABASE_SERVICE_ROLE_KEY!: string;

  @IsString()
  @IsNotEmpty()
  TOKEN_ADMIN!: string;

  @IsString()
  @IsNotEmpty()
  ADMIN_EMAIL!: string;

  @IsString()
  @IsNotEmpty()
  ADMIN_PASSWORD!: string;

  @IsString()
  @IsNotEmpty()
  ENC_KEY!: string;

  @IsOptional()
  @IsString()
  BROWSER_WS_ENDPOINT?: string;

  @IsOptional()
  @IsString()
  BROWSER_TOKEN?: string;

  @IsOptional()
  @IsBooleanString()
  HEADLESS_MODE?: string;

  @IsOptional()
  @IsBooleanString()
  SCHEDULER_ENABLED?: string;

  @IsOptional()
  @IsNumberString()
  SCHEDULER_INTERVAL_SECONDS?: string;

  @IsOptional()
  @IsNumberString()
  SUPABASE_FETCH_TIMEOUT_MS?: string;

  @IsOptional()
  @IsNumberString()
  SUPABASE_FETCH_MAX_RETRIES?: string;

  @IsOptional()
  @IsBooleanString()
  SUPABASE_WATCHDOG_ENABLED?: string;

  @IsOptional()
  @IsNumberString()
  SUPABASE_WATCHDOG_THRESHOLD?: string;
}

export function validateEnv(config: Record<string, unknown>) {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(validated, { skipMissingProperties: false });

  if (errors.length > 0) {
    const messages = errors
      .map((e) => Object.values(e.constraints ?? {}).join(', '))
      .join('; ');
    throw new Error(`Invalid environment configuration: ${messages}`);
  }

  return validated;
}
