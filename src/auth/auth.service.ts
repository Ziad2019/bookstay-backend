// Path: src/auth/auth.service.ts
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { User } from '../modules/users/entities/user.entity';
import { UserRole, UserStatus } from '../modules/users/enums/user.enums';
import { UsersService } from '../modules/users/users.service';
import {
  OtpPurpose,
  OtpVerification,
} from './entities/otp-verification.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import {
  ForgotPasswordDto,
  OtpLoginDto,
  ResetPasswordDto,
  SendOtpDto,
  Verify2faDto,
  VerifyPhoneOtpDto,
} from './dto/auth.dto';
import { JwtPayload } from './interfaces/jwt-payload.interface';

@Injectable()
export class AuthService {
  private readonly accessSecret =
    process.env.JWT_ACCESS_SECRET || 'ras_el_bar_jwt_access_secret_dev';
  private readonly refreshSecret =
    process.env.JWT_REFRESH_SECRET || 'ras_el_bar_jwt_refresh_secret_dev';

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(OtpVerification)
    private readonly otpRepo: Repository<OtpVerification>,
    @InjectRepository(RefreshToken)
    private readonly refreshTokenRepo: Repository<RefreshToken>,
  ) {}

  /**
   * 1. Validates user email/phone and password (called by Passport LocalStrategy)
   */
  async validateUserByPassword(
    identifier: string,
    password: string,
  ): Promise<User | null> {
    const user =
      await this.usersService.findByEmailOrPhoneForAuth(identifier);
    if (!user || !user.password_hash) {
      return null;
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return null;
    }

    if (user.status === UserStatus.SUSPENDED) {
      throw new ForbiddenException(
        'Your account has been temporarily suspended. Please contact support.',
      );
    }

    return user;
  }

  /**
   * 2. Completes Password Login:
   *    - If 2FA is enabled on the account (Owner/Admin UI), sends a 6-digit OTP
   *      and returns { requires_2fa: true, temp_token }.
   *    - Otherwise issues Access + Refresh tokens (7d default, or 30d if remember_me=true).
   */
  async loginWithPassword(
    user: User,
    rememberMe = false,
    ipAddress?: string,
    userAgent?: string,
  ) {
    if (user.two_factor_enabled) {
      const devOtp = await this.generateAndStoreOtp(
        user.phone,
        OtpPurpose.TWO_FACTOR,
      );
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
        message: 'A two-factor verification code has been sent to your registered phone number',
        temp_token,
        ...(process.env.NODE_ENV !== 'production' ? { dev_otp: devOtp } : {}),
      };
    }

    return this.issueTokensForUser(user, rememberMe, ipAddress, userAgent);
  }

  /**
   * 3. Verifies 2FA OTP Code & Issues Final Tokens (Owner Login UI: Auth-Profile.png)
   */
  async verify2faAndLogin(
    dto: Verify2faDto,
    ipAddress?: string,
    userAgent?: string,
  ) {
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

    const user = await this.userRepo.findOne({ where: { id: payload.sub } });
    if (!user) throw new UnauthorizedException('User not found');

    await this.verifyStoredOtp(
      user.phone,
      OtpPurpose.TWO_FACTOR,
      dto.otp_code,
    );

    return this.issueTokensForUser(
      user,
      dto.remember_me ?? false,
      ipAddress,
      userAgent,
    );
  }

  /**
   * 4. Sends a 6-digit OTP to an Egyptian mobile number (SRS AUTH-03)
   *    Used in Client OTP Login (01ab0f16.png) and Owner Registration Step 1 (canvas-artifact (4).png)
   */
  async sendPhoneOtp(dto: SendOtpDto) {
    const devOtp = await this.generateAndStoreOtp(dto.phone, dto.purpose);

    // Note: Integrate Msegat / Vodafone SMS gateway here in production
    return {
      sent: true,
      phone: dto.phone,
      purpose: dto.purpose,
      expires_in_seconds: 300,
      ...(process.env.NODE_ENV !== 'production' ? { dev_otp: devOtp } : {}),
    };
  }

  /**
   * 5. Verifies Phone Number during Owner Registration Step 1 ("Send code")
   */
  async verifyPhoneOwnership(dto: VerifyPhoneOtpDto) {
    await this.verifyStoredOtp(
      dto.phone,
      OtpPurpose.PHONE_VERIFY,
      dto.otp_code,
    );

    await this.userRepo.update(
      { phone: dto.phone.trim() },
      { is_phone_verified: true },
    );

    return {
      verified: true,
      phone: dto.phone,
    };
  }

  /**
   * 6. Passwordless Phone + OTP Login / In-Flow Guest Registration for Clients
   *    (Matches Client Auth Screen 01ab0f16.png: "Phone number -> Send verification code")
   */
  async loginOrRegisterWithPhoneOtp(
    dto: OtpLoginDto,
    ipAddress?: string,
    userAgent?: string,
  ) {
    await this.verifyStoredOtp(dto.phone, OtpPurpose.LOGIN, dto.otp_code);

    let user = await this.userRepo.findOne({
      where: { phone: dto.phone.trim() },
    });

    if (!user) {
      // Auto-provision Client account if logging in via OTP for the first time (SRS CLI-05)
      const randomPassHash = await bcrypt.hash(
        crypto.randomBytes(16).toString('hex'),
        12,
      );
      user = this.userRepo.create({
        role: UserRole.CLIENT,
        status: UserStatus.ACTIVE,
        first_name: dto.first_name?.trim() || 'Client',
        last_name: dto.last_name?.trim() || 'Ras El Bar',
        email: `${dto.phone.trim()}@client.raselbar.eg`,
        phone: dto.phone.trim(),
        is_phone_verified: true,
        password_hash: randomPassHash,
        terms_accepted_at: new Date(),
      });
      user = await this.userRepo.save(user);
    } else {
      if (user.status === UserStatus.SUSPENDED) {
        throw new ForbiddenException('Your account has been temporarily suspended.');
      }
      if (!user.is_phone_verified) {
        user.is_phone_verified = true;
        await this.userRepo.save(user);
      }
    }

    return this.issueTokensForUser(
      user,
      dto.remember_me ?? false,
      ipAddress,
      userAgent,
    );
  }

  /**
   * 7. Google OAuth 2.0 Login / Registration (SRS AUTH-02)
   */
  async handleGoogleLogin(
    googleUser: {
      google_id: string;
      email: string;
      first_name: string;
      last_name: string;
    },
    ipAddress?: string,
    userAgent?: string,
  ) {
    let user = await this.userRepo.findOne({
      where: [
        { google_id: googleUser.google_id },
        { email: googleUser.email.toLowerCase().trim() },
      ],
    });

    if (!user) {
      const randomPassHash = await bcrypt.hash(
        crypto.randomBytes(16).toString('hex'),
        12,
      );
      // Generate placeholder unique phone tag until client links phone at checkout
      const syntheticPhone = `G${Date.now().toString().slice(-10)}`;
      user = this.userRepo.create({
        role: UserRole.CLIENT,
        status: UserStatus.ACTIVE,
        google_id: googleUser.google_id,
        email: googleUser.email.toLowerCase().trim(),
        first_name: googleUser.first_name,
        last_name: googleUser.last_name,
        phone: syntheticPhone,
        password_hash: randomPassHash,
        terms_accepted_at: new Date(),
      });
      user = await this.userRepo.save(user);
    } else if (!user.google_id) {
      user.google_id = googleUser.google_id;
      await this.userRepo.save(user);
    }

    if (user.status === UserStatus.SUSPENDED) {
      throw new ForbiddenException('Your account has been temporarily suspended.');
    }

    return this.issueTokensForUser(user, true, ipAddress, userAgent);
  }

  /**
   * 8. Rotates Refresh Token & Issues New Access + Refresh Tokens (SRS AUTH-04)
   */
  async refreshTokens(
    userId: string,
    rawRefreshToken: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const tokenHash = this.hashToken(rawRefreshToken);
    const storedToken = await this.refreshTokenRepo.findOne({
      where: { user_id: userId, token_hash: tokenHash },
      relations: { user: true },
    });

    if (
      !storedToken ||
      storedToken.is_revoked ||
      storedToken.expires_at < new Date()
    ) {
      throw new UnauthorizedException(
        'Invalid, expired, or revoked refresh token',
      );
    }

    // Revoke old refresh token (Token Rotation)
    storedToken.is_revoked = true;
    await this.refreshTokenRepo.save(storedToken);

    return this.issueTokensForUser(
      storedToken.user,
      storedToken.remember_me,
      ipAddress,
      userAgent,
    );
  }

  /**
   * 9. Logs out current session by revoking the refresh token
   */
  async logout(userId: string, rawRefreshToken?: string) {
    if (rawRefreshToken) {
      const tokenHash = this.hashToken(rawRefreshToken);
      await this.refreshTokenRepo.update(
        { user_id: userId, token_hash: tokenHash },
        { is_revoked: true },
      );
    } else {
      await this.refreshTokenRepo.update(
        { user_id: userId, is_revoked: false },
        { is_revoked: true },
      );
    }
    return { logged_out: true };
  }

  /**
   * 10. Password Reset Flow (SRS AUTH-08: "Forgot password?")
   */
  async initiateForgotPassword(dto: ForgotPasswordDto) {
    const user = await this.usersService.findByEmailOrPhoneForAuth(
      dto.identifier,
    );
    if (!user) {
      throw new NotFoundException('No account is registered with this email or phone number');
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
    if (!user) {
      throw new NotFoundException('User account not found');
    }

    await this.verifyStoredOtp(
      user.phone,
      OtpPurpose.PASSWORD_RESET,
      dto.otp_code,
    );

    const password_hash = await bcrypt.hash(dto.new_password, 12);
    await this.userRepo.update(user.id, { password_hash });

    // Revoke all existing refresh tokens on password change
    await this.refreshTokenRepo.update(
      { user_id: user.id, is_revoked: false },
      { is_revoked: true },
    );

    return { password_updated: true };
  }

  // --------------------------------------------------------------------------
  // PRIVATE HELPERS
  // --------------------------------------------------------------------------

  private async issueTokensForUser(
    user: User,
    rememberMe: boolean,
    ipAddress?: string,
    userAgent?: string,
  ) {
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
    };

    // 7 days default, or 30 days if "remember me for 30 days" is checked
    const refreshTtlDays = rememberMe ? 30 : 7;

    const [access_token, refresh_token] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: this.accessSecret,
        expiresIn: '15m',
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: this.refreshSecret,
        expiresIn: `${refreshTtlDays}d`,
      }),
    ]);

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + refreshTtlDays);

    const refreshEntity = this.refreshTokenRepo.create({
      user_id: user.id,
      token_hash: this.hashToken(refresh_token),
      remember_me: rememberMe,
      ip_address: ipAddress || null,
      user_agent: userAgent ? userAgent.slice(0, 250) : null,
      expires_at: expiresAt,
    });

    await Promise.all([
      this.refreshTokenRepo.save(refreshEntity),
      this.userRepo.update(user.id, { last_login_at: new Date() }),
    ]);

    return {
      requires_2fa: false,
      access_token,
      refresh_token,
      expires_in: 900, // 15 minutes in seconds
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

    // Invalidate previous unused OTPs for the same target and purpose
    await this.otpRepo.update(
      { target: cleanTarget, purpose, is_used: false },
      { is_used: true },
    );

    const rawOtp = String(crypto.randomInt(100000, 999999));
    const otp_hash = await bcrypt.hash(rawOtp, 10);

    const expires_at = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

    const record = this.otpRepo.create({
      target: cleanTarget,
      purpose,
      otp_hash,
      expires_at,
    });
    await this.otpRepo.save(record);

    return rawOtp;
  }

  private async verifyStoredOtp(
    target: string,
    purpose: OtpPurpose,
    otpCode: string,
  ): Promise<void> {
    const cleanTarget = target.trim();
    const record = await this.otpRepo.findOne({
      where: { target: cleanTarget, purpose, is_used: false },
      order: { created_at: 'DESC' },
    });

    if (!record || record.expires_at < new Date()) {
      throw new BadRequestException(
        'The verification code is invalid or has expired, please request a new code',
      );
    }

    if (record.attempts >= 5) {
      record.is_used = true;
      await this.otpRepo.save(record);
      throw new BadRequestException(
        'The maximum number of code attempts has been exceeded, please request a new code',
      );
    }

    const isValid = await bcrypt.compare(otpCode.trim(), record.otp_hash);
    if (!isValid) {
      record.attempts += 1;
      await this.otpRepo.save(record);
      throw new BadRequestException('The verification code is incorrect');
    }

    record.is_used = true;
    record.verified_at = new Date();
    await this.otpRepo.save(record);
  }

  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }
}