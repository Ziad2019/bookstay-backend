# Migration Audit — Users & Auth Modules (Unified Schema)

## 0. Current State Summary

- **Source of truth:** `schema.sql` (PostgreSQL 16) is present in the repository root.
- **Database state:** Local Docker PostgreSQL (`bookstay-postgres-1`, `bookstay_db`) currently has 5 old tables (`users`, `owner_kyc_requests`, `owner_payout_methods`, `refresh_tokens`, `otp_verifications`), all with **0 rows** — no real data exists, so no data-backfill migration is needed.
- **Redis state:** Local Docker Redis (`bookstay-redis-1`, `127.0.0.1:6379`) is running and healthy.
- **Repo conventions:**
  - Feature modules live in `src/modules/<module>/` (note: `auth` currently lives at `src/auth/`; we keep its path to avoid unnecessary churn).
  - Property naming convention across entities, DTOs, and API responses is `snake_case`, matching `schema.sql` column names directly.
  - Shared code lives in `src/common/`, DB config in `src/config/database.config.ts`.
  - Backend runs on port `5001` with TypeORM + Passport + Vitest.
- **Partial prior copy detected:** Some files from `bookstay-users-module` (`owner-profile.entity.ts`, `user-stats.entity.ts`, `owner-kyc-request.entity.ts`, `src/common/crypto/encryption.transformer.ts`, `src/common/utils/mask.util.ts`, `src/common/transformers/numeric.transformer.ts`, `user.enums.ts`) were partially copied into the working tree, leaving broken imports (`../../common/...` instead of `../../../common/...`), deleted `masking.util.ts`, and an overwritten `tsconfig.json` that removed `vitest/globals`.

---

## 1. File-by-File Impact Table

