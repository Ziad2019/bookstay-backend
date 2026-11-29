// Path: src/auth/auth.controller.ts
import {
  Body,
  ClassSerializerInterceptor,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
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
import type { Request } from 'express';
import { AuthService } from './auth.service';
import { CurrentUser, Public } from './decorators/auth.decorators';
import {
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
} from './guards/auth.guards';
import type { AuthenticatedUser } from './interfaces/jwt-payload.interface';
import { UsersService } from '../modules/users/users.service';

@ApiTags('Auth')
@UseInterceptors(ClassSerializerInterceptor)
@Controller('api/v1/auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly usersService: UsersService,
  ) {}

  /**
   * 1. Email/Phone + Password Login (Uses Passport LocalAuthGuard)
   *    Supports "remember me for 30 days" (remember_me) and optional 2FA
   */
  @Public()
  @UseGuards(LocalAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Post('login')
  @ApiOperation({
    summary: 'Login with email/phone and password',
    description:
      'Supports optional remember_me (30-day refresh token) and 2FA challenge if enabled on the account.',
  })
  @ApiResponse({ status: 200, description: 'Tokens issued or 2FA challenge returned' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  @ApiResponse({ status: 403, description: 'Account suspended' })
  async login(@Req() req: Request, @Body() dto: LoginDto) {
    const user = req.user as any;
    return this.authService.loginWithPassword(
      user,
      dto.remember_me ?? false,
      req.ip,
      req.headers['user-agent'],
    );
  }

  /**
   * 2. Verify 2FA OTP Code & Complete Login (Owner Portal Login UI)
   */
  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('2fa/verify')
  @ApiOperation({ summary: 'Verify 2FA OTP code and complete login' })
  @ApiResponse({ status: 200, description: '2FA verified and tokens issued' })
  @ApiResponse({ status: 400, description: 'Invalid or expired OTP code' })
  @ApiResponse({ status: 401, description: 'Expired or invalid temp token' })
  async verify2fa(@Req() req: Request, @Body() dto: Verify2faDto) {
    return this.authService.verify2faAndLogin(
      dto,
      req.ip,
      req.headers['user-agent'],
    );
  }

  /**
   * 3. Send 6-Digit SMS OTP (Client OTP Login & Owner Step 1 Phone Verification)
   */
  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('otp/send')
  @ApiOperation({ summary: 'Send a 6-digit SMS OTP code' })
  @ApiResponse({ status: 200, description: 'OTP sent (includes dev_otp in non-production)' })
  @ApiResponse({ status: 400, description: 'Validation error' })
  async sendOtp(@Body() dto: SendOtpDto) {
    return this.authService.sendPhoneOtp(dto);
  }

  /**
   * 4. Verify Phone Ownership in Owner Registration Step 1 ("Send code")
   */
  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('otp/verify-phone')
  @ApiOperation({ summary: 'Verify phone number ownership with OTP' })
  @ApiResponse({ status: 200, description: 'Phone verified successfully' })
  @ApiResponse({ status: 400, description: 'Invalid or expired OTP code' })
  async verifyPhone(@Body() dto: VerifyPhoneOtpDto) {
    return this.authService.verifyPhoneOwnership(dto);
  }

  /**
   * 5. Client Passwordless Login / Auto-Registration via Phone OTP (01ab0f16.png)
   */
  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('otp/login')
  @ApiOperation({
    summary: 'Passwordless client login or auto-registration via phone OTP',
  })
  @ApiResponse({ status: 200, description: 'Authenticated and tokens issued' })
  @ApiResponse({ status: 400, description: 'Invalid or expired OTP code' })
  @ApiResponse({ status: 403, description: 'Account suspended' })
  async loginWithOtp(@Req() req: Request, @Body() dto: OtpLoginDto) {
    return this.authService.loginOrRegisterWithPhoneOtp(
      dto,
      req.ip,
      req.headers['user-agent'],
    );
  }

  /**
   * 6. Google OAuth 2.0 Redirect & Callback ("Continue with Google")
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
  async googleAuthCallback(@Req() req: Request) {
    const googleUser = req.user as any;
    return this.authService.handleGoogleLogin(
      googleUser,
      req.ip,
      req.headers['user-agent'],
    );
  }

  /**
   * 7. Refresh Access & Refresh Tokens (Uses Passport JwtRefreshGuard)
   */
  @Public()
  @UseGuards(JwtRefreshGuard)
  @HttpCode(HttpStatus.OK)
  @Post('refresh')
  @ApiOperation({ summary: 'Rotate refresh token and issue new tokens' })
  @ApiResponse({ status: 200, description: 'New access and refresh tokens issued' })
  @ApiResponse({ status: 401, description: 'Invalid, expired, or revoked refresh token' })
  async refreshTokens(@Req() req: Request, @Body() _dto: RefreshTokenDto) {
    const refreshUser = req.user as any;
    return this.authService.refreshTokens(
      refreshUser.sub,
      refreshUser.rawRefreshToken,
      req.ip,
      req.headers['user-agent'],
    );
  }

  /**
   * 8. Logout & Revoke Refresh Token
   */
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @HttpCode(HttpStatus.OK)
  @Post('logout')
  @ApiOperation({ summary: 'Logout and revoke refresh token(s)' })
  @ApiBody({
    required: false,
    schema: {
      type: 'object',
      properties: {
        refresh_token: {
          type: 'string',
          description: 'Optional specific refresh token to revoke (omit to revoke all sessions)',
          example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Logged out successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async logout(
    @CurrentUser() user: AuthenticatedUser,
    @Body('refresh_token') refreshToken?: string,
  ) {
    return this.authService.logout(user.id, refreshToken);
  }

  /**
   * 9. Forgot & Reset Password via OTP ("Forgot password?")
   */
  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('password/forgot')
  @ApiOperation({ summary: 'Request a password reset OTP' })
  @ApiResponse({ status: 200, description: 'Reset OTP sent' })
  @ApiResponse({ status: 404, description: 'No account registered with this identifier' })
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.initiateForgotPassword(dto);
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('password/reset')
  @ApiOperation({ summary: 'Reset password using OTP code' })
  @ApiResponse({ status: 200, description: 'Password updated successfully' })
  @ApiResponse({ status: 400, description: 'Invalid or expired OTP code' })
  @ApiResponse({ status: 404, description: 'User account not found' })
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