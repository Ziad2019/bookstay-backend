// Path: src/auth/strategies/local.strategy.ts
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-local';
import { AuthService } from '../auth.service';
import { User } from '../../modules/users/entities/user.entity';

/**
 * Passport Local Strategy
 * Validates email or Egyptian mobile phone ('identifier') + 'password'
 */
@Injectable()
export class LocalStrategy extends PassportStrategy(Strategy, 'local') {
  constructor(private readonly authService: AuthService) {
    super({
      usernameField: 'identifier', // Accepts either email or phone number
      passwordField: 'password',
    });
  }

  async validate(identifier: string, password: string): Promise<User> {
    const user = await this.authService.validateUserByPassword(
      identifier,
      password,
    );
    if (!user) {
      throw new UnauthorizedException(
        'Invalid login credentials (incorrect email/phone or password)',
      );
    }
    return user;
  }
}