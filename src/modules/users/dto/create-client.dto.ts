import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateClientDto {
  @ApiProperty({
    description: 'User first name',
    example: 'Ahmed',
    maxLength: 80,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  first_name: string;

  @ApiProperty({
    description: 'User last name',
    example: 'Mohamed',
    maxLength: 80,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  last_name: string;

  @ApiProperty({
    description: 'Unique email address (case-insensitive)',
    example: 'ahmed@example.com',
    maxLength: 150,
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(150)
  email: string;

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
    description: 'Password (min 8 characters, must contain letters and numbers)',
    example: 'Pass1234',
    minLength: 8,
  })
  @IsString()
  @MinLength(8)
  @Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/, {
    message:
      'Password must be at least 8 characters and contain both letters and numbers',
  })
  password: string;

  @ApiPropertyOptional({
    description: 'Preferred UI language',
    enum: ['ar', 'en'],
    default: 'ar',
    example: 'ar',
  })
  @IsOptional()
  @IsIn(['ar', 'en'])
  preferred_lang?: string;

  @ApiPropertyOptional({
    description: 'Preferred currency (3-letter ISO code)',
    enum: ['EGP', 'SAR', 'AED'],
    default: 'EGP',
    example: 'EGP',
  })
  @IsOptional()
  @IsIn(['EGP', 'SAR', 'AED'])
  preferred_currency?: string;
}
