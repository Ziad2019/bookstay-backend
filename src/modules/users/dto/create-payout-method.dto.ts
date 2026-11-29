// Path: src/users/dto/create-payout-method.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { PayoutMethodType } from '../enums/user.enums';

export class CreatePayoutMethodDto {
  @ApiProperty({
    description: 'Type of payout method',
    enum: PayoutMethodType,
    example: PayoutMethodType.BANK_ACCOUNT,
  })
  @IsEnum(PayoutMethodType)
  method_type: PayoutMethodType;

  @ApiPropertyOptional({
    description: 'Bank name (required when method_type is bank_account)',
    example: 'National Bank of Egypt',
    maxLength: 100,
  })
  @ValidateIf((o) => o.method_type === PayoutMethodType.BANK_ACCOUNT)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  bank_name?: string;

  @ApiPropertyOptional({
    description: 'Account holder full name (required when method_type is bank_account)',
    example: 'Ahmed Mohamed',
    maxLength: 150,
  })
  @ValidateIf((o) => o.method_type === PayoutMethodType.BANK_ACCOUNT)
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  account_holder_name?: string;

  /**
   * Bank Account Number, InstaPay IPA/Phone, or Vodafone Cash Wallet Number
   */
  @ApiProperty({
    description: 'Bank Account Number, InstaPay IPA/Phone, or Vodafone Cash Wallet Number',
    example: '1234567890123456',
    maxLength: 80,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  account_identifier: string;

  @ApiPropertyOptional({
    description: 'Egyptian IBAN (EG followed by 27 digits)',
    example: 'EG380019000500000000263180002',
  })
  @IsOptional()
  @Matches(/^EG\d{27}$/i, {
    message:
      'Egyptian IBAN must start with EG followed by 27 digits (29 chars total)',
  })
  iban?: string;

  @ApiPropertyOptional({
    description: 'Set as default payout method',
    default: false,
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  is_default?: boolean;
}