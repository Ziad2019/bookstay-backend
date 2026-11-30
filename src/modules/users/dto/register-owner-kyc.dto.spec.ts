import 'reflect-metadata';
import { randomBytes } from 'crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RegisterOwnerKycDto } from './register-owner-kyc.dto';
import { maskTail } from '../../../common/utils/mask.util';
import {
  encryptedStringTransformer,
  resetEncryptionKeyCache,
} from '../../../common/crypto/encryption.transformer';

const valid = {
  first_name: 'Ali',
  last_name: 'Hassan',
  email: 'ali@example.com',
  phone: '01012345678',
  password: 'Passw0rdX',
  national_id_type: 'national_id',
  national_id_number: '29805121234567',
  id_front_key: 'kyc/ali/front.jpg',
  id_back_key: 'kyc/ali/back.jpg',
  selfie_key: 'kyc/ali/selfie.jpg',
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

  it('requires city', async () => {
    expect(await errorsFor({ city: undefined })).toContain('city');
  });

  it('rejects a malformed national id', async () => {
    expect(await errorsFor({ national_id_number: '123' })).toContain(
      'national_id_number',
    );
  });

  it('allows null/omitted id_back_key for passports but still requires national_id_number', async () => {
    expect(
      await errorsFor({
        national_id_type: 'passport',
        national_id_number: undefined,
        id_back_key: undefined,
      }),
    ).toContain('national_id_number');
    expect(
      await errorsFor({
        national_id_type: 'passport',
        national_id_number: 'A1234567',
        id_back_key: null,
      }),
    ).toEqual([]);
  });
});

describe('maskTail', () => {
  it('keeps only the last 4 characters', () => {
    expect(maskTail('29801011234567')).toBe('**********4567');
  });
});

describe('encryptedStringTransformer (BYTEA AES-256-GCM)', () => {
  const OLD = process.env.ENCRYPTION_KEY;
  afterEach(() => {
    process.env.ENCRYPTION_KEY = OLD;
    resetEncryptionKeyCache();
  });

  it('round-trips with a valid 32-byte base64 key and preserves undefined', () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    resetEncryptionKeyCache();
    expect(encryptedStringTransformer.to(undefined)).toBeUndefined();
    expect(encryptedStringTransformer.to(null)).toBeNull();
    const enc = encryptedStringTransformer.to('secret') as Buffer;
    expect(Buffer.isBuffer(enc)).toBe(true);
    expect(enc[0]).toBe(0x01);
    expect(enc.toString('utf8')).not.toContain('secret');
    expect(encryptedStringTransformer.from(enc)).toBe('secret');
  });

  it('refuses to run without a valid key', () => {
    delete process.env.ENCRYPTION_KEY;
    resetEncryptionKeyCache();
    expect(() => encryptedStringTransformer.to('x')).toThrow(/ENCRYPTION_KEY/);
  });
});
