-- =====================================================================
-- Bookstay — Unified PostgreSQL 16 Schema (single source of truth)
-- Aligned with SRS v1.2 / SDD v1.2, with review fixes applied:
--   1. users split: users (auth) / owner_profiles / user_stats
--   2. ALL money in minor units (BIGINT); rates in basis points (INT)
--   3. Real double-entry ledger (accounts / transactions / entries)
--      + owner balance DERIVED from ledger, never stored as a column
--   4. conversations table (pre-booking inquiries, MSG-03)
--   5. two-way reviews: UNIQUE (booking_id, reviewer_id)
--   6. property_managers (delegated permissions)
--   7. Partial unique indexes: one default payout / one open KYC
--   8. Overlap protection: GiST (booking vs booking) + advisory-lock
--      triggers (booking vs owner/iCal block)
--   9. Append-only enforcement via triggers
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS citext;

-- ---------------------------------------------------------------------
-- ENUMS
-- ---------------------------------------------------------------------
CREATE TYPE user_role            AS ENUM ('client','owner','property_manager','admin');
CREATE TYPE user_status          AS ENUM ('pending_review','active','inactive','suspended','rejected');
CREATE TYPE user_badge           AS ENUM ('none','verified','vip');
CREATE TYPE kyc_doc_type         AS ENUM ('national_id','passport');
CREATE TYPE kyc_status           AS ENUM ('pending_review','under_review','needs_documents','approved','rejected');
CREATE TYPE payout_method_type   AS ENUM ('bank_account','instapay','vodafone_cash');
CREATE TYPE property_status      AS ENUM ('draft','pending_review','published','suspended');
CREATE TYPE unit_type            AS ENUM ('apartment','villa','chalet','farm');
CREATE TYPE cancellation_policy  AS ENUM ('flexible','moderate','strict');
CREATE TYPE booking_status       AS ENUM ('pending_payment','pending_owner_approval','confirmed',
                                          'checked_in','completed','cancelled','rejected',
                                          'expired','disputed');
CREATE TYPE block_source         AS ENUM ('owner','ical');
CREATE TYPE payment_status       AS ENUM ('pending','succeeded','failed');
CREATE TYPE payment_gateway      AS ENUM ('fawry','myfatoorah','paymob');
CREATE TYPE refund_status        AS ENUM ('pending','succeeded','failed');
CREATE TYPE payout_status        AS ENUM ('requested','processing','paid','failed');
CREATE TYPE ledger_account_type  AS ENUM ('gateway_clearing','platform_revenue',
                                          'owner_payable','client_refundable');
CREATE TYPE entry_direction      AS ENUM ('debit','credit');
CREATE TYPE dispute_status       AS ENUM ('open','under_review','resolved_full_refund',
                                          'resolved_partial_refund','rejected');
CREATE TYPE dispute_category     AS ENUM ('checkin_issue','property_mismatch','damage',
                                          'cleanliness','fraud','other');
CREATE TYPE notification_channel AS ENUM ('whatsapp','sms','email','in_app');

-- ---------------------------------------------------------------------
-- HELPERS
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END; $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END; $$ LANGUAGE plpgsql;

CREATE SEQUENCE kyc_reference_seq;
CREATE SEQUENCE booking_code_seq START 100001;

