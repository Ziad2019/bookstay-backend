import { Column, CreateDateColumn, Entity, Index, JoinColumn, OneToOne, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import type { Relation } from 'typeorm';
import { Exclude } from 'class-transformer';
import { encryptedStringTransformer } from '../../../common/crypto/encryption.transformer';
import { numericTransformer } from '../../../common/transformers/numeric.transformer';
import { KycDocumentType } from '../enums/user.enums';
import { User } from './user.entity';

/** 1:1 extension of users for role = owner (KYC identity, address, response metrics). */
@Entity('owner_profiles')
export class OwnerProfile {
  @PrimaryColumn('uuid')
  user_id: string;

  @OneToOne(() => User, (u) => u.owner_profile, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'user_id' })
  user: Relation<User>;

  @Column({ type: 'varchar', length: 80, nullable: true })
  governorate: string | null;

  @Index('idx_owner_profiles_city')
  @Column({ type: 'varchar', length: 80, nullable: true })
  city: string | null;

  @Column({ type: 'text', nullable: true })
  detailed_address: string | null;

  @Column({ type: 'enum', enum: KycDocumentType, enumName: 'kyc_doc_type', nullable: true })
  national_id_type: KycDocumentType | null;

  @Exclude()
  @Column({ type: 'bytea', nullable: true, select: false, transformer: encryptedStringTransformer })
  national_id_enc: string | null;

  /** e.g. '**********4567' — the ONLY form of the ID that API DTOs may expose (AUTH-07). */
  @Column({ type: 'varchar', length: 30, nullable: true })
  national_id_masked: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  tax_number: string | null;

  // NULL = no data yet (a brand-new owner is NOT "100% responsive")
  @Column({ type: 'numeric', precision: 5, scale: 2, nullable: true, transformer: numericTransformer })
  response_rate_pct: number | null;

  @Column({ type: 'int', nullable: true })
  response_time_mins: number | null;

  @Column({ type: 'timestamptz', nullable: true })
  kyc_verified_at: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