| File | What's Affected | Change Needed |
|---|---|---|
| `tsconfig.json` | Overwritten with minimal config missing `vitest/globals`, `declaration`, `sourceMap` | Restore original NestJS + Vitest compiler options |
| `src/config/database.config.ts` | Uses `synchronize: NODE_ENV !== 'production'`, no migration config | Set `synchronize: false`, register migrations & `DataSource` config (`src/database/data-source.ts`) |
| `src/database/migrations/*` | No SQL migrations exist | Add initial raw-SQL migration executing `schema.sql` |
| `src/common/transformers/encryption.transformer.ts` | Old text-based hex AES-GCM transformer (incompatible with `BYTEA` + base64 key) | Remove old text transformer; use `src/common/crypto/encryption.transformer.ts` (`encryptedStringTransformer`) |
| `src/common/crypto/encryption.transformer.ts` | BYTEA AES-256-GCM transformer (key version + IV + tag + ciphertext, base64 32-byte key) | Keep; add helper to reset cached key for tests |
| `src/common/transformers/numeric.transformer.ts` | Already updated with `numericTransformer` and `bigintTransformer` | Keep |
| `src/common/utils/mask.util.ts` | Replaces deleted `masking.util.ts`; provides `maskTail` | Keep and update all callers (`users.service.ts`, tests) |
| `src/common/filters/database-exception.filter.ts` | Handles `23505`, `23503`, `23P01`, `22P02` | Also handle `23514` (check constraint violation -> 400) |
| `src/modules/users/enums/user.enums.ts` | Already has `PROPERTY_MANAGER` and `OPEN_KYC_STATUSES` | Keep |
| `src/modules/users/entities/user.entity.ts` | Still old schema: has `governorate`, `city`, `detailed_address`, `national_id_*`, `tax_number`, `response_rate`, `response_time_mins`, `withdrawable_balance`, `total_spent`, `bookings_count`, `avg_rating`; missing `two_factor_secret_enc`, `preferred_lang`, `preferred_currency`, `deleted_at`, `owner_profile`, `stats`, `enumName`, `@BeforeInsert`/`@BeforeUpdate` normalization | Rewrite to match `schema.sql` `users` table exactly |
| `src/modules/users/entities/owner-profile.entity.ts` | Wrong relative imports (`../../common/...` instead of `../../../common/...`) | Fix import paths |
| `src/modules/users/entities/user-stats.entity.ts` | Wrong relative import (`../../common/...` instead of `../../../common/...`) | Fix import path |
| `src/modules/users/entities/owner-kyc-request.entity.ts` | Already matches `schema.sql` (`*_key`, `insert/update: false` on `reference_code`, `RESTRICT`, `enumName`) | Verify and keep |
| `src/modules/users/entities/owner-payout-method.entity.ts` | Still old schema: `text` columns, `EncryptionTransformer`, `onDelete: 'CASCADE'`, missing `enumName: 'payout_method_type'` | Rewrite to `BYTEA`, `encryptedStringTransformer`, `onDelete: 'RESTRICT'`, `enumName: 'payout_method_type'` |
| `src/modules/users/users.module.ts` | Only registers `[User, OwnerKycRequest, OwnerPayoutMethod]` | Register all 5 entities: `[User, OwnerProfile, UserStats, OwnerKycRequest, OwnerPayoutMethod]` |
| `src/modules/users/users.service.ts` | Writes owner/stats fields to `users`; generates `reference_code` in app code; uses `bcrypt`; uses `id_*_url`; queries `u.city`, `u.total_spent`, `u.bookings_count`, `u.avg_rating`; uses `masking.util` | Split writes across `users` + `owner_profiles` + `user_stats`; use DB-generated `reference_code`; use `id_*_key` + signed URL helper; Argon2id hashing; join `owner_profile` + `stats` on reads/filters/sorts; translate `23505` -> 409; soft-delete support; atomic `stats` updates |
| `src/modules/users/users.controller.ts` | Missing auth guards on `/users/me` and `/admin/*`; accepts `x-user-id` header | Wire `JwtAuthGuard` + `RolesGuard` on protected/admin routes; keep public routes `@Public()`; keep response serialization safe |
| `src/modules/users/dto/create-client.dto.ts` | Has optional `city` (moved to `owner_profiles`) | Remove `city` from `CreateClientDto` (or keep strictly client identity fields); ensure no `role`/`status`/`badge` |
| `src/modules/users/dto/register-owner-kyc.dto.ts` | Uses `id_front_url`, `id_back_url` (required), `selfie_with_id_url`, `tax_document_url` | Migrate to `id_front_key`, `id_back_key` (optional/nullable for passports), `selfie_key`, `tax_document_key` |
| `src/modules/users/dto/update-user-profile.dto.ts` | Mixes user + owner fields (`governorate`, `city`, `detailed_address`) | Split / apply owner-only fields only for `OWNER` role; add `preferred_lang`, `preferred_currency` |
| `src/modules/users/dto/admin-users.dto.ts` | `sort_by` supports `total_spent`, `bookings_count`, `rating` | Map sorts to `user_stats` (`total_spent_minor`, `bookings_count`, `avg_rating`) and `city` filter to `owner_profiles.city` |
| `src/auth/auth.service.ts` | Uses `bcrypt` only; stores refresh tokens & OTPs in Postgres tables not in `schema.sql`; no refresh reuse/family revocation; auto-merges Google login by email without proof; allows non-active users (except `SUSPENDED`) to login; lacks TOTP 2FA secret handling; synthetic phone on Google login | Upgrade to Argon2id + transparent bcrypt rehash; move refresh token store (SHA-256 hash + family reuse detection) & OTPs to Redis; reject `SUSPENDED`/`REJECTED`/`INACTIVE`/soft-deleted users and revoke refresh tokens; store `two_factor_secret_enc` (TOTP); do not silently merge Google with existing password accounts; normalize email everywhere; allow `phone: null` for Google users |
| `src/auth/auth.controller.ts` | Does not set/read `HttpOnly; Secure; SameSite=Strict` cookie for refresh token; no rate limiting | Set/clear refresh cookie (`HttpOnly; Secure; SameSite=Strict`, 7-day expiry); add sliding-window rate limiting on login/register/OTP/forgot-password; add TOTP 2FA setup/enable endpoints |
| `src/auth/strategies/jwt.strategy.ts` | Only rejects `SUSPENDED` users | Reject any non-`ACTIVE` (except allowed `PENDING_REVIEW` owner session) or soft-deleted user (`SUSPENDED`, `REJECTED`, `INACTIVE`, `deleted_at != null`) |
| `src/auth/strategies/jwt-refresh.strategy.ts` | Only reads body / Bearer header | Also read `refresh_token` from `HttpOnly` cookie |
| `src/auth/auth.module.ts` | Imports `OtpVerification` & `RefreshToken` TypeORM entities | Remove non-schema TypeORM entities; register Redis store & rate-limiter services |
| `src/auth/entities/refresh-token.entity.ts` & `otp-verification.entity.ts` | Tables do not exist in `schema.sql` | Remove TypeORM entity usage (replaced by Redis store per SDD) |
| `src/main.ts` | Missing `cookie-parser` and global `ClassSerializerInterceptor` | Enable `cookie-parser` and global `ClassSerializerInterceptor` |
| `.env.example` | Currently empty | Document required env vars including `ENCRYPTION_KEY` with `openssl rand -base64 32` hint |
| `src/modules/users/users.service.spec.ts` & `register-owner-kyc.dto.spec.ts` | Reference old `masking.util`, `EncryptionTransformer`, `id_*_url`, `response_rate` | Update to new schema, `maskTail`, `encryptedStringTransformer`, `id_*_key`, `owner_profile` |
| `test/users.e2e-spec.ts` & `test/auth.e2e-spec.ts` | Missing real-Postgres e2e tests | Port reference `users.e2e.ts` (24 checks) and add comprehensive Auth e2e tests against real Postgres built from migration |

---

## 2. Audit of the 19 Known Problems

