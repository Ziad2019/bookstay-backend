import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../../modules/users/entities/user.entity';
import { UserStatus } from '../../modules/users/enums/user.enums';
import {
  AuthenticatedUser,
  JwtPayload,
} from '../interfaces/jwt-payload.interface';
import { AuthRedisService } from '../services/auth-redis.service';

const BLOCKED_STATUSES: ReadonlySet<UserStatus> = new Set([
  UserStatus.SUSPENDED,
  UserStatus.REJECTED,
  UserStatus.INACTIVE,
]);

/**
 * Passport JWT Strategy
 * Validates Bearer access tokens and re-checks DB account status & soft-delete state.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly authRedis: AuthRedisService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey:
        process.env.JWT_ACCESS_SECRET || 'ras_el_bar_jwt_access_secret_dev',
    });
  }

  async validate(payload: JwtPayload): Promise<AuthenticatedUser> {
    if (payload.token_type !== 'access') {
      throw new UnauthorizedException('Invalid token type for API access');
    }

    const user = await this.userRepo.findOne({ where: { id: payload.sub } });
    if (!user || user.deleted_at) {
      await this.authRedis.revokeAllForUser(payload.sub);
      throw new UnauthorizedException('User account no longer exists');
    }

    if (BLOCKED_STATUSES.has(user.status)) {
      await this.authRedis.revokeAllForUser(user.id);
      throw new ForbiddenException(
        'Your account is not active. Please contact support.',
      );
    }

    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      first_name: user.first_name,
      last_name: user.last_name,
    };
  }
}
