import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class UpdateUserProfileDto {
  @ApiPropertyOptional({
    description: 'User first name',
    example: 'Ahmed',
    maxLength: 80,
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  first_name?: string;

  @ApiPropertyOptional({
    description: 'User last name',
    example: 'Mohamed',
    maxLength: 80,
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  last_name?: string;

  @ApiPropertyOptional({
    description: 'Backup 11-digit Egyptian mobile number (01xxxxxxxxx)',
    example: '01112345678',
  })
  @IsOptional()
  @Matches(/^01[0125][0-9]{8}$/)
  backup_phone?: string;

  @ApiPropertyOptional({
    description: 'Preferred UI language',
    enum: ['ar', 'en'],
    example: 'ar',
  })
  @IsOptional()
  @IsIn(['ar', 'en'])
  preferred_lang?: string;

  @ApiPropertyOptional({
    description: 'Preferred currency (3-letter ISO code)',
    enum: ['EGP', 'SAR', 'AED'],
    example: 'EGP',
  })
  @IsOptional()
  @IsIn(['EGP', 'SAR', 'AED'])
  preferred_currency?: string;

  @ApiPropertyOptional({
    description: 'Governorate (owner accounts only)',
    example: 'Damietta',
    maxLength: 80,
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  governorate?: string;

  @ApiPropertyOptional({
    description: 'City (owner accounts only)',
    example: 'Ras El Bar',
    maxLength: 80,
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @ApiPropertyOptional({
    description: 'Detailed street address (owner accounts only)',
    example: 'Street 51, Building 12, Ras El Bar',
  })
  @IsOptional()
  @IsString()
  detailed_address?: string;

  @ApiPropertyOptional({
    description: 'Enable or disable two-factor authentication (2FA)',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  two_factor_enabled?: boolean;
}
