import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'crypto';
import { IS_PUBLIC_KEY } from './public.decorator';
import { UsersRepository } from '../../users/users.repository';

/**
 * Port of the FastAPI `verify_token` dependency: validates
 * `Authorization: Bearer <token>` against a stored user.
 *
 * Unlike the original, the token is never compared or stored in plaintext —
 * we hash it with sha256 and look up `token_hash`, so a DB leak doesn't hand
 * out working bearer tokens.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly usersRepository: UsersRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const token = this.extractToken(request.headers?.authorization);
    if (!token) {
      throw new UnauthorizedException('Missing bearer token');
    }

    const tokenHash = createHash('sha256').update(token).digest('hex');
    const user = await this.usersRepository.findByTokenHash(tokenHash);

    if (!user || !user.active) {
      throw new UnauthorizedException('Invalid or inactive token');
    }

    request.user = user;
    return true;
  }

  private extractToken(authorizationHeader?: string): string | null {
    if (!authorizationHeader) return null;
    const [scheme, token] = authorizationHeader.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
    return token;
  }
}
