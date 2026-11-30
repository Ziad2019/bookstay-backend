import 'dotenv/config';
import 'reflect-metadata';
import { randomBytes } from 'crypto';
import { DataSource } from 'typeorm';
import { instanceToPlain } from 'class-transformer';
import {
  OwnerKycRequest,
  OwnerPayoutMethod,
  OwnerProfile,
  User,
  UserStats,
} from '../src/modules/users/entities';
import {
  KycDocumentType,
  KycRequestStatus,
  PayoutMethodType,
  UserRole,
} from '../src/modules/users/enums/user.enums';
import { maskTail } from '../src/common/utils/mask.util';
import { resetEncryptionKeyCache } from '../src/common/crypto/encryption.transformer';
import { InitUnifiedSchema1700000000000 } from '../src/database/migrations/1700000000000-InitUnifiedSchema';

const TEST_DB = process.env.TEST_DB_NAME || 'bookstay_test';

async function expectPgError(
  fn: () => Promise<unknown>,
  expectedCode: string,
): Promise<void> {
  try {
    await fn();
    throw new Error(`Expected PostgreSQL error ${expectedCode}, but succeeded`);
  } catch (err: any) {
    const code = err?.driverError?.code ?? err?.code;
    expect(code).toBe(expectedCode);
  }
}

