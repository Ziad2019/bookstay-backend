import {
  BeforeInsert,
  BeforeUpdate,
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  OneToMany,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';
import { Exclude } from 'class-transformer';
import { encryptedStringTransformer } from '../../../common/crypto/encryption.transformer';
import { UserBadge, UserRole, UserStatus } from '../enums/user.enums';
import { OwnerKycRequest } from './owner-kyc-request.entity';
import { OwnerPayoutMethod } from './owner-payout-method.entity';
import { OwnerProfile } from './owner-profile.entity';
import { UserStats } from './user-stats.entity';

/**
 * Core user identity & authentication table (`users`).
 * Owner-specific fields live in `owner_profiles`; counters live in `user_stats`;
 * money balances are derived from the double-entry ledger (`owner_balances`).
 */
@Entity('users')
@Index('idx_users_role_status', ['role', 'status'], {
  where: 'deleted_at IS NULL',
})
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({
    type: 'enum',
    enum: UserRole,
    enumName: 'user_role',
    default: UserRole.CLIENT,
  })
  role: UserRole;

  @Column({
    type: 'enum',
    enum: UserStatus,
    enumName: 'user_status',
    default: UserStatus.ACTIVE,
  })
  status: UserStatus;

  @Column({
    type: 'enum',
    enum: UserBadge,
    enumName: 'user_badge',
    default: UserBadge.NONE,
  })
  badge: UserBadge;

  @Column({ type: 'varchar', length: 80 })
  first_name: string;

  @Column({ type: 'varchar', length: 80 })
  last_name: string;

  @Column({ type: 'citext', unique: true })
  email: string;

  @Column({ type: 'varchar', length: 20, nullable: true, unique: true })
  phone: string | null;

  @Column({ type: 'boolean', default: false })
  is_phone_verified: boolean;

  @Column({ type: 'varchar', length: 20, nullable: true })
  backup_phone: string | null;

  @Exclude()
  @Column({ type: 'varchar', length: 255, nullable: true, select: false })
  password_hash: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true, unique: true })
  google_id: string | null;

  @Column({ type: 'boolean', default: false })
  two_factor_enabled: boolean;

  @Exclude()
  @Column({
    type: 'bytea',
    nullable: true,
    select: false,
    transformer: encryptedStringTransformer,
  })
  two_factor_secret_enc: string | null;

  @Column({ type: 'varchar', length: 5, default: 'ar' })
  preferred_lang: string;

  @Column({ type: 'char', length: 3, default: 'EGP' })
  preferred_currency: string;

  @Column({ type: 'timestamptz', nullable: true })
  terms_accepted_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  last_login_at: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;

  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deleted_at: Date | null;

  @OneToOne(() => OwnerProfile, (p) => p.user)
  owner_profile?: Relation<OwnerProfile> | null;

  @OneToOne(() => UserStats, (s) => s.user)
  stats?: Relation<UserStats> | null;

  @OneToMany(() => OwnerKycRequest, (kyc) => kyc.owner)
  kyc_requests?: Relation<OwnerKycRequest[]>;

  @OneToMany(() => OwnerPayoutMethod, (pm) => pm.owner)
  payout_methods?: Relation<OwnerPayoutMethod[]>;

  get full_name(): string {
    return `${this.first_name} ${this.last_name}`.trim();
  }

  @BeforeInsert()
  @BeforeUpdate()
  normalizeFields(): void {
    if (typeof this.email === 'string') {
      this.email = this.email.trim().toLowerCase();
    }
    if (typeof this.phone === 'string') {
      const cleaned = this.phone.replace(/\s+/g, '');
      this.phone = cleaned.length > 0 ? cleaned : null;
    }
    if (typeof this.backup_phone === 'string') {
      const cleaned = this.backup_phone.replace(/\s+/g, '');
      this.backup_phone = cleaned.length > 0 ? cleaned : null;
    }
  }
}
