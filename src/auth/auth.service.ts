import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { hashPassword, verifyPassword } from '../common/crypto/password.util';
import {
  buildTotpUri,
  generateTotpSecret,
  verifyTotpCode,
} from '../common/crypto/totp.util';
import { User, UserStats } from '../modules/users/entities';
import { UserRole, UserStatus } from '../modules/users/enums/user.enums';
import { UsersService } from '../modules/users/users.service';
import { OtpPurpose } from './enums/otp-purpose.enum';
import {
  ForgotPasswordDto,
  OtpLoginDto,
  ResetPasswordDto,
  SendOtpDto,
  Verify2faDto,
  VerifyPhoneOtpDto,
} from './dto/auth.dto';
import { JwtPayload } from './interfaces/jwt-payload.interface';
import { AuthRedisService } from './services/auth-redis.service';

const BLOCKED_LOGIN_STATUSES: ReadonlySet<UserStatus> = new Set([
  UserStatus.SUSPENDED,
  UserStatus.REJECTED,
  UserStatus.INACTIVE,
]);

@Injectable()
export class AuthService {
  private readonly accessSecret =
    process.env.JWT_ACCESS_SECRET || 'ras_el_bar_jwt_access_secret_dev';
  private readonly refreshSecret =
    process.env.JWT_REFRESH_SECRET || 'ras_el_bar_jwt_refresh_secret_dev';

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly authRedis: AuthRedisService,
    private readonly dataSource: DataSource,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  /**
   * 1. Validates user email/phone and password (called by Passport LocalStrategy).
   * - Uses addSelect('user.password_hash') via findByEmailOrPhoneForAuth.
   * - Google-only accounts (password_hash === null) return null -> same generic 401.
   * - Supports Argon2id + transparent rehash-on-login for legacy bcrypt hashes.
   * - Rejects suspended / rejected / inactive users and revokes their refresh tokens.
   */
  async validateUserByPassword(
    identifier: string,
    password: string,
  ): Promise<User | null> {
    const user = await this.usersService.findByEmailOrPhoneForAuth(identifier);
    if (!user || !user.password_hash) {
      return null;
    }

    const { valid, needsRehash } = await verifyPassword(
      password,
      user.password_hash,
    );
    if (!valid) {
      return null;
    }

    await this.assertAccountCanLogin(user);

    if (needsRehash) {
      const upgradedHash = await hashPassword(password);
      await this.userRepo.update(user.id, { password_hash: upgradedHash });
    }

    return user;
  }

  /**
   * 2. Completes Password Login:
   * - If 2FA is enabled, issues a 10m temp_token (TOTP if configured, else SMS OTP).
   * - Otherwise issues Access (15m) + Refresh (7d default / 30d remember_me) tokens.
   */
  async loginWithPassword(user: User, rememberMe = false) {
    await this.assertAccountCanLogin(user);

    if (user.two_factor_enabled) {
      let devOtp: string | undefined;
      if (!user.two_factor_secret_enc && user.phone) {
        devOtp = await this.generateAndStoreOtp(
          user.phone,
          OtpPurpose.TWO_FACTOR,
        );
      }

      const tempPayload: JwtPayload = {
        sub: user.id,
        email: user.email,
        phone: user.phone,
        role: user.role,
        status: user.status,
        token_type: '2fa_temp',
      };
      const temp_token = await this.jwtService.signAsync(tempPayload, {
        secret: this.accessSecret,
        expiresIn: '10m',
      });

      return {
        requires_2fa: true,
        method: user.two_factor_secret_enc ? 'totp' : 'sms_otp',
        message: user.two_factor_secret_enc
          ? 'Please enter the 6-digit code from your authenticator app'
          : 'A two-factor verification code has been sent to your registered phone number',
        temp_token,
        ...(devOtp && process.env.NODE_ENV !== 'production'
          ? { dev_otp: devOtp }
          : {}),
      };
    }

    return this.issueTokensForUser(user, rememberMe);
  }

  /**
   * 2b. TOTP 2FA Setup (Owner / Admin only).
   * Stores the secret encrypted in `users.two_factor_secret_enc` (BYTEA).
   * Secret is returned only inside the one-time setup URI and never logged or returned again.
   */
  async setupTotp2fa(userId: string): Promise<{ otpauth_uri: string }> {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');
    if (user.role !== UserRole.OWNER && user.role !== UserRole.ADMIN) {
      throw new ForbiddenException('TOTP 2FA is only available for owners and admins');
    }

    const secret = generateTotpSecret();
    user.two_factor_secret_enc = secret;
    await this.userRepo.save(user);

    return {
      otpauth_uri: buildTotpUri(secret, user.email),
    };
  }

