import { readFileSync } from 'fs';
import { join } from 'path';
import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Initial unified PostgreSQL 16 schema migration.
 * Executes the single source of truth `schema.sql` verbatim.
 */
export class InitUnifiedSchema1700000000000 implements MigrationInterface {
  name = 'InitUnifiedSchema1700000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const schemaPath = join(process.cwd(), 'schema.sql');
    const sql = readFileSync(schemaPath, 'utf8');
    await queryRunner.query(sql);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP VIEW IF EXISTS owner_balances CASCADE;
      DROP TABLE IF EXISTS
        audit_logs,
        disputes,
        wishlists,
        reviews,
        notifications,
        messages,
        conversations,
        ledger_entries,
        ledger_transactions,
        ledger_accounts,
        payouts,
        refunds,
        payments,
        booking_status_history,
        bookings,
        calendar_blocks,
        property_pricing_rules,
        property_managers,
        property_media,
        properties,
        owner_payout_methods,
        owner_kyc_requests,
        user_stats,
        owner_profiles,
        users,
        regions
      CASCADE;

      DROP FUNCTION IF EXISTS freeze_payout_on_dispute() CASCADE;
      DROP FUNCTION IF EXISTS check_ledger_balanced() CASCADE;
      DROP FUNCTION IF EXISTS log_booking_status() CASCADE;
      DROP FUNCTION IF EXISTS guard_block_vs_bookings() CASCADE;
      DROP FUNCTION IF EXISTS guard_booking_vs_blocks() CASCADE;
      DROP FUNCTION IF EXISTS forbid_mutation() CASCADE;
      DROP FUNCTION IF EXISTS set_updated_at() CASCADE;

      DROP SEQUENCE IF EXISTS booking_code_seq CASCADE;
      DROP SEQUENCE IF EXISTS kyc_reference_seq CASCADE;

      DROP TYPE IF EXISTS
        notification_channel,
        dispute_category,
        dispute_status,
        entry_direction,
        ledger_account_type,
        payout_status,
        refund_status,
        payment_gateway,
        payment_status,
        block_source,
        booking_status,
        cancellation_policy,
        unit_type,
        property_status,
        payout_method_type,
        kyc_status,
        kyc_doc_type,
        user_badge,
        user_status,
        user_role
      CASCADE;
    `);
  }
}
