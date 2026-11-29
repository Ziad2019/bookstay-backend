// Path: src/users/dto/admin-users.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import {
  KycRequestStatus,
  UserBadge,
  UserRole,
  UserStatus,
} from '../enums/user.enums';

export class AdminFilterUsersDto {
  @ApiPropertyOptional({
    description: 'Filter by user role',
    enum: UserRole,
  })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @ApiPropertyOptional({
    description: 'Filter by account status',
    enum: UserStatus,
  })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;

  @ApiPropertyOptional({
    description: 'Filter by user badge',
    enum: UserBadge,
  })
  @IsOptional()
  @IsEnum(UserBadge)
  badge?: UserBadge;

  @ApiPropertyOptional({
    description: 'Filter by city name',
    example: 'Ras El Bar',
  })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({
    description: 'Search by name, email, or phone',
    example: 'ahmed',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Sort order',
    enum: ['latest', 'total_spent', 'bookings_count', 'rating'],
    example: 'latest',
  })
  @IsOptional()
  @IsIn(['latest', 'total_spent', 'bookings_count', 'rating'])
  sort_by?: 'latest' | 'total_spent' | 'bookings_count' | 'rating';

  @ApiPropertyOptional({
    description: 'Page number',
    default: 1,
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Number of records per page',
    default: 10,
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;
}

export class AdminUpdateUserStatusDto {
  @ApiPropertyOptional({
    description: 'New account status',
    enum: UserStatus,
    example: UserStatus.ACTIVE,
  })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;

  @ApiPropertyOptional({
    description: 'New user badge',
    enum: UserBadge,
    example: UserBadge.VERIFIED,
  })
  @IsOptional()
  @IsEnum(UserBadge)
  badge?: UserBadge;
}

export class AdminReviewOwnerKycDto {
  @ApiProperty({
    description: 'KYC review decision status',
    enum: KycRequestStatus,
    example: KycRequestStatus.APPROVED,
  })
  @IsEnum(KycRequestStatus)
  status: KycRequestStatus;

  @ApiPropertyOptional({
    description: 'Optional admin review notes or rejection reason',
    example: 'All KYC documents verified successfully.',
  })
  @IsOptional()
  @IsString()
  admin_notes?: string;
}