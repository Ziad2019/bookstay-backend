import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { Request } from 'express';
import { JwtPayload } from '../interfaces/jwt-payload.interface';

/**
 * Passport JWT Refresh Strategy
 * Extracts the refresh token from HttpOnly cookie ('refresh_token'),
 * request body ('refresh_token'), or Authorization Bearer header.
 */
@Injectable()
export class JwtRefreshStrategy extends PassportStrategy(
  Strategy,
  'jwt-refresh',
) {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (req: Request) => (req?.cookies?.refresh_token as string) || null,
        (req: Request) => req?.body?.refresh_token || null,
        ExtractJwt.fromAuthHeaderAsBearerToken(),
      ]),
      ignoreExpiration: false,
      secretOrKey:
        process.env.JWT_REFRESH_SECRET || 'ras_el_bar_jwt_refresh_secret_dev',
      passReqToCallback: true,
    });
  }

  async validate(req: Request, payload: JwtPayload) {
    if (payload.token_type !== 'refresh') {
      throw new UnauthorizedException('Invalid refresh token payload');
    }

    const authHeader = req.get('Authorization');
    const rawRefreshToken =
      (req.cookies?.refresh_token as string | undefined) ||
      req.body?.refresh_token ||
      (authHeader ? authHeader.replace(/^Bearer\s+/i, '').trim() : null);

    if (!rawRefreshToken) {
      throw new UnauthorizedException('Refresh token is missing');
    }

    return {
      ...payload,
      rawRefreshToken,
    };
  }
}