| # | Problem | Status in Current Code |
|---|---|---|
| 1 | Wrong relative import for transformer (`'../../common/...'` vs `'../../../common/...'`) | **PRESENT** — `owner-profile.entity.ts` and `user-stats.entity.ts` import `'../../common/...'` (should be `'../../../common/...'`). |
| 2 | Duplicate entity files | **NOT PRESENT** — No duplicate entity files; however there is a duplicate encryption transformer (`src/common/transformers/encryption.transformer.ts` vs `src/common/crypto/encryption.transformer.ts`) and an empty `src/modules/users/dto/update-profile.dto.ts`. |
| 3 | Missing partial unique indexes (default payout, open KYC) | **PRESENT** — No SQL migration exists yet; `owner-kyc-request.entity.ts` lacks DB migration enforcing `uq_one_open_kyc` and `uq_one_default_payout`. |
| 4 | Balance/stat columns stored and mutated on `users` | **PRESENT** — `user.entity.ts` still has `withdrawable_balance`, `total_spent`, `bookings_count`, `avg_rating`. |
| 5 | `onDelete: 'CASCADE'` on financial/legal records (KYC, payout methods) | **PRESENT** — `owner-payout-method.entity.ts` still has `onDelete: 'CASCADE'`; `user.entity.ts` lacks `@DeleteDateColumn` for soft delete. |
| 6 | `response_rate` default of 100 for new owners | **PRESENT** — `user.entity.ts` has `response_rate` with `default: 100.0` and `response_time_mins` with `default: 60`. |
| 7 | `reference_code` generated in application code | **PRESENT** — `users.service.ts` builds `REQ-${count + 1}` with an advisory lock instead of using DB `kyc_reference_seq`. |
| 8 | Default `status = ACTIVE` applied to owners | **PARTIALLY PRESENT** — `users.service.ts` explicitly sets `PENDING_REVIEW` on owner KYC signup, but entity default is `ACTIVE` (acceptable for clients, must remain enforced for owners). |
| 9 | `synchronize: true` anywhere | **PRESENT** — `src/config/database.config.ts` sets `synchronize: config.get<string>('NODE_ENV') !== 'production'`. |
| 10 | Privilege escalation on public registration | **CHECKED / SAFE IN DTOs, HARDEN GUARDS** — `CreateClientDto` doesn't expose `role`/`status`/`badge` and `ValidationPipe` has `whitelist: true, forbidNonWhitelisted: true`, and `createClient` hard-codes `UserRole.CLIENT`. However `users.controller.ts` lacks `JwtAuthGuard` + `RolesGuard` on `/admin/*` and `/users/me` endpoints! |
| 11 | Login query `addSelect('u.password_hash')` & null `password_hash` handling | **PARTIALLY PRESENT** — `findByEmailOrPhoneForAuth` uses `addSelect('user.password_hash')` and `validateUserByPassword` returns `null` if `!user.password_hash`, which produces generic 401. Need to ensure `citext` email lookup and soft-delete / status checks are consistent. |
| 12 | Password hashing must be Argon2id (with transparent bcrypt rehash) | **PRESENT** — Both `users.service.ts` and `auth.service.ts` use `bcrypt` only. |
| 13 | Refresh tokens: rotate on every use, `HttpOnly; Secure; SameSite=Strict` cookie, 7d expiry, SHA-256 hash in Redis, reuse detection (family revocation), 15m access token | **PRESENT** — Currently stored in Postgres `refresh_tokens` table (not in `schema.sql`), no cookie set, no reuse detection / family revocation. |
| 14 | Suspended / rejected / inactive / soft-deleted users rejected at login & refresh revoked; JWT strategy re-checks status | **PRESENT** — Only `SUSPENDED` is checked; `REJECTED`, `INACTIVE`, and soft-deleted users are not rejected, and revoking refresh tokens on suspension is missing. |
| 15 | Email normalized (trim + lowercase) on every entry point | **PARTIALLY PRESENT** — Done in most places, missing `@BeforeInsert`/`@BeforeUpdate` entity hook and needs consistency across all auth entry points. |
| 16 | Serialization (`ClassSerializerInterceptor` active, no secrets/encrypted/unmasked values returned) | **PARTIALLY PRESENT** — Controller-level `@UseInterceptors(ClassSerializerInterceptor)` exists, but global interceptor is not enabled in `main.ts`; `owner_kyc_requests` returns raw `id_*_key` instead of signed URLs. |
| 17 | Rate limiting on login / register / OTP / forgot-password | **PRESENT** — No rate limiting implemented. |
| 18 | 2FA (Owner/Admin): TOTP secret in `two_factor_secret_enc`, never logged/returned after setup | **PRESENT** — `two_factor_secret_enc` is missing; 2FA currently only uses SMS OTP. |
| 19 | Google login: link by `google_id`; if email exists as password account, require proof (don't auto-merge silently) | **PRESENT** — `auth.service.ts` silently merges `google_id` onto an existing password account matching by `email`. |

---

## 3. Dependencies Outside Users / Auth

- `src/app.module.ts` — imports `UsersModule` and `AuthModule`.
- `src/main.ts` — global pipes, filters, Swagger, needs `cookie-parser` + global `ClassSerializerInterceptor`.
- `src/config/database.config.ts` — TypeORM connection configuration.
- `test/app.e2e-spec.ts` — boots `AppModule`.
- **No other domain modules** (properties, bookings, payments, etc.) exist in `src/modules/` yet, so no external modules reference removed `User` fields.
