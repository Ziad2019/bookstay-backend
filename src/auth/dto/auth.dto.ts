// Path: src/auth/dto/auth.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { OtpPurpose } from '../enums/otp-purpose.enum';

export class LoginDto {
  /**
   * Email address or Egyptian mobile phone number (01xxxxxxxxx)
   */
  @ApiProperty({
    description: 'Email address or Egyptian mobile phone number (01xxxxxxxxx)',
    example: 'user@example.com',
  })
  @IsString()
  @IsNotEmpty()
  identifier: string;

  @ApiProperty({
    description: 'Account password',
    example: 'Pass1234',
  })
  @IsString()
  @IsNotEmpty()
  password: string;

  /**
   * Matches the "remember me for 30 days" checkbox on Owner Login UI (Auth-Profile.png)
   */
  @ApiPropertyOptional({
    description: 'Keep session active for 30 days instead of 7 days',
    default: false,
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  remember_me?: boolean = false;
}

export class SendOtpDto {
  @ApiProperty({
    description: 'Valid 11-digit Egyptian mobile number (01xxxxxxxxx)',
    example: '01012345678',
  })
  @Matches(/^01[0125][0-9]{8}$/, {
    message:
      'Phone number must be a valid 11-digit Egyptian mobile number (01xxxxxxxxx)',
  })
  phone: string;

  @ApiProperty({
    description: 'Purpose of the OTP code',
    enum: OtpPurpose,
    example: OtpPurpose.LOGIN,
  })
  @IsEnum(OtpPurpose)
  purpose: OtpPurpose;
}

export class VerifyPhoneOtpDto {
  @ApiProperty({
    description: 'Valid 11-digit Egyptian mobile number (01xxxxxxxxx)',
    example: '01012345678',
  })
  @Matches(/^01[0125][0-9]{8}$/)
  phone: string;

  @ApiProperty({
    description: '6-digit OTP verification code',
    example: '123456',
    minLength: 6,
    maxLength: 6,
  })
  @IsString()
  @Length(6, 6, { message: 'OTP code must be 6 digits' })
  otp_code: string;
}

export class OtpLoginDto extends VerifyPhoneOtpDto {
  @ApiPropertyOptional({
    description: 'First name (used when auto-provisioning a new client)',
    example: 'Ahmed',
    maxLength: 80,
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  first_name?: string;

  @ApiPropertyOptional({
    description: 'Last name (used when auto-provisioning a new client)',
    example: 'Hassan',
    maxLength: 80,
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  last_name?: string;

  @ApiPropertyOptional({
    description: 'Keep session active for 30 days instead of 7 days',
    default: false,
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  remember_me?: boolean = false;
}

export class Verify2faDto {
  @ApiProperty({
    description: 'Temporary 2FA token returned by the login endpoint',
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  })
  @IsString()
  @IsNotEmpty()
  temp_token: string;

  @ApiProperty({
    description: '6-digit 2FA verification code',
    example: '123456',
    minLength: 6,
    maxLength: 6,
  })
  @IsString()
  @Length(6, 6, { message: '2FA verification code must be 6 digits' })
  otp_code: string;

  @ApiPropertyOptional({
    description: 'Keep session active for 30 days instead of 7 days',
    default: false,
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  remember_me?: boolean = false;
}

export class RefreshTokenDto {
  @ApiPropertyOptional({
    description: 'Valid refresh token (optional if sent via HttpOnly cookie)',
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  refresh_token?: string;
}

export class EnableTotpDto {
  @ApiProperty({
    description: '6-digit TOTP code from authenticator app',
    example: '123456',
    minLength: 6,
    maxLength: 6,
  })
  @IsString()
  @Length(6, 6, { message: 'TOTP code must be 6 digits' })
  totp_code: string;
}

export class ForgotPasswordDto {
  @ApiProperty({
    description: 'Email address or Egyptian mobile phone number',
    example: 'user@example.com',
  })
  @IsString()
  @IsNotEmpty()
  identifier: string; // Email or Egyptian phone number
}

export class ResetPasswordDto {
  @ApiProperty({
    description: 'Email address or Egyptian mobile phone number',
    example: 'user@example.com',
  })
  @IsString()
  @IsNotEmpty()
  identifier: string;

  @ApiProperty({
    description: '6-digit password reset OTP code',
    example: '123456',
    minLength: 6,
    maxLength: 6,
  })
  @IsString()
  @Length(6, 6)
  otp_code: string;

  @ApiProperty({
    description: 'New password (min 8 chars, must contain letters and numbers)',
    example: 'NewPass123',
    minLength: 8,
  })
  @IsString()
  @MinLength(8)
  @Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/, {
    message:
      'New password must be at least 8 characters and include both letters and numbers',
  })
  new_password: string;
}