// Path: src/auth/strategies/google.strategy.ts
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Profile, Strategy, VerifyCallback } from 'passport-google-oauth20';

/**
 * Passport Google OAuth 2.0 Strategy
 * Powers the "Continue with Google" button on the Client Auth screen (01ab0f16.png)
 */
@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  constructor() {
    super({
      clientID: process.env.GOOGLE_CLIENT_ID || 'google-client-id-placeholder',
      clientSecret:
        process.env.GOOGLE_CLIENT_SECRET || 'google-client-secret-placeholder',
      callbackURL:
        process.env.GOOGLE_CALLBACK_URL ||
        'http://localhost:3000/api/v1/auth/google/callback',
      scope: ['email', 'profile'],
    });
  }

  async validate(
    accessToken: string,
    refreshToken: string,
    profile: Profile,
    done: VerifyCallback,
  ): Promise<any> {
    const email = profile.emails?.[0]?.value || '';
    const firstName = profile.name?.givenName || profile.displayName || 'User';
    const lastName = profile.name?.familyName || 'Google';

    const googleUser = {
      google_id: profile.id,
      email,
      first_name: firstName,
      last_name: lastName,
    };

    done(null, googleUser);
  }
}