  /**
   * 2c. Confirm & Enable TOTP 2FA by verifying a live 6-digit code.
   */
  async enableTotp2fa(
    userId: string,
    totpCode: string,
  ): Promise<{ two_factor_enabled: true }> {
    const user = await this.userRepo
      .createQueryBuilder('u')
      .addSelect('u.two_factor_secret_enc')
      .where('u.id = :id', { id: userId })
      .getOne();

    if (!user || !user.two_factor_secret_enc) {
      throw new BadRequestException(
        'TOTP setup has not been initiated for this account',
      );
    }

    if (!verifyTotpCode(user.two_factor_secret_enc, totpCode)) {
      throw new BadRequestException('Invalid TOTP verification code');
    }

    await this.userRepo.update(user.id, { two_factor_enabled: true });
    return { two_factor_enabled: true };
  }

  /**
   * 3. Verifies 2FA Code (TOTP or SMS OTP) & Issues Final Tokens
   */
  async verify2faAndLogin(dto: Verify2faDto) {
    let payload: JwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(dto.temp_token, {
        secret: this.accessSecret,
      });
    } catch {
      throw new UnauthorizedException(
        'The two-factor verification session has expired, please log in again',
      );
    }

    if (payload.token_type !== '2fa_temp') {
      throw new UnauthorizedException('Invalid 2FA temporary token');
    }

    const user = await this.userRepo
      .createQueryBuilder('u')
      .addSelect('u.two_factor_secret_enc')
      .where('u.id = :id', { id: payload.sub })
      .getOne();
    if (!user) throw new UnauthorizedException('User not found');

    await this.assertAccountCanLogin(user);

    if (user.two_factor_secret_enc) {
      if (!verifyTotpCode(user.two_factor_secret_enc, dto.otp_code)) {
        throw new BadRequestException('The 2FA verification code is incorrect');
      }
    } else if (user.phone) {
      await this.verifyStoredOtp(
        user.phone,
        OtpPurpose.TWO_FACTOR,
        dto.otp_code,
      );
    } else {
      throw new BadRequestException('No 2FA method configured');
    }

