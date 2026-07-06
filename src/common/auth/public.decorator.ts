import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/**
 * Marks a route as not requiring the Bearer token guard.
 * Used on the root info endpoint and /health.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