-- ---------------------------------------------------------------------
-- REGIONS (money rules live here; invariant enforced in DB)
-- ---------------------------------------------------------------------
CREATE TABLE regions (
  id                      SERIAL PRIMARY KEY,
  code                    VARCHAR(20)  NOT NULL UNIQUE,         -- 'ras-el-bar'
  name_ar                 VARCHAR(100) NOT NULL,
  name_en                 VARCHAR(100) NOT NULL,
  country_code            CHAR(2)      NOT NULL,
  currency                CHAR(3)      NOT NULL,                -- EGP / SAR / AED
  gateway                 payment_gateway NOT NULL DEFAULT 'fawry',
  owner_commission_bps    INT NOT NULL CHECK (owner_commission_bps BETWEEN 0 AND 10000),
  client_fee_bps          INT NOT NULL CHECK (client_fee_bps BETWEEN 0 AND 10000),
  min_deposit_bps         INT NOT NULL CHECK (min_deposit_bps BETWEEN 0 AND 10000),
  payment_ttl_minutes     INT NOT NULL DEFAULT 30,
  approval_ttl_peak_hours INT NOT NULL DEFAULT 4,
  approval_ttl_off_hours  INT NOT NULL DEFAULT 12,
  is_active               BOOLEAN NOT NULL DEFAULT true,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- PAY-08: Deposit >= Owner Commission + Client Service Fee
  CONSTRAINT deposit_covers_fees CHECK (min_deposit_bps >= owner_commission_bps + client_fee_bps)
);
CREATE TRIGGER trg_regions_upd BEFORE UPDATE ON regions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------
-- USERS (auth + identity only)
-- ---------------------------------------------------------------------
CREATE TABLE users (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role                 user_role   NOT NULL DEFAULT 'client',
  status               user_status NOT NULL DEFAULT 'active',
  badge                user_badge  NOT NULL DEFAULT 'none',
  first_name           VARCHAR(80)  NOT NULL,
  last_name            VARCHAR(80)  NOT NULL,
  email                CITEXT       NOT NULL UNIQUE,            -- case-insensitive
  phone                VARCHAR(20)  UNIQUE,
  is_phone_verified    BOOLEAN NOT NULL DEFAULT false,
  backup_phone         VARCHAR(20),
  password_hash        VARCHAR(255),                            -- NULL for Google-only accounts
  google_id            VARCHAR(120) UNIQUE,
  two_factor_enabled   BOOLEAN NOT NULL DEFAULT false,
  two_factor_secret_enc BYTEA,                                  -- AES-256-GCM
  preferred_lang       VARCHAR(5)  NOT NULL DEFAULT 'ar',
  preferred_currency   CHAR(3)     NOT NULL DEFAULT 'EGP',
  terms_accepted_at    TIMESTAMPTZ,
  last_login_at        TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at           TIMESTAMPTZ,                             -- soft delete
  CONSTRAINT has_login_method CHECK (password_hash IS NOT NULL OR google_id IS NOT NULL)
);
CREATE INDEX idx_users_role_status ON users (role, status) WHERE deleted_at IS NULL;
CREATE TRIGGER trg_users_upd BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE owner_profiles (
  user_id             UUID PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  governorate         VARCHAR(80),
  city                VARCHAR(80),
  detailed_address    TEXT,
  national_id_type    kyc_doc_type,
  national_id_enc     BYTEA,                                    -- AES-256-GCM (KMS key)
  national_id_masked  VARCHAR(30),                              -- '****1234'
  tax_number          VARCHAR(20),
  response_rate_pct   NUMERIC(5,2) CHECK (response_rate_pct BETWEEN 0 AND 100),  -- NULL = no data yet
  response_time_mins  INT CHECK (response_time_mins >= 0),
  kyc_verified_at     TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_owner_profiles_city ON owner_profiles (city);
CREATE TRIGGER trg_owner_profiles_upd BEFORE UPDATE ON owner_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Denormalized counters (maintained by services/triggers; NOT money balances)
CREATE TABLE user_stats (
  user_id            UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  bookings_count     INT NOT NULL DEFAULT 0,
  total_spent_minor  BIGINT NOT NULL DEFAULT 0,
  avg_rating         NUMERIC(3,2),
  reviews_count      INT NOT NULL DEFAULT 0
);

CREATE TABLE owner_kyc_requests (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code    VARCHAR(20) NOT NULL UNIQUE
                    DEFAULT ('REQ-' || to_char(nextval('kyc_reference_seq'), 'FM000000')),
  owner_id          UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  document_type     kyc_doc_type NOT NULL,
  id_front_key      TEXT NOT NULL,        -- private S3/Cloudinary object keys, never public URLs
  id_back_key       TEXT,                 -- NULL for passports
  selfie_key        TEXT NOT NULL,
  tax_document_key  TEXT,
  status            kyc_status NOT NULL DEFAULT 'pending_review',
  admin_notes       TEXT,
  reviewed_by_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at       TIMESTAMPTZ,
  terms_accepted_at TIMESTAMPTZ NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_kyc_status_created ON owner_kyc_requests (status, created_at);
-- at most ONE open request per owner
CREATE UNIQUE INDEX uq_one_open_kyc ON owner_kyc_requests (owner_id)
  WHERE status IN ('pending_review','under_review','needs_documents');
CREATE TRIGGER trg_kyc_upd BEFORE UPDATE ON owner_kyc_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE owner_payout_methods (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id                  UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  method_type               payout_method_type NOT NULL,
  bank_name                 VARCHAR(100),
  account_holder_name       VARCHAR(150),
  account_identifier_enc    BYTEA NOT NULL,
  account_identifier_masked VARCHAR(40) NOT NULL,
  iban_enc                  BYTEA,
  iban_masked               VARCHAR(40),
  is_default                BOOLEAN NOT NULL DEFAULT false,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_one_default_payout ON owner_payout_methods (owner_id) WHERE is_default;
CREATE TRIGGER trg_payout_methods_upd BEFORE UPDATE ON owner_payout_methods FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------
-- PROPERTIES
-- ---------------------------------------------------------------------
CREATE TABLE properties (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id             UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  region_id            INT  NOT NULL REFERENCES regions(id),
  title_ar             VARCHAR(200) NOT NULL,
  title_en             VARCHAR(200),
  description_ar       TEXT,
  description_en       TEXT,
  unit_type            unit_type NOT NULL,
  status               property_status NOT NULL DEFAULT 'draft',
  base_price_minor     BIGINT NOT NULL CHECK (base_price_minor > 0),   -- per night
  currency             CHAR(3) NOT NULL,
  deposit_bps          INT CHECK (deposit_bps BETWEEN 0 AND 10000),    -- NULL = region default
  instant_book         BOOLEAN NOT NULL DEFAULT false,
  cancellation_policy  cancellation_policy NOT NULL DEFAULT 'moderate',
  max_guests           INT NOT NULL CHECK (max_guests > 0),
  bedrooms             INT NOT NULL DEFAULT 1,
  bathrooms            INT NOT NULL DEFAULT 1,
  amenities            JSONB NOT NULL DEFAULT '[]',
  exact_address_enc    BYTEA,                -- revealed only after booking confirmed
  lat_approx           NUMERIC(8,5),
  lng_approx           NUMERIC(8,5),
  license_number       VARCHAR(60),
  avg_rating           NUMERIC(3,2),
  reviews_count        INT NOT NULL DEFAULT 0,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at           TIMESTAMPTZ
);
CREATE INDEX idx_properties_search ON properties (region_id, status, base_price_minor, max_guests)
  WHERE deleted_at IS NULL;
CREATE INDEX idx_properties_amenities ON properties USING gin (amenities);
CREATE INDEX idx_properties_owner ON properties (owner_id);
CREATE TRIGGER trg_properties_upd BEFORE UPDATE ON properties FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE property_media (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id  UUID NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  storage_key  TEXT NOT NULL,
  sort_order   INT NOT NULL DEFAULT 0,
  is_cover     BOOLEAN NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX uq_one_cover_photo ON property_media (property_id) WHERE is_cover;

-- delegated co-hosts / management companies (SRS: Property Manager)
CREATE TABLE property_managers (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id  UUID NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  manager_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permissions  TEXT[] NOT NULL DEFAULT '{}',   -- e.g. {calendar,messages,bookings}
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (property_id, manager_id)
);

-- seasonal / holiday pricing; no overlap per property
CREATE TABLE property_pricing_rules (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id  UUID NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  date_range   DATERANGE NOT NULL,
  price_minor  BIGINT NOT NULL CHECK (price_minor > 0),
  label        VARCHAR(80),
  CONSTRAINT no_overlapping_pricing EXCLUDE USING gist (property_id WITH =, date_range WITH &&)
);

-- owner-blocked days and external iCal imports
CREATE TABLE calendar_blocks (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id  UUID NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  block_range  DATERANGE NOT NULL,
  source       block_source NOT NULL DEFAULT 'owner',
  external_uid VARCHAR(255),
  ical_url     TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (NOT isempty(block_range))
);
CREATE INDEX idx_blocks_gist ON calendar_blocks USING gist (property_id, block_range);
CREATE UNIQUE INDEX uq_ical_event ON calendar_blocks (property_id, external_uid) WHERE external_uid IS NOT NULL;

-- ---------------------------------------------------------------------
-- BOOKINGS (state machine + double-booking protection)
-- ---------------------------------------------------------------------
CREATE TABLE bookings (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_code             VARCHAR(20) NOT NULL UNIQUE
                           DEFAULT ('BS-' || to_char(nextval('booking_code_seq'), 'FM000000')),
  property_id              UUID NOT NULL REFERENCES properties(id) ON DELETE RESTRICT,
  client_id                UUID NOT NULL REFERENCES users(id)      ON DELETE RESTRICT,
  check_in                 DATE NOT NULL,
  check_out                DATE NOT NULL,
  stay_period              DATERANGE GENERATED ALWAYS AS (daterange(check_in, check_out, '[)')) STORED,
  guests_count             INT NOT NULL CHECK (guests_count > 0),
  special_requests         TEXT,
  status                   booking_status NOT NULL DEFAULT 'pending_payment',
  currency                 CHAR(3) NOT NULL,
  -- SNAPSHOT of money terms at booking time (never recomputed from region config)
  nights_total_minor       BIGINT NOT NULL CHECK (nights_total_minor >= 0),
  cleaning_fee_minor       BIGINT NOT NULL DEFAULT 0,
  total_amount_minor       BIGINT NOT NULL CHECK (total_amount_minor > 0),
  client_fee_bps           INT NOT NULL,
  owner_commission_bps     INT NOT NULL,
  client_fee_minor         BIGINT NOT NULL CHECK (client_fee_minor >= 0),
  owner_commission_minor   BIGINT NOT NULL CHECK (owner_commission_minor >= 0),
  deposit_amount_minor     BIGINT NOT NULL CHECK (deposit_amount_minor > 0),
  remaining_balance_minor  BIGINT NOT NULL CHECK (remaining_balance_minor >= 0),
  -- timers (BullMQ jobs mirror these)
  payment_expires_at       TIMESTAMPTZ,
  approval_expires_at      TIMESTAMPTZ,
  payout_eligible_at       TIMESTAMPTZ,       -- check-in + 24h; frozen while dispute open
  payout_frozen            BOOLEAN NOT NULL DEFAULT false,
  cancelled_at             TIMESTAMPTZ,
  cancellation_reason      TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT valid_stay CHECK (check_out > check_in),
  -- PAY-08/PAY-03: deposit must cover platform commission + client fee
  CONSTRAINT deposit_covers_platform_fees CHECK (deposit_amount_minor >= owner_commission_minor + client_fee_minor),
  CONSTRAINT deposit_le_total CHECK (deposit_amount_minor <= total_amount_minor),
  -- NFR-10: no overlapping ACTIVE bookings for the same property
  CONSTRAINT no_overlapping_active_bookings EXCLUDE USING gist
    (property_id WITH =, stay_period WITH &&)
    WHERE (status IN ('pending_payment','pending_owner_approval','confirmed','checked_in'))
);
CREATE INDEX idx_bookings_client   ON bookings (client_id, created_at DESC);
CREATE INDEX idx_bookings_property ON bookings (property_id, status);
CREATE INDEX idx_bookings_pay_ttl  ON bookings (payment_expires_at)  WHERE status = 'pending_payment';
CREATE INDEX idx_bookings_appr_ttl ON bookings (approval_expires_at) WHERE status = 'pending_owner_approval';
CREATE TRIGGER trg_bookings_upd BEFORE UPDATE ON bookings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Booking <-> calendar_blocks overlap (cross-table, so trigger + per-property advisory lock).
-- NOTE: generated columns are NULL inside BEFORE triggers, so the range is rebuilt from check_in/check_out.
CREATE OR REPLACE FUNCTION guard_booking_vs_blocks() RETURNS trigger AS $$
BEGIN
  IF NEW.status IN ('pending_payment','pending_owner_approval','confirmed','checked_in') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.property_id::text, 0));
    IF EXISTS (SELECT 1 FROM calendar_blocks b
               WHERE b.property_id = NEW.property_id
                 AND b.block_range && daterange(NEW.check_in, NEW.check_out, '[)')) THEN
      RAISE EXCEPTION 'Dates blocked for property %', NEW.property_id USING ERRCODE = '23P01';
    END IF;
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION guard_block_vs_bookings() RETURNS trigger AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.property_id::text, 0));
  IF NEW.source = 'owner' AND EXISTS (
       SELECT 1 FROM bookings k
       WHERE k.property_id = NEW.property_id AND k.stay_period && NEW.block_range
         AND k.status IN ('pending_payment','pending_owner_approval','confirmed','checked_in')) THEN
    RAISE EXCEPTION 'Cannot block dates with an active booking' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_booking_vs_blocks BEFORE INSERT OR UPDATE OF status, check_in, check_out ON bookings
  FOR EACH ROW EXECUTE FUNCTION guard_booking_vs_blocks();
