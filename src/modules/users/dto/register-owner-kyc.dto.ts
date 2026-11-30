import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  registerDecorator,
  ValidateIf,
  ValidateNested,
  ValidationArguments,
  ValidationOptions,
} from 'class-validator';
import { KycDocumentType } from '../enums/user.enums';
import { CreateClientDto } from './create-client.dto';
import { CreatePayoutMethodDto } from './create-payout-method.dto';

/**
 * National ID numbers must be 14 digits (starting with 2 or 3); passports are
 * only required to be non-empty (checked by the other decorators).
 */
function IsValidIdNumber(options?: ValidationOptions) {
  return (object: object, propertyName: string) =>
    registerDecorator({
      name: 'isValidIdNumber',
      target: object.constructor,
      propertyName,
      options: {
        message: 'Egyptian National ID must be exactly 14 digits without spaces',
        ...options,
      },
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const type = (args.object as RegisterOwnerKycDto).national_id_type;
          if (type !== KycDocumentType.NATIONAL_ID) return true;
          return typeof value === 'string' && /^[23]\d{13}$/.test(value);
        },
      },
    });
}

export class RegisterOwnerKycDto extends CreateClientDto {
  // Step 1: Optional Backup Phone
  @ApiPropertyOptional({
    description: 'Optional backup 11-digit Egyptian mobile number',
    example: '01112345678',
  })
  @IsOptional()
  @Matches(/^01[0125][0-9]{8}$/, {
    message: 'Backup phone must be a valid 11-digit Egyptian mobile number',
  })
  backup_phone?: string;

  // Step 2: Identity Verification (KYC)
  @ApiProperty({
    description: 'Type of identity document',
    enum: KycDocumentType,
    example: KycDocumentType.NATIONAL_ID,
  })
  @IsEnum(KycDocumentType)
  national_id_type: KycDocumentType;

  @ApiProperty({
    description:
      '14-digit Egyptian National ID (starting with 2 or 3) or passport number',
    example: '29901011234567',
    maxLength: 30,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  @IsValidIdNumber()
  national_id_number: string;

  @ApiProperty({
    description: 'Private object-storage key for front of ID document',
    example: 'kyc/owner-1/id-front.jpg',
  })
  @IsString()
  @IsNotEmpty()
  id_front_key: string;

  @ApiPropertyOptional({
    description:
      'Private object-storage key for back of ID document (required for national_id, null/omitted for passport)',
    example: 'kyc/owner-1/id-back.jpg',
  })
  @ValidateIf((o) => o.national_id_type === KycDocumentType.NATIONAL_ID)
  @IsString()
  @IsNotEmpty()
  id_back_key?: string | null;

  @ApiProperty({
    description: 'Private object-storage key for selfie holding ID document',
    example: 'kyc/owner-1/selfie.jpg',
  })
  @IsString()
  @IsNotEmpty()
  selfie_key: string;

  // Step 3: Current Address, Payout Methods & Optional Tax Info
  @ApiProperty({
    description: 'Governorate',
    example: 'Damietta',
    maxLength: 80,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  governorate: string;

  @ApiProperty({
    description: 'City',
    example: 'Ras El Bar',
    maxLength: 80,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  city: string;

  @ApiProperty({
    description: 'Detailed street address',
    example: 'Street 51, Building 12, Ras El Bar',
  })
  @IsString()
  @IsNotEmpty()
  detailed_address: string;

  @ApiProperty({
    description: 'At least one payout method (Bank, InstaPay, or Vodafone Cash)',
    type: [CreatePayoutMethodDto],
  })
  @IsArray()
  @ArrayMinSize(1, {
    message:
      'At least one complete payout method (Bank, InstaPay, or Vodafone Cash) is required',
  })
  @ValidateNested({ each: true })
  @Type(() => CreatePayoutMethodDto)
  payout_methods: CreatePayoutMethodDto[];

  @ApiPropertyOptional({
    description: 'Optional 9-digit Egyptian tax registration number',
    example: '123456789',
  })
  @IsOptional()
  @Matches(/^\d{9}$/, {
    message: 'Tax number must be exactly 9 digits',
  })
  tax_number?: string;

  @ApiPropertyOptional({
    description: 'Optional private object-storage key for tax document',
    example: 'kyc/owner-1/tax-card.pdf',
  })
  @IsOptional()
  @IsString()
  tax_document_key?: string;

  // Step 4: Terms Acceptance
  @ApiProperty({
    description: 'Must be true to accept platform terms and confirm KYC accuracy',
    example: true,
  })
  @IsBoolean()
  @Equals(true, {
    message: 'You must accept the platform terms and confirm KYC accuracy',
  })
  terms_accepted: boolean;
}
