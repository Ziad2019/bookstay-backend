import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthRedisService } from '../services/auth-redis.service';

export const RATE_LIMIT_KEY = 'rate_limit_config';

export interface RateLimitConfig {
  limit: number;
  windowSeconds: number;
  keyPrefix?: string;
}

export const RateLimit = (
  limit: number,
  windowSeconds: number,
  keyPrefix?: string,
) => SetMetadata(RATE_LIMIT_KEY, { limit, windowSeconds, keyPrefix });

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authRedis: AuthRedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const config = this.reflector.getAllAndOverride<RateLimitConfig>(
      RATE_LIMIT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!config) return true;

    const req = context.switchToHttp().getRequest();
    const ip =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.ip ||
      'unknown';
    const prefix = config.keyPrefix || `${req.method}:${req.route?.path ?? req.url}`;
    const bucketKey = `${prefix}:${ip}`;

    const { allowed } = await this.authRedis.checkRateLimit(
      bucketKey,
      config.limit,
      config.windowSeconds,
    );

    if (!allowed) {
      throw new HttpException(
        'Too many requests. Please wait before trying again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }
}