CREATE TRIGGER trg_block_vs_bookings BEFORE INSERT OR UPDATE OF block_range ON calendar_blocks
  FOR EACH ROW EXECUTE FUNCTION guard_block_vs_bookings();

-- append-only status history (NFR-12)
CREATE TABLE booking_status_history (
  id           BIGSERIAL PRIMARY KEY,
  booking_id   UUID NOT NULL REFERENCES bookings(id) ON DELETE RESTRICT,
  from_status  booking_status,
  to_status    booking_status NOT NULL,
  actor_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  reason       TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_bsh_booking ON booking_status_history (booking_id, created_at);
CREATE TRIGGER trg_bsh_immutable BEFORE UPDATE OR DELETE ON booking_status_history
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE OR REPLACE FUNCTION log_booking_status() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO booking_status_history (booking_id, from_status, to_status) VALUES (NEW.id, NULL, NEW.status);
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO booking_status_history (booking_id, from_status, to_status) VALUES (NEW.id, OLD.status, NEW.status);
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_log_booking_status AFTER INSERT OR UPDATE OF status ON bookings
  FOR EACH ROW EXECUTE FUNCTION log_booking_status();

-- ---------------------------------------------------------------------
-- PAYMENTS (gateway-facing) + REFUNDS + PAYOUTS
-- ---------------------------------------------------------------------
CREATE TABLE payments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id       UUID NOT NULL REFERENCES bookings(id) ON DELETE RESTRICT,
  gateway          payment_gateway NOT NULL,
  gateway_ref      VARCHAR(120),
  webhook_event_id VARCHAR(160) UNIQUE,       -- idempotency (PAY-02)
  amount_minor     BIGINT NOT NULL CHECK (amount_minor > 0),
  currency         CHAR(3) NOT NULL,
  status           payment_status NOT NULL DEFAULT 'pending',
  raw_payload      JSONB,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_payments_booking ON payments (booking_id);
CREATE UNIQUE INDEX uq_gateway_ref ON payments (gateway, gateway_ref) WHERE gateway_ref IS NOT NULL;
CREATE TRIGGER trg_payments_upd BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE refunds (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id    UUID NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  booking_id    UUID NOT NULL REFERENCES bookings(id) ON DELETE RESTRICT,
  amount_minor  BIGINT NOT NULL CHECK (amount_minor > 0),
  reason        TEXT,
  status        refund_status NOT NULL DEFAULT 'pending',
  gateway_ref   VARCHAR(120),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_refunds_upd BEFORE UPDATE ON refunds FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE payouts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id          UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  payout_method_id  UUID NOT NULL REFERENCES owner_payout_methods(id) ON DELETE RESTRICT,
  amount_minor      BIGINT NOT NULL CHECK (amount_minor > 0),
  currency          CHAR(3) NOT NULL,
  status            payout_status NOT NULL DEFAULT 'requested',
  processed_by_id   UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_payouts_upd BEFORE UPDATE ON payouts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------
-- DOUBLE-ENTRY LEDGER (PAY-05) — immutable, always balanced
-- ---------------------------------------------------------------------
CREATE TABLE ledger_accounts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_type  ledger_account_type NOT NULL,
  user_id       UUID REFERENCES users(id) ON DELETE RESTRICT,   -- owner / client; NULL for platform accounts
  currency      CHAR(3) NOT NULL,
  CHECK ((account_type IN ('owner_payable','client_refundable')) = (user_id IS NOT NULL))
);
CREATE UNIQUE INDEX uq_ledger_account ON ledger_accounts
  (account_type, COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid), currency);

