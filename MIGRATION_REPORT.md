# Migration Report — Users & Auth Modules (Unified Schema)

## 1. Summary of Changes

### Phase 0 — Audit
- Audited `schema.sql`, the reference module (`bookstay-users-module`), and the entire `bookstay-backend` codebase.
- Verified local Postgres tables had **0 rows** (no production/real data), so no data-backfill migration was required.
- Documented all affected files and the 19 known issues in `MIGRATION_AUDIT.md`.

### Phase 1 — Database Layer
- **Raw-SQL Migration:** Added `src/database/data-source.ts` and `src/database/migrations/1700000000000-InitUnifiedSchema.ts`, executing `schema.sql` verbatim (never modifying `schema.sql`).
- **Disabled `synchronize`:** Set `synchronize: false` permanently in `src/config/database.config.ts`.
- **Entities Rewritten / Aligned:**
  - `src/modules/users/entities/user.entity.ts`: Auth + identity only (`citext` email, nullable `phone`, nullable `password_hash`, `two_factor_secret_enc` BYTEA, `preferred_lang`, `preferred_currency`, `@DeleteDateColumn` `deleted_at`, `@BeforeInsert`/`@BeforeUpdate` normalization, `enumName` matching Postgres types, `full_name` getter).
  - `src/modules/users/entities/owner-profile.entity.ts`: 1:1 owner extension (`governorate`, `city`, `detailed_address`, `national_id_type`, `national_id_enc` BYTEA, `national_id_masked`, `tax_number`, nullable `response_rate_pct` and `response_time_mins`, `kyc_verified_at`), fixed relative imports.
  - `src/modules/users/entities/user-stats.entity.ts`: 1:1 denormalized counters (`bookings_count`, `total_spent_minor` BIGINT with `bigintTransformer`, `avg_rating`, `reviews_count`), fixed relative imports.
  - `src/modules/users/entities/owner-kyc-request.entity.ts`: `id_front_key`, nullable `id_back_key`, `selfie_key`, `tax_document_key`, DB-sequence `reference_code` (`insert: false, update: false`), `onDelete: 'RESTRICT'`, `uq_one_open_kyc` partial unique index.
  - `src/modules/users/entities/owner-payout-method.entity.ts`: BYTEA `account_identifier_enc` / `iban_enc`, `onDelete: 'RESTRICT'`, `enumName: 'payout_method_type'`, `uq_one_default_payout` partial unique index.
- **Encryption & Utilities:**
  - Replaced legacy hex-text `EncryptionTransformer` with BYTEA AES-256-GCM `encryptedStringTransformer` (`src/common/crypto/encryption.transformer.ts`, layout `[1B key version][12B IV][16B GCM tag][ciphertext]`, 32-byte base64 `ENCRYPTION_KEY`, preserves `undefined` for partial updates).
  - Added `src/common/crypto/password.util.ts` (Argon2id + transparent bcrypt rehash), `src/common/crypto/totp.util.ts` (RFC 6238 TOTP), `src/common/utils/signed-url.util.ts` (short-lived HMAC signed URLs for private KYC object keys), and `src/common/utils/mask.util.ts` (`maskTail`).
  - Updated `src/common/filters/database-exception.filter.ts` to also map `23514` (check constraint violation) to `400`.
  - Documented `ENCRYPTION_KEY` (with `openssl rand -base64 32` hint) and other env vars in `.env.example`.

### Phase 2 — Users Service, DTOs & Controller
- Updated `UsersService` (`src/modules/users/users.service.ts`) to:
  - Split client/owner registration across `users`, `owner_profiles`, and `user_stats` inside transactions.
  - Hard-code `role = CLIENT` (`status = ACTIVE`) for public client signup and `role = OWNER` (`status = PENDING_REVIEW`) for owner KYC signup.
  - Rely on DB sequence `kyc_reference_seq` for `reference_code` (removed app-level `count + 1` logic).
  - Return short-lived signed URLs (`id_front_url`, `id_back_url`, `selfie_url`, `tax_document_url`) and strip raw `*_key` columns from API responses.
  - Enforce transactional default payout switching (`setDefaultPayoutMethod`), `23505` -> `409 Conflict` mapping, owner-only validation on address fields in `updateProfile`, soft delete (`softDeleteUser`), atomic stats increments (`incrementUserStats`), and `kyc_verified_at` timestamping on KYC approval.
- Updated `UsersController` (`src/modules/users/users.controller.ts`) with `JwtAuthGuard`, `RolesGuard`, `@Roles(...)`, `@Public()`, `@CurrentUser()`, and `RateLimitGuard` on registration endpoints (removed insecure `x-user-id` header fallback).
- Updated DTOs (`create-client.dto.ts`, `register-owner-kyc.dto.ts`, `update-user-profile.dto.ts`) and Swagger decorators.

