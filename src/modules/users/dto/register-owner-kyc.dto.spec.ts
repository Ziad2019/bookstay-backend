import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RegisterOwnerKycDto } from './register-owner-kyc.dto';
import { maskNationalId } from '../../../common/utils/masking.util';
import { EncryptionTransformer } from '../../../common/transformers/encryption.transformer';

const valid = {
  first_name: 'Ali',
  last_name: 'Hassan',
  email: 'ali@example.com',
  phone: '01012345678',
  password: 'Passw0rdX',
  national_id_type: 'national_id',
  national_id_number: '29805121234567',
  id_front_url: 'a',
  id_back_url: 'b',
  selfie_with_id_url: 'c',
  governorate: 'Damietta',
  city: 'Ras El Bar',
  detailed_address: 'Street 1',
  payout_methods: [
    { method_type: 'instapay', account_identifier: 'ali@instapay' },
  ],
  terms_accepted: true,
};

const errorsFor = async (patch: Record<string, unknown>) =>
  (await validate(plainToInstance(RegisterOwnerKycDto, { ...valid, ...patch })))
    .map((e) => e.property);

describe('RegisterOwnerKycDto', () => {
  it('accepts a valid national-id registration', async () => {
    expect(await errorsFor({})).toEqual([]);
  });

  it('requires city (parent @IsOptional must not leak through)', async () => {
    expect(await errorsFor({ city: undefined })).toContain('city');
  });

  it('rejects a malformed national id', async () => {
    expect(await errorsFor({ national_id_number: '123' })).toContain(
      'national_id_number',
    );
  });

  it('still requires an id number for passports', async () => {
    expect(
      await errorsFor({ national_id_type: 'passport', national_id_number: undefined }),
    ).toContain('national_id_number');
    expect(
      await errorsFor({ national_id_type: 'passport', national_id_number: 'A1234567' }),
    ).toEqual([]);
  });
});

describe('masking', () => {
  it('keeps only the last 4 digits', () => {
    expect(maskNationalId('29805121234567')).toBe('XXXXXXXXXX4567');
  });
});

describe('EncryptionTransformer', () => {
  const OLD = process.env.ENCRYPTION_KEY;
  afterEach(() => {
    process.env.ENCRYPTION_KEY = OLD;
  });

  it('round-trips with a valid key', () => {
    process.env.ENCRYPTION_KEY = 'ab'.repeat(32);
    const t = new EncryptionTransformer();
    const enc = t.to('secret')!;
    expect(enc).not.toContain('secret');
    expect(t.from(enc)).toBe('secret');
  });

  it('refuses to run without a valid key', () => {
    delete process.env.ENCRYPTION_KEY;
    expect(() => new EncryptionTransformer().to('x')).toThrow(/ENCRYPTION_KEY/);
  });
});