CREATE TABLE ledger_transactions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id   UUID REFERENCES bookings(id) ON DELETE RESTRICT,
  payment_id   UUID REFERENCES payments(id) ON DELETE RESTRICT,
  refund_id    UUID REFERENCES refunds(id)  ON DELETE RESTRICT,
  payout_id    UUID REFERENCES payouts(id)  ON DELETE RESTRICT,
  kind         VARCHAR(40) NOT NULL,         -- deposit_charge | commission | owner_credit | refund | withdrawal
  description  TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ledger_entries (
  id              BIGSERIAL PRIMARY KEY,
  transaction_id  UUID NOT NULL REFERENCES ledger_transactions(id) ON DELETE RESTRICT,
  account_id      UUID NOT NULL REFERENCES ledger_accounts(id)     ON DELETE RESTRICT,
  direction       entry_direction NOT NULL,
  amount_minor    BIGINT NOT NULL CHECK (amount_minor > 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_entries_tx      ON ledger_entries (transaction_id);
CREATE INDEX idx_entries_account ON ledger_entries (account_id, created_at);

CREATE TRIGGER trg_ltx_immutable BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER trg_lentry_immutable BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Σdebits = Σcredits per transaction, checked at COMMIT
CREATE OR REPLACE FUNCTION check_ledger_balanced() RETURNS trigger AS $$
DECLARE d BIGINT; c BIGINT;
BEGIN
  SELECT COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'debit'),  0),
         COALESCE(SUM(amount_minor) FILTER (WHERE direction = 'credit'), 0)
    INTO d, c FROM ledger_entries WHERE transaction_id = NEW.transaction_id;
  IF d <> c THEN
    RAISE EXCEPTION 'Unbalanced ledger transaction %: debit=% credit=%', NEW.transaction_id, d, c
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END; $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER trg_ledger_balanced AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_ledger_balanced();