    return this.issueTokensForUser(user, dto.remember_me ?? false);
  }

  /**
   * 4. Sends a 6-digit OTP to an Egyptian mobile number (SRS AUTH-03)
   */
  async sendPhoneOtp(dto: SendOtpDto) {
    const cleanPhone = dto.phone.replace(/\s+/g, '');
    const devOtp = await this.generateAndStoreOtp(cleanPhone, dto.purpose);

    return {
      sent: true,
      phone: cleanPhone,
      purpose: dto.purpose,
      expires_in_seconds: 300,
      ...(process.env.NODE_ENV !== 'production' ? { dev_otp: devOtp } : {}),
    };
  }

  /**
   * 5. Verifies Phone Number during Owner Registration Step 1
   */
  async verifyPhoneOwnership(dto: VerifyPhoneOtpDto) {
    const cleanPhone = dto.phone.replace(/\s+/g, '');
    await this.verifyStoredOtp(cleanPhone, OtpPurpose.PHONE_VERIFY, dto.otp_code);

    await this.userRepo.update(
      { phone: cleanPhone },
      { is_phone_verified: true },
    );

    return {
      verified: true,
      phone: cleanPhone,
    };
  }

  /**
   * 6. Passwordless Phone + OTP Login / Auto-Registration for Clients
   */
  async loginOrRegisterWithPhoneOtp(dto: OtpLoginDto) {
    const cleanPhone = dto.phone.replace(/\s+/g, '');
    await this.verifyStoredOtp(cleanPhone, OtpPurpose.LOGIN, dto.otp_code);

    let user = await this.userRepo.findOne({ where: { phone: cleanPhone } });

    if (!user) {
      const randomPassHash = await hashPassword(
        crypto.randomBytes(16).toString('hex'),
      );
      user = await this.dataSource.transaction(async (manager) => {
        const created = manager.create(User, {
          role: UserRole.CLIENT,
          status: UserStatus.ACTIVE,
          first_name: dto.first_name?.trim() || 'Client',
          last_name: dto.last_name?.trim() || 'Bookstay',
          email: `${cleanPhone}@client.raselbar.eg`,
          phone: cleanPhone,
          is_phone_verified: true,
          password_hash: randomPassHash,
          terms_accepted_at: new Date(),
        });
        const saved = await manager.save(User, created);
        await manager.save(
          UserStats,
          manager.create(UserStats, { user_id: saved.id }),
        );
        return saved;
      });
    } else {
      await this.assertAccountCanLogin(user);
      if (!user.is_phone_verified) {
        user.is_phone_verified = true;
        await this.userRepo.save(user);
      }
    }

    return this.issueTokensForUser(user, dto.remember_me ?? false);
  }

  /**
   * 7. Google OAuth 2.0 Login / Registration (SRS AUTH-02).
   * - Links by `google_id`.
   * - If the email already exists as a password account without this `google_id`,
   *   refuses silent auto-merge (requires explicit proof / password login).
   * - New Google-only accounts have `password_hash: null` and `phone: null`.
   */
  async handleGoogleLogin(googleUser: {
    google_id: string;
    email: string;
    first_name: string;
    last_name: string;
  }) {
    const cleanEmail = googleUser.email.trim().toLowerCase();

    let user = await this.userRepo.findOne({
      where: { google_id: googleUser.google_id },
    });

    if (!user) {
      const existingByEmail = await this.userRepo.findOne({
        where: { email: cleanEmail },
      });

      if (existingByEmail) {
        // Do NOT silently auto-merge Google login onto an existing password account
        throw new ConflictException(
          'An account with this email already exists. Please sign in with your password to link Google.',
        );
      }

      user = await this.dataSource.transaction(async (manager) => {
        const created = manager.create(User, {
          role: UserRole.CLIENT,
          status: UserStatus.ACTIVE,
          google_id: googleUser.google_id,
          email: cleanEmail,
          first_name: googleUser.first_name.trim(),
          last_name: googleUser.last_name.trim(),
          phone: null,
          password_hash: null,
          terms_accepted_at: new Date(),
        });
        const saved = await manager.save(User, created);
        await manager.save(
          UserStats,
          manager.create(UserStats, { user_id: saved.id }),
        );
        return saved;
      });
    }

    await this.assertAccountCanLogin(user);

    return this.issueTokensForUser(user, false);
  }

  /**
   * 8. Rotates Refresh Token & Issues New Access + Refresh Tokens (SRS AUTH-04).
   * - Stored server-side in Redis only as SHA-256 hash.
   * - Reuse detection: if an already-used token is replayed, revokes the ENTIRE family.
   */
  async refreshTokens(userId: string, rawRefreshToken: string) {
    const tokenHash = this.hashToken(rawRefreshToken);
    const stored = await this.authRedis.getRefreshToken(tokenHash);

    if (!stored || stored.userId !== userId) {
      throw new UnauthorizedException(
        'Invalid, expired, or revoked refresh token',
      );
    }

    if (stored.status === 'used') {
      // Reuse detected — revoke the entire token family immediately!
      await this.authRedis.revokeFamily(stored.userId, stored.familyId);
      throw new UnauthorizedException(
        'Refresh token reuse detected; session family has been revoked',
      );
    }

    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) {
      await this.authRedis.revokeAllForUser(userId);
      throw new UnauthorizedException('User account no longer exists');
    }

    await this.assertAccountCanLogin(user);

    // Mark current token as used (keep in Redis until TTL for reuse detection)
    await this.authRedis.markRefreshTokenUsed(tokenHash);

    return this.issueTokensForUser(user, stored.rememberMe, stored.familyId);
  }

  /**
   * 9. Logs out current session (revokes token family) or all sessions
   */
  async logout(userId: string, rawRefreshToken?: string) {
    if (rawRefreshToken) {
      const tokenHash = this.hashToken(rawRefreshToken);
      const stored = await this.authRedis.getRefreshToken(tokenHash);
      if (stored && stored.userId === userId) {
        await this.authRedis.revokeFamily(userId, stored.familyId);
      }
    } else {
      await this.authRedis.revokeAllForUser(userId);
    }
    return { logged_out: true };
  }

  /**
   * 10. Password Reset Flow (SRS AUTH-08)
   */
  async initiateForgotPassword(dto: ForgotPasswordDto) {
    const user = await this.usersService.findByEmailOrPhoneForAuth(
      dto.identifier,
    );
    if (!user || !user.phone) {
      throw new NotFoundException(
        'No account is registered with this email or phone number',
      );
    }

    const devOtp = await this.generateAndStoreOtp(
      user.phone,
      OtpPurpose.PASSWORD_RESET,
    );

    return {
      sent: true,
      target_phone_masked:
        user.phone.slice(0, 3) + 'XXXXX' + user.phone.slice(-3),
      expires_in_seconds: 300,
      ...(process.env.NODE_ENV !== 'production' ? { dev_otp: devOtp } : {}),
    };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const user = await this.usersService.findByEmailOrPhoneForAuth(
      dto.identifier,
    );
    if (!user || !user.phone) {
      throw new NotFoundException('User account not found');
    }

    await this.verifyStoredOtp(
      user.phone,
      OtpPurpose.PASSWORD_RESET,
      dto.otp_code,
    );

    const password_hash = await hashPassword(dto.new_password);
    await this.userRepo.update(user.id, { password_hash });

    // Revoke all existing refresh tokens on password change
    await this.authRedis.revokeAllForUser(user.id);

    return { password_updated: true };
  }

  // --------------------------------------------------------------------------
  // PRIVATE HELPERS
  // --------------------------------------------------------------------------

  private async assertAccountCanLogin(user: User): Promise<void> {
    if (user.deleted_at || BLOCKED_LOGIN_STATUSES.has(user.status)) {
      await this.authRedis.revokeAllForUser(user.id);
      throw new ForbiddenException(
        'Your account is not permitted to sign in. Please contact support.',
      );
    }
  }

  private async issueTokensForUser(
    user: User,
    rememberMe: boolean,
    existingFamilyId?: string,
  ) {
    const familyId = existingFamilyId || crypto.randomUUID();
    const accessPayload: JwtPayload = {
      sub: user.id,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.status,
      token_type: 'access',
    };

    const refreshPayload: JwtPayload = {
      ...accessPayload,
      token_type: 'refresh',
      family_id: familyId,
    };

    const refreshTtlDays = rememberMe ? 30 : 7;
    const refreshTtlSeconds = refreshTtlDays * 24 * 60 * 60;

    const [access_token, refresh_token] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: this.accessSecret,
        expiresIn: '15m',
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: this.refreshSecret,
        expiresIn: `${refreshTtlDays}d`,
        jwtid: crypto.randomUUID(),
      }),
    ]);

    const tokenHash = this.hashToken(refresh_token);

    await Promise.all([
      this.authRedis.storeRefreshToken(
        tokenHash,
        {
          userId: user.id,
          familyId,
          status: 'active',
          rememberMe,
        },
        refreshTtlSeconds,
      ),
      this.userRepo.update(user.id, { last_login_at: new Date() }),
    ]);

    return {
      requires_2fa: false,
      access_token,
      refresh_token,
      expires_in: 900, // 15 minutes
      remember_me_days: refreshTtlDays,
      user: {
        id: user.id,
        first_name: user.first_name,
        last_name: user.last_name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        status: user.status,
        badge: user.badge,
      },
    };
  }

  private async generateAndStoreOtp(
    target: string,
    purpose: OtpPurpose,
  ): Promise<string> {
    const cleanTarget = target.trim();
    const rawOtp = String(crypto.randomInt(100000, 999999));
    const otpHash = await hashPassword(rawOtp);
    await this.authRedis.storeOtp(purpose, cleanTarget, otpHash, 300);
    return rawOtp;
  }

  private async verifyStoredOtp(
    target: string,
    purpose: OtpPurpose,
    otpCode: string,
  ): Promise<void> {
    const cleanTarget = target.trim();
    const record = await this.authRedis.getOtp(purpose, cleanTarget);

    if (!record) {
      throw new BadRequestException(
        'The verification code is invalid or has expired, please request a new code',
      );
    }

    if (record.attempts >= 5) {
      await this.authRedis.deleteOtp(purpose, cleanTarget);
      throw new BadRequestException(
        'The maximum number of code attempts has been exceeded, please request a new code',
      );
    }

    const { valid } = await verifyPassword(otpCode.trim(), record.hash);
    if (!valid) {
      await this.authRedis.incrementOtpAttempts(purpose, cleanTarget);
      throw new BadRequestException('The verification code is incorrect');
    }

    await this.authRedis.deleteOtp(purpose, cleanTarget);
  }

  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }
}
