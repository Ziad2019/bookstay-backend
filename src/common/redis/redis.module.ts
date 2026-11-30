import { Global, Module } from '@nestjs/common';
import { RateLimitGuard } from '../../auth/guards/rate-limit.guard';
import { AuthRedisService } from '../../auth/services/auth-redis.service';

@Global()
@Module({
  providers: [AuthRedisService, RateLimitGuard],
  exports: [AuthRedisService, RateLimitGuard],
})
export class AuthRedisGlobalModule {}
