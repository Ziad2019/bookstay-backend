import {
  Body,
  ClassSerializerInterceptor,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { CurrentUser, Public, Roles } from './decorators/auth.decorators';
import {
  EnableTotpDto,
  ForgotPasswordDto,
  LoginDto,
  OtpLoginDto,
  RefreshTokenDto,
  ResetPasswordDto,
  SendOtpDto,
  Verify2faDto,
  VerifyPhoneOtpDto,
} from './dto/auth.dto';
import {
  GoogleAuthGuard,
  JwtAuthGuard,
  JwtRefreshGuard,
  LocalAuthGuard,
  RolesGuard,
} from './guards/auth.guards';
import { RateLimit, RateLimitGuard } from './guards/rate-limit.guard';
import type { AuthenticatedUser } from './interfaces/jwt-payload.interface';
import { UsersService } from '../modules/users/users.service';
import { UserRole } from '../modules/users/enums/user.enums';

const REFRESH_COOKIE_NAME = 'refresh_token';

function setRefreshCookie(
  res: Response,
  token: string,
  ttlDays: number,
): void {
  res.cookie(REFRESH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/api/v1/auth',
    maxAge: ttlDays * 24 * 60 * 60 * 1000,
  });
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/api/v1/auth',
  });
}

@ApiTags('Auth')
@UseInterceptors(ClassSerializerInterceptor)
@Controller('api/v1/auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly usersService: UsersService,
  ) {}

  /**
   * 1. Email/Phone + Password Login (Passport LocalAuthGuard + sliding-window rate limit)
   */
  @Public()
  @UseGuards(RateLimitGuard, LocalAuthGuard)
  @RateLimit(10, 60, 'auth:login')
  @HttpCode(HttpStatus.OK)
  @Post('login')
  @ApiOperation({
    summary: 'Login with email/phone and password',
    description:
      'Issues a 15m JWT access token and sets an HttpOnly; Secure; SameSite=Strict refresh_token cookie.',
  })
  @ApiResponse({ status: 200, description: 'Tokens issued or 2FA challenge returned' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  @ApiResponse({ status: 403, description: 'Account suspended/inactive/rejected' })
  @ApiResponse({ status: 429, description: 'Rate limit exceeded' })
  async login(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: LoginDto,
  ) {
    const user = req.user as any;
    const result = await this.authService.loginWithPassword(
      user,
      dto.remember_me ?? false,
    );
    if ('refresh_token' in result && result.refresh_token) {
      setRefreshCookie(res, result.refresh_token, result.remember_me_days);
    }
    return result;
  }

  /**
   * 2. Verify 2FA Code (TOTP / SMS OTP) & Complete Login
   */
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60, 'auth:2fa')
  @HttpCode(HttpStatus.OK)
  @Post('2fa/verify')
  @ApiOperation({ summary: 'Verify 2FA code and complete login' })
  @ApiResponse({ status: 200, description: '2FA verified and tokens issued' })
  @ApiResponse({ status: 400, description: 'Invalid or expired code' })
  @ApiResponse({ status: 401, description: 'Expired or invalid temp token' })
  async verify2fa(
    @Res({ passthrough: true }) res: Response,
    @Body() dto: Verify2faDto,
  ) {
    const result = await this.authService.verify2faAndLogin(dto);
    setRefreshCookie(res, result.refresh_token, result.remember_me_days);
    return result;
  }

  /**
   * 2b. TOTP 2FA Setup (Owner / Admin)
   */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @ApiBearerAuth('JWT-auth')
  @HttpCode(HttpStatus.OK)
  @Post('2fa/totp/setup')
  @ApiOperation({
    summary: 'Generate and store encrypted TOTP 2FA secret (Owner/Admin)',
  })
  @ApiResponse({ status: 200, description: 'One-time otpauth URI returned' })
  async setupTotp(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.setupTotp2fa(user.id);
  }

  /**
   * 2c. Confirm & Enable TOTP 2FA (Owner / Admin)
   */
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.OWNER, UserRole.ADMIN)
  @ApiBearerAuth('JWT-auth')
  @HttpCode(HttpStatus.OK)
  @Post('2fa/totp/enable')
  @ApiOperation({ summary: 'Verify live TOTP code and enable 2FA (Owner/Admin)' })
  @ApiResponse({ status: 200, description: 'TOTP 2FA enabled' })
  async enableTotp(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: EnableTotpDto,
  ) {
    return this.authService.enableTotp2fa(user.id, dto.totp_code);
  }

  /**
   * 3. Send 6-Digit SMS OTP
   */
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit(5, 60, 'auth:otp:send')
  @HttpCode(HttpStatus.OK)
  @Post('otp/send')
  @ApiOperation({ summary: 'Send a 6-digit SMS OTP code' })
  @ApiResponse({ status: 200, description: 'OTP sent (includes dev_otp in non-production)' })
  @ApiResponse({ status: 429, description: 'Rate limit exceeded' })
  async sendOtp(@Body() dto: SendOtpDto) {
    return this.authService.sendPhoneOtp(dto);
  }

  /**
   * 4. Verify Phone Ownership
   */
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60, 'auth:otp:verify')
  @HttpCode(HttpStatus.OK)
  @Post('otp/verify-phone')
  @ApiOperation({ summary: 'Verify phone number ownership with OTP' })
  @ApiResponse({ status: 200, description: 'Phone verified successfully' })
  async verifyPhone(@Body() dto: VerifyPhoneOtpDto) {
    return this.authService.verifyPhoneOwnership(dto);
  }

  /**
   * 5. Client Passwordless Login / Auto-Registration via Phone OTP
   */
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60, 'auth:otp:login')
  @HttpCode(HttpStatus.OK)
  @Post('otp/login')
  @ApiOperation({
    summary: 'Passwordless client login or auto-registration via phone OTP',
  })
  @ApiResponse({ status: 200, description: 'Authenticated and tokens issued' })
  async loginWithOtp(
    @Res({ passthrough: true }) res: Response,
    @Body() dto: OtpLoginDto,
  ) {
    const result = await this.authService.loginOrRegisterWithPhoneOtp(dto);
    setRefreshCookie(res, result.refresh_token, result.remember_me_days);
    return result;
  }

  /**
   * 6. Google OAuth 2.0 Redirect & Callback
   */
  @Public()
  @UseGuards(GoogleAuthGuard)
  @Get('google')
  @ApiOperation({ summary: 'Initiate Google OAuth 2.0 login redirect' })
  @ApiResponse({ status: 302, description: 'Redirects to Google OAuth consent screen' })
  async googleAuth() {
    // Passport automatically redirects to Google OAuth consent screen
  }

  @Public()
  @UseGuards(GoogleAuthGuard)
  @Get('google/callback')
  @ApiOperation({ summary: 'Google OAuth 2.0 callback' })
  @ApiResponse({ status: 200, description: 'Google user authenticated and tokens issued' })
  @ApiResponse({ status: 409, description: 'Email already exists as a password account' })
  async googleAuthCallback(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const googleUser = req.user as any;
    const result = await this.authService.handleGoogleLogin(googleUser);
    setRefreshCookie(res, result.refresh_token, result.remember_me_days);
    return result;
  }

  /**
   * 7. Refresh Access & Refresh Tokens (Cookie, Body, or Bearer)
   */
  @Public()
  @UseGuards(JwtRefreshGuard)
  @HttpCode(HttpStatus.OK)
  @Post('refresh')
  @ApiOperation({ summary: 'Rotate refresh token and issue new tokens' })
  @ApiResponse({ status: 200, description: 'New access and refresh tokens issued' })
  @ApiResponse({ status: 401, description: 'Invalid, expired, revoked, or reused refresh token' })
  async refreshTokens(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() _dto?: RefreshTokenDto,
  ) {
    const refreshUser = req.user as any;
    const result = await this.authService.refreshTokens(
      refreshUser.sub,
      refreshUser.rawRefreshToken,
    );
    setRefreshCookie(res, result.refresh_token, result.remember_me_days);
    return result;
  }

  /**
   * 8. Logout & Revoke Refresh Token
   */
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @HttpCode(HttpStatus.OK)
  @Post('logout')
  @ApiOperation({ summary: 'Logout and revoke refresh token family' })
  @ApiBody({
    required: false,
    schema: {
      type: 'object',
      properties: {
        refresh_token: {
          type: 'string',
          description:
            'Optional specific refresh token to revoke (falls back to cookie; omit both to revoke all sessions)',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Logged out successfully' })
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user: AuthenticatedUser,
    @Body('refresh_token') refreshToken?: string,
  ) {
    const token = refreshToken || (req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined);
    clearRefreshCookie(res);
    return this.authService.logout(user.id, token);
  }

  /**
   * 9. Forgot & Reset Password via OTP
   */
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit(5, 60, 'auth:password:forgot')
  @HttpCode(HttpStatus.OK)
  @Post('password/forgot')
  @ApiOperation({ summary: 'Request a password reset OTP' })
  @ApiResponse({ status: 200, description: 'Reset OTP sent' })
  @ApiResponse({ status: 429, description: 'Rate limit exceeded' })
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.initiateForgotPassword(dto);
  }

  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimit(5, 60, 'auth:password:reset')
  @HttpCode(HttpStatus.OK)
  @Post('password/reset')
  @ApiOperation({ summary: 'Reset password using OTP code' })
  @ApiResponse({ status: 200, description: 'Password updated successfully' })
  async resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }

  /**
   * 10. Get Current Authenticated User Session Profile
   */
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Get('me')
  @ApiOperation({ summary: 'Get current authenticated user profile' })
  @ApiResponse({ status: 200, description: 'Returns current user profile' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getMe(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.getMyProfile(user.id);
  }
}