### Phase 3 — Auth Hardening
- **Argon2id + Bcrypt Rehash:** All new passwords hash with Argon2id; existing bcrypt hashes transparently rehash to Argon2id on successful login.
- **Redis Refresh Token Families & Reuse Detection:** Replaced non-schema Postgres `refresh_tokens` and `otp_verifications` tables with `AuthRedisService` (`src/auth/services/auth-redis.service.ts`). Refresh tokens are stored in Redis only as SHA-256 hashes with family tracking; replaying a previously used token immediately revokes the entire token family.
- **Cookies & Serialization:** Enabled `cookie-parser` and global `ClassSerializerInterceptor` in `src/main.ts`. Login/refresh/OTP/Google/2FA endpoints set `refresh_token` as an `HttpOnly; Secure; SameSite=Strict` cookie (7-day default expiry); access tokens remain 15 minutes.
- **Account Status & Revocation:** `AuthService` and `JwtStrategy` reject `SUSPENDED`, `REJECTED`, `INACTIVE`, and soft-deleted users and immediately revoke all their refresh tokens. Admin status changes to blocked states and user soft-deletes also immediately revoke all refresh tokens.
- **TOTP 2FA (Owner/Admin):** Added `POST /api/v1/auth/2fa/totp/setup` and `POST /api/v1/auth/2fa/totp/enable`; secret is stored encrypted in `users.two_factor_secret_enc` (BYTEA, `select: false`, `@Exclude()`) and never logged or returned after setup.
- **Google OAuth:** Creates Google-only accounts (`password_hash: null`, `phone: null`) and refuses silent auto-merge if the email already belongs to an existing password account (`409 Conflict`).
- **Sliding-Window Rate Limiting:** Added `RateLimitGuard` backed by Redis Sorted Sets on login, registration, OTP, 2FA, and password reset endpoints (returns `429 Too Many Requests`).

### Phase 4 — Tests
- Ported all 24 unified-schema checks from `bookstay-users-module/test/users.e2e.ts` to `test/users.e2e-spec.ts` against real Postgres built strictly from the SQL migration.
- Added `test/auth.e2e-spec.ts` testing privilege escalation prevention, case-insensitive email, `HttpOnly; Secure; SameSite=Strict` refresh cookie, refresh rotation + reuse family revocation, Google-only login & no silent auto-merge, suspended-user rejection + revocation, legacy bcrypt -> Argon2id transparent rehash, owner KYC signed URLs + TOTP 2FA, and sliding-window `429` rate limiting.
- Updated unit tests (`users.service.spec.ts`, `users.controller.spec.ts`, `register-owner-kyc.dto.spec.ts`).

---

## 2. What Was Already Fine

- `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })` was already configured globally in `src/main.ts`.
- `CreateClientDto` did not expose `role`, `status`, or `badge`.
- `findByEmailOrPhoneForAuth` already used `.addSelect('user.password_hash')`.
- `UsersService.registerOwnerWithKyc` already set `status: UserStatus.PENDING_REVIEW`.
- `UsersService.reviewOwnerKycRequest` already prevented re-reviewing finalized (`APPROVED`/`REJECTED`) requests.
- `OwnerKycRequest` and `UserStats` / `OwnerProfile` entity files were already partially scaffolded from the reference module (only import paths and `owner-kyc-request.entity.ts` sync needed fixing).

---

## 3. Breaking API Changes

1. **Removed `withdrawable_balance` from `User`:** Balances are derived from the double-entry ledger (`owner_balances` view), never stored on `users`.
2. **Split User Response Shape:** Owner address/KYC/response metrics moved under `user.owner_profile` (`governorate`, `city`, `detailed_address`, `national_id_type`, `national_id_masked`, `tax_number`, `response_rate_pct`, `response_time_mins`, `kyc_verified_at`), and counters moved under `user.stats` (`bookings_count`, `total_spent_minor`, `avg_rating`, `reviews_count`).
3. **Host Card Field Rename:** `GET /api/v1/users/hosts/:ownerId` now returns `response_rate_pct` (nullable, `null` for new owners instead of `100`) and `reviews_count`.
4. **Client Registration DTO (`POST /api/v1/users/register/client`):** Removed `city` (owner-only field on `owner_profiles`).
5. **Owner KYC Registration DTO (`POST /api/v1/users/register/owner-kyc`):** Renamed `id_front_url` -> `id_front_key`, `id_back_url` -> `id_back_key` (now optional/null for passports), `selfie_with_id_url` -> `selfie_key`, `tax_document_url` -> `tax_document_key`.
6. **KYC Responses:** Raw `*_key` fields are no longer returned; responses expose short-lived signed URLs (`id_front_url`, `id_back_url`, `selfie_url`, `tax_document_url`).
7. **Auth Guards Enforced on Users/Admin Routes:** `/api/v1/users/me*` and `/api/v1/admin/*` now require a valid JWT Bearer token (and appropriate role); the temporary `x-user-id` header bypass was removed.
8. **Encryption Key Format:** `ENCRYPTION_KEY` must now be a **32-byte base64** string (`openssl rand -base64 32`), replacing the old 64-character hex format.

---

## 4. Intentionally Untouched

- `schema.sql` — untouched (single source of truth).
- No other domain modules exist in `src/modules/` yet (properties, bookings, payments, ledger, messaging, reviews, disputes).
- Root `src/app.controller.ts` and `src/app.service.ts` health check behavior unchanged.

---

## 5. Verification Commands

```bash
# 1. Start Postgres 16 & Redis 7
docker compose up -d postgres redis

# 2. Run the unified schema SQL migration (synchronize is false)
npm run migration:run

# 3. Type-check / build and lint
npm run build
npm run lint

# 4. Run unit tests
npm test

# 5. Run real-Postgres + Redis e2e tests (uses bookstay_test DB)
npm run test:e2e
```