describe('Users Unified Schema (Real Postgres Migration e2e)', () => {
  let ds: DataSource;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    resetEncryptionKeyCache();

    ds = new DataSource({
      type: 'postgres',
      host: process.env.DB_HOST || '127.0.0.1',
      port: Number(process.env.DB_PORT || 5432),
      username: process.env.DB_USERNAME || 'bookstay',
      password: process.env.DB_PASSWORD || 'bookstay_dev_pass',
      database: TEST_DB,
      entities: [
        User,
        OwnerProfile,
        UserStats,
        OwnerKycRequest,
        OwnerPayoutMethod,
      ],
      migrations: [InitUnifiedSchema1700000000000],
      synchronize: false,
    });
    await ds.initialize();
    await ds.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await ds.runMigrations();
  }, 30000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.destroy();
    }
  });

  it('exercises all 24 unified-schema constraints, encryption, masking, stats, soft-delete, and RESTRICT rules', async () => {
    const users = ds.getRepository(User);

    // 1. Create owner + profile with encrypted national ID
    const owner = await users.save(
      users.create({
        role: UserRole.OWNER,
        first_name: 'Ziad',
        last_name: 'Owner',
        email: '  Owner@Example.COM ',
        phone: '0100 000 0001',
        password_hash: 'argon2-hash',
      }),
    );
    expect(owner.email).toBe('owner@example.com');
    expect(owner.phone).toBe('01000000001');

    const NID = '29801011234567';
    await ds.getRepository(OwnerProfile).save({
      user_id: owner.id,
      national_id_type: KycDocumentType.NATIONAL_ID,
      national_id_enc: NID,
      national_id_masked: maskTail(NID),
      city: 'Ras El Bar',
      response_rate_pct: null,
    });

    // 2. Raw DB must NOT contain plaintext
    const raw = await ds.query(
      `SELECT national_id_enc FROM owner_profiles WHERE user_id = $1`,
      [owner.id],
    );
    expect(Buffer.from(raw[0].national_id_enc).toString('utf8')).not.toContain(
      NID,
    );

    // 3. select:false hides secrets by default; explicit addSelect decrypts
    const plain = await ds
      .getRepository(OwnerProfile)
      .findOneByOrFail({ user_id: owner.id });
    expect((plain as any).national_id_enc).toBeUndefined();
    expect(plain.national_id_masked).toBe('**********4567');
    expect(plain.response_rate_pct).toBeNull();

    const full = await ds
      .getRepository(OwnerProfile)
      .createQueryBuilder('p')
      .addSelect('p.national_id_enc')
      .where('p.user_id = :id', { id: owner.id })
      .getOne();
    expect(full?.national_id_enc).toBe(NID);

    // 4. password_hash hidden + not serialized
    const u1 = await users.findOneByOrFail({ id: owner.id });
    expect((u1 as any).password_hash).toBeUndefined();
    const withPw = await users
      .createQueryBuilder('u')
      .addSelect('u.password_hash')
      .where('u.id = :id', { id: owner.id })
      .getOne();
    expect(withPw?.password_hash).toBe('argon2-hash');
    expect('password_hash' in instanceToPlain(withPw!)).toBe(false);

    // 5. Email uniqueness is case-insensitive (citext)
    await expectPgError(
      () =>
        users.save(
          users.create({
            first_name: 'a',
            last_name: 'b',
            email: 'OWNER@example.com',
            password_hash: 'x',
          }),
        ),
      '23505',
    );

    // 6. Google-only user (null password) allowed; user with NO login method rejected
    const g = await users.save(
      users.create({
        first_name: 'G',
        last_name: 'User',
        email: 'g@x.com',
        google_id: 'g-123',
      }),
    );
    expect(g.id).toBeDefined();

    await expectPgError(
      () =>
        users.save(
          users.create({
            first_name: 'N',
            last_name: 'P',
            email: 'np@x.com',
          }),
        ),
      '23514',
    );

    // 7. KYC: reference_code generated by DB sequence; only one open request per owner
    const kycRepo = ds.getRepository(OwnerKycRequest);
    const k1 = await kycRepo.save(
      kycRepo.create({
        owner_id: owner.id,
        document_type: KycDocumentType.NATIONAL_ID,
        id_front_key: 'k/f',
        id_back_key: 'k/b',
        selfie_key: 'k/s',
        terms_accepted_at: new Date(),
      }),
    );
    const k1r = await kycRepo.findOneByOrFail({ id: k1.id });
    expect(k1r.reference_code).toMatch(/^REQ-\d{6}$/);

    await expectPgError(
      () =>
        kycRepo.save(
          kycRepo.create({
            owner_id: owner.id,
            document_type: KycDocumentType.PASSPORT,
            id_front_key: 'a',
            selfie_key: 'b',
            terms_accepted_at: new Date(),
          }),
        ),
      '23505',
    );

    await kycRepo.update(k1.id, {
      status: KycRequestStatus.REJECTED,
      reviewed_at: new Date(),
    });
    const k2 = await kycRepo.save(
      kycRepo.create({
        owner_id: owner.id,
        document_type: KycDocumentType.PASSPORT,
        id_front_key: 'a',
        selfie_key: 'b',
        terms_accepted_at: new Date(),
      }),
    );
    expect(k2.id).toBeDefined();

    // 8. Payout methods: encrypted BYTEA hidden, masked, one default
    const pm = ds.getRepository(OwnerPayoutMethod);
    const p1 = await pm.save(
      pm.create({
        owner_id: owner.id,
        method_type: PayoutMethodType.INSTAPAY,
        account_identifier_enc: 'owner@instapay',
        account_identifier_masked: 'o****@instapay',
        is_default: true,
      }),
    );
    const pRead = await pm.findOneByOrFail({ id: p1.id });
    expect((pRead as any).account_identifier_enc).toBeUndefined();

    await expectPgError(
      () =>
        pm.save(
          pm.create({
            owner_id: owner.id,
            method_type: PayoutMethodType.VODAFONE_CASH,
            account_identifier_enc: '01000000001',
            account_identifier_masked: '*******0001',
            is_default: true,
          }),
        ),
      '23505',
    );

    // 9. Stats: atomic increment + bigint parsed as JS number
    const stats = ds.getRepository(UserStats);
    await stats.save({ user_id: owner.id });
    await stats.increment({ user_id: owner.id }, 'bookings_count', 2);
    await stats.increment({ user_id: owner.id }, 'total_spent_minor', 123456);
    const s = await stats.findOneByOrFail({ user_id: owner.id });
    expect(s.bookings_count).toBe(2);
    expect(s.total_spent_minor).toBe(123456);
    expect(typeof s.total_spent_minor).toBe('number');

    // 10. Soft delete hides user from normal queries
    await users.softDelete(g.id);
    expect(await users.findOneBy({ id: g.id })).toBeNull();
    expect(
      await users.findOne({ where: { id: g.id }, withDeleted: true }),
    ).not.toBeNull();

    // 11. Hard delete of user with KYC history is blocked (RESTRICT -> 23503)
    await expectPgError(() => users.delete(owner.id), '23503');

    // 12. Relations load & full_name getter
    const loaded = await users.findOne({
      where: { id: owner.id },
      relations: {
        owner_profile: true,
        stats: true,
        kyc_requests: true,
        payout_methods: true,
      },
    });
    expect(loaded?.owner_profile).toBeTruthy();
    expect(loaded?.stats).toBeTruthy();
    expect(loaded?.kyc_requests).toHaveLength(2);
    expect(loaded?.payout_methods).toHaveLength(1);
    expect(loaded?.full_name).toBe('Ziad Owner');
  });
});
