// Path: src/users/dto/register-owner-kyc.dto.ts
import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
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

/**
 * `city` is OMITTED from the parent and redeclared below as required.
 * class-validator inherits decorators from the parent class, so simply
 * redeclaring `city` would keep the parent's @IsOptional() and let a missing
 * city through (-> crash at `dto.city.trim()`).
 */
export class RegisterOwnerKycDto extends OmitType(CreateClientDto, [
  'city',
] as const) {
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

  // Always required (passport number or national ID). The strict 14-digit
  // format only applies to national IDs; a plain @ValidateIf here would skip
  // ALL checks for passports, letting an empty value through.
  @ApiProperty({
    description: '14-digit Egyptian National ID (starting with 2 or 3) or passport number',
    example: '29901011234567',
    maxLength: 30,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  @IsValidIdNumber()
  national_id_number: string;

  @ApiProperty({
    description: 'Private object key / URL for front of ID document',
    example: 'kyc/owner-1/id-front.jpg',
  })
  @IsString()
  @IsNotEmpty()
  id_front_url: string;

  @ApiProperty({
    description: 'Private object key / URL for back of ID document',
    example: 'kyc/owner-1/id-back.jpg',
  })
  @IsString()
  @IsNotEmpty()
  id_back_url: string;

  @ApiProperty({
    description: 'Private object key / URL for selfie holding ID document',
    example: 'kyc/owner-1/selfie.jpg',
  })
  @IsString()
  @IsNotEmpty()
  selfie_with_id_url: string;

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
    description: 'Optional private object key / URL for tax document',
    example: 'kyc/owner-1/tax-card.pdf',
  })
  @IsOptional()
  @IsString()
  tax_document_url?: string;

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