-- Owner balance is DERIVED, never stored (credit-normal liability account)
CREATE VIEW owner_balances AS
SELECT a.user_id AS owner_id, a.currency,
       COALESCE(SUM(CASE e.direction WHEN 'credit' THEN e.amount_minor ELSE -e.amount_minor END), 0) AS balance_minor
FROM ledger_accounts a
LEFT JOIN ledger_entries e ON e.account_id = a.id
WHERE a.account_type = 'owner_payable'
GROUP BY a.user_id, a.currency;

-- ---------------------------------------------------------------------
-- MESSAGING (conversation may exist BEFORE a booking — MSG-03)
-- ---------------------------------------------------------------------
CREATE TABLE conversations (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id  UUID NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  client_id    UUID NOT NULL REFERENCES users(id)      ON DELETE CASCADE,
  owner_id     UUID NOT NULL REFERENCES users(id)      ON DELETE CASCADE,
  booking_id   UUID UNIQUE REFERENCES bookings(id)     ON DELETE SET NULL,   -- set once a booking exists
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_conv_inquiry ON conversations (property_id, client_id) WHERE booking_id IS NULL;

CREATE TABLE messages (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id        UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  body             TEXT NOT NULL,                -- already sanitized by ContentSanitizerPipe (MSG-02)
  is_masked        BOOLEAN NOT NULL DEFAULT false,
  read_at          TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_messages_conv ON messages (conversation_id, created_at);

CREATE TABLE notifications (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel     notification_channel NOT NULL,
  template    VARCHAR(60) NOT NULL,
  payload     JSONB NOT NULL DEFAULT '{}',
  sent_at     TIMESTAMPTZ,
  read_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_notifications_user ON notifications (user_id, created_at DESC);

-- ---------------------------------------------------------------------
-- TRUST: two-way reviews, wishlists
-- ---------------------------------------------------------------------
CREATE TABLE reviews (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id   UUID NOT NULL REFERENCES bookings(id) ON DELETE RESTRICT,
  reviewer_id  UUID NOT NULL REFERENCES users(id)    ON DELETE RESTRICT,
  reviewee_id  UUID NOT NULL REFERENCES users(id)    ON DELETE RESTRICT,
  rating       SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment      TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (booking_id, reviewer_id),               -- one review per side per booking
  CHECK (reviewer_id <> reviewee_id)
);

CREATE TABLE wishlists (
  user_id      UUID NOT NULL REFERENCES users(id)      ON DELETE CASCADE,
  property_id  UUID NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, property_id)
);

-- ---------------------------------------------------------------------
-- ADMIN: disputes, audit
-- ---------------------------------------------------------------------
CREATE TABLE disputes (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id            UUID NOT NULL REFERENCES bookings(id) ON DELETE RESTRICT,
  raised_by_id          UUID NOT NULL REFERENCES users(id)    ON DELETE RESTRICT,
  category              dispute_category NOT NULL,
  is_urgent_checkin     BOOLEAN NOT NULL DEFAULT false,
  description           TEXT,
  evidence_keys         TEXT[] NOT NULL DEFAULT '{}',
  status                dispute_status NOT NULL DEFAULT 'open',
  refund_amount_minor   BIGINT CHECK (refund_amount_minor >= 0),
  resolved_by_admin_id  UUID REFERENCES users(id) ON DELETE SET NULL,
  resolved_at           TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_disputes_open ON disputes (status, created_at) WHERE status IN ('open','under_review');
CREATE TRIGGER trg_disputes_upd BEFORE UPDATE ON disputes FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- open dispute freezes owner payout (CLI-22 / ADM-06)
CREATE OR REPLACE FUNCTION freeze_payout_on_dispute() RETURNS trigger AS $$
BEGIN
  IF NEW.status IN ('open','under_review') THEN
    UPDATE bookings SET payout_frozen = true WHERE id = NEW.booking_id;
  ELSIF NOT EXISTS (SELECT 1 FROM disputes d
                    WHERE d.booking_id = NEW.booking_id AND d.status IN ('open','under_review')) THEN
    UPDATE bookings SET payout_frozen = false WHERE id = NEW.booking_id;
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_dispute_freeze AFTER INSERT OR UPDATE OF status ON disputes
  FOR EACH ROW EXECUTE FUNCTION freeze_payout_on_dispute();

CREATE TABLE audit_logs (
  id            BIGSERIAL PRIMARY KEY,
  actor_id      UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_role    user_role,
  action_name   VARCHAR(80) NOT NULL,
  entity_type   VARCHAR(60) NOT NULL,
  entity_id     VARCHAR(60),
  before_state  JSONB,
  after_state   JSONB,
  ip_address    INET,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_entity ON audit_logs (entity_type, entity_id, created_at);
CREATE TRIGGER trg_audit_immutable BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ---------------------------------------------------------------------
-- HARDENING (run as superuser, with your real app role name)
-- REVOKE UPDATE, DELETE, TRUNCATE ON ledger_entries, ledger_transactions,
--        audit_logs, booking_status_history FROM bookstay_app;
-- ---------------------------------------------------------------------
