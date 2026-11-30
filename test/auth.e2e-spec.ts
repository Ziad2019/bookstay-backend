import 'dotenv/config';
import 'reflect-metadata';
import { randomBytes } from 'crypto';
import * as bcrypt from 'bcrypt';
import {
  ClassSerializerInterceptor,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DatabaseExceptionFilter } from '../src/common/filters/database-exception.filter';
import { resetEncryptionKeyCache } from '../src/common/crypto/encryption.transformer';
import { generateTotpCode } from '../src/common/crypto/totp.util';
import { AuthService } from '../src/auth/auth.service';
import { AuthRedisService } from '../src/auth/services/auth-redis.service';
import { User } from '../src/modules/users/entities';
import { UserRole, UserStatus } from '../src/modules/users/enums/user.enums';
import { InitUnifiedSchema1700000000000 } from '../src/database/migrations/1700000000000-InitUnifiedSchema';

const TEST_DB = process.env.TEST_DB_NAME || 'bookstay_test';

describe('Auth & Users Security (Real Postgres + Redis e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let authService: AuthService;
  let authRedis: AuthRedisService;

  beforeAll(async () => {
    process.env.DB_NAME = TEST_DB;
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    resetEncryptionKeyCache();

    // Build fresh DB strictly from migration
    const migrationDs = new DataSource({
      type: 'postgres',
      host: process.env.DB_HOST || '127.0.0.1',
      port: Number(process.env.DB_PORT || 5432),
      username: process.env.DB_USERNAME || 'bookstay',
      password: process.env.DB_PASSWORD || 'bookstay_dev_pass',
      database: TEST_DB,
      migrations: [InitUnifiedSchema1700000000000],
      synchronize: false,
    });
    await migrationDs.initialize();
    await migrationDs.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrationDs.runMigrations();
    await migrationDs.destroy();

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.use(cookieParser());
    app.useGlobalFilters(new DatabaseExceptionFilter());
    app.useGlobalInterceptors(
      new ClassSerializerInterceptor(app.get(Reflector)),
    );
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();

    dataSource = app.get(DataSource);
    authService = app.get(AuthService);
    authRedis = app.get(AuthRedisService);
    await authRedis.clearRateLimits();
  }, 30000);

  afterAll(async () => {
    await authRedis?.clearRateLimits();
    await app?.close();
  });

  beforeEach(async () => {
    await authRedis.clearRateLimits();
  });

  it('public register cannot set role/status/badge and never returns secrets', async () => {
    // Attempt privilege escalation
    await request(app.getHttpServer())
      .post('/api/v1/users/register/client')
      .send({
        first_name: 'Bad',
        last_name: 'Actor',
        email: 'actor@example.com',
        phone: '01011111111',
        password: 'Password123',
        role: 'admin',
      })
      .expect(400);

    const res = await request(app.getHttpServer())
      .post('/api/v1/users/register/client')
      .send({
        first_name: 'Sara',
        last_name: 'Client',
        email: '  Sara.Client@Example.COM  ',
        phone: '01022222222',
        password: 'Password123',
      })
      .expect(201);

    expect(res.body.role).toBe(UserRole.CLIENT);
    expect(res.body.status).toBe(UserStatus.ACTIVE);
    expect(res.body.email).toBe('sara.client@example.com');
    expect(res.body.password_hash).toBeUndefined();
    expect(res.body.two_factor_secret_enc).toBeUndefined();

    // Case-insensitive duplicate email rejected with 409
    await request(app.getHttpServer())
      .post('/api/v1/users/register/client')
      .send({
        first_name: 'Sara2',
        last_name: 'Dup',
        email: 'SARA.CLIENT@example.com',
        phone: '01022222223',
        password: 'Password123',
      })
      .expect(409);
  });

  it('email login is case-insensitive, sets HttpOnly Secure SameSite=Strict cookie, rotates refresh tokens, and detects reuse', async () => {
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        identifier: 'SARA.CLIENT@EXAMPLE.COM',
        password: 'Password123',
      })
      .expect(200);

    expect(loginRes.body.access_token).toBeDefined();
    expect(loginRes.body.refresh_token).toBeDefined();
    const cookies = loginRes.headers['set-cookie'] as unknown as string[];
    const rtCookie = cookies.find((c) => c.startsWith('refresh_token='));
    expect(rtCookie).toBeDefined();
    expect(rtCookie).toContain('HttpOnly');
    expect(rtCookie).toContain('Secure');
    expect(rtCookie).toContain('SameSite=Strict');

    const rt1 = loginRes.body.refresh_token as string;

    // 1. Rotate rt1 -> rt2
    const refresh1 = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refresh_token: rt1 })
      .expect(200);

    const rt2 = refresh1.body.refresh_token as string;
    expect(rt2).toBeDefined();
    expect(rt2).not.toBe(rt1);

    // 2. Replay rt1 (reuse attack!) -> 401 AND revokes entire family (including rt2)
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refresh_token: rt1 })
      .expect(401);

    // 3. rt2 must now ALSO be rejected because the family was revoked
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refresh_token: rt2 })
      .expect(401);
  });

  it('Google-only account cannot password-login and refuses silent merge onto password account', async () => {
    // Google login creates Google-only user (password_hash = null, phone = null)
    const googleRes = await authService.handleGoogleLogin({
      google_id: 'google-uid-999',
      email: 'GoogleOnly@Example.COM',
      first_name: 'Goo',
      last_name: 'Gle',
    });
    expect(googleRes.user.email).toBe('googleonly@example.com');
    expect(googleRes.user.phone).toBeNull();

    // Password login against Google-only account returns generic 401
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        identifier: 'googleonly@example.com',
        password: 'AnyPassword123',
      })
      .expect(401);

    // Attempting Google login with existing password account email must NOT silently auto-merge
    await expect(
      authService.handleGoogleLogin({
        google_id: 'google-uid-hijack',
        email: 'sara.client@example.com',
        first_name: 'Hijack',
        last_name: 'Attempt',
      }),
    ).rejects.toThrow(/already exists/i);
  });

  it('suspended user is rejected at login, access token fails, and refresh token is revoked', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/users/register/client')
      .send({
        first_name: 'Suspend',
        last_name: 'Me',
        email: 'suspend@example.com',
        phone: '01033333333',
        password: 'Password123',
      })
      .expect(201);

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        identifier: 'suspend@example.com',
        password: 'Password123',
      })
      .expect(200);

    const { access_token, refresh_token, user } = loginRes.body;

    // Suspend user in DB
    await dataSource
      .getRepository(User)
      .update(user.id, { status: UserStatus.SUSPENDED });

    // Existing access token is rejected on /auth/me (re-checks status)
    await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${access_token}`)
      .expect(403);

    // Refresh token was revoked immediately
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refresh_token })
      .expect(401);

    // Fresh password login is rejected with 403
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        identifier: 'suspend@example.com',
        password: 'Password123',
      })
      .expect(403);
  });

  it('transparently rehashes legacy bcrypt password to Argon2id on login', async () => {
    const bcryptHash = await bcrypt.hash('LegacyPass123', 10);
    const repo = dataSource.getRepository(User);
    const legacy = await repo.save(
      repo.create({
        role: UserRole.CLIENT,
        status: UserStatus.ACTIVE,
        first_name: 'Legacy',
        last_name: 'User',
        email: 'legacy@example.com',
        phone: '01044444444',
        password_hash: bcryptHash,
      }),
    );

    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        identifier: 'legacy@example.com',
        password: 'LegacyPass123',
      })
      .expect(200);

    const reloaded = await repo
      .createQueryBuilder('u')
      .addSelect('u.password_hash')
      .where('u.id = :id', { id: legacy.id })
      .getOne();
    expect(reloaded?.password_hash?.startsWith('$argon2id$')).toBe(true);
  });

  it('owner KYC registration creates pending_review owner with DB reference code, signed URLs, and TOTP 2FA works', async () => {
    const regRes = await request(app.getHttpServer())
      .post('/api/v1/users/register/owner-kyc')
      .send({
        first_name: 'Omar',
        last_name: 'Host',
        email: 'omar.host@example.com',
        phone: '01055555555',
        password: 'Password123',
        national_id_type: 'national_id',
        national_id_number: '29805121234567',
        id_front_key: 'kyc/omar/front.jpg',
        id_back_key: 'kyc/omar/back.jpg',
        selfie_key: 'kyc/omar/selfie.jpg',
        governorate: 'Damietta',
        city: 'Ras El Bar',
        detailed_address: 'Street 51',
        payout_methods: [
          { method_type: 'instapay', account_identifier: 'omar@instapay' },
        ],
        terms_accepted: true,
      })
      .expect(201);

    expect(regRes.body.user.role).toBe(UserRole.OWNER);
    expect(regRes.body.user.status).toBe(UserStatus.PENDING_REVIEW);
    expect(regRes.body.kyc_request_code).toMatch(/^REQ-\d{6}$/);

    // Login as pending_review owner -> view profile -> signed URLs, no raw keys, no _enc
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        identifier: 'omar.host@example.com',
        password: 'Password123',
      })
      .expect(200);

    const meRes = await request(app.getHttpServer())
      .get('/api/v1/users/me')
      .set('Authorization', `Bearer ${loginRes.body.access_token}`)
      .expect(200);

    expect(meRes.body.password_hash).toBeUndefined();
    expect(meRes.body.two_factor_secret_enc).toBeUndefined();
    expect(meRes.body.owner_profile.national_id_enc).toBeUndefined();
    expect(meRes.body.owner_profile.national_id_masked).toBe('**********4567');
    expect(meRes.body.owner_profile.response_rate_pct).toBeNull();
    expect(meRes.body.kyc_requests[0].id_front_url).toContain('sig=');
    expect(meRes.body.kyc_requests[0].id_front_key).toBeUndefined();

    // Setup and enable TOTP 2FA
    const setupRes = await request(app.getHttpServer())
      .post('/api/v1/auth/2fa/totp/setup')
      .set('Authorization', `Bearer ${loginRes.body.access_token}`)
      .expect(200);

    const secretMatch = /secret=([A-Z2-7]+)/.exec(setupRes.body.otpauth_uri);
    expect(secretMatch).not.toBeNull();
    const secret = secretMatch![1];
    const liveCode = generateTotpCode(secret);

    await request(app.getHttpServer())
      .post('/api/v1/auth/2fa/totp/enable')
      .set('Authorization', `Bearer ${loginRes.body.access_token}`)
      .send({ totp_code: liveCode })
      .expect(200);

    // Login now requires 2FA
    const login2fa = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        identifier: 'omar.host@example.com',
        password: 'Password123',
      })
      .expect(200);

    expect(login2fa.body.requires_2fa).toBe(true);
    expect(login2fa.body.method).toBe('totp');

    const verify2fa = await request(app.getHttpServer())
      .post('/api/v1/auth/2fa/verify')
      .send({
        temp_token: login2fa.body.temp_token,
        otp_code: generateTotpCode(secret),
      })
      .expect(200);

    expect(verify2fa.body.access_token).toBeDefined();
  });

  it('enforces sliding-window rate limit on login (returns 429)', async () => {
    for (let i = 0; i < 10; i++) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          identifier: 'nobody@example.com',
          password: 'WrongPassword1',
        })
        .expect(401);
    }

    // 11th request within 60s window must be rate-limited
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        identifier: 'nobody@example.com',
        password: 'WrongPassword1',
      })
      .expect(429);
  });
});
