import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';
import { Exclude } from 'class-transformer';
import { encryptedStringTransformer } from '../../../common/crypto/encryption.transformer';
import { PayoutMethodType } from '../enums/user.enums';
import { User } from './user.entity';

@Entity('owner_payout_methods')
@Index('uq_one_default_payout', ['owner_id'], {
  unique: true,
  where: 'is_default',
})
export class OwnerPayoutMethod {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  owner_id: string;

  @ManyToOne(() => User, (user) => user.payout_methods, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'owner_id' })
  owner: Relation<User>;

  @Column({
    type: 'enum',
    enum: PayoutMethodType,
    enumName: 'payout_method_type',
  })
  method_type: PayoutMethodType;

  @Column({ type: 'varchar', length: 100, nullable: true })
  bank_name: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  account_holder_name: string | null;

  /**
   * Encrypted bank account number, InstaPay address/phone, or Vodafone Cash number (BYTEA)
   */
  @Exclude()
  @Column({
    type: 'bytea',
    select: false,
    transformer: encryptedStringTransformer,
  })
  account_identifier_enc: string;

  @Column({ type: 'varchar', length: 40 })
  account_identifier_masked: string;

  @Exclude()
  @Column({
    type: 'bytea',
    nullable: true,
    select: false,
    transformer: encryptedStringTransformer,
  })
  iban_enc: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  iban_masked: string | null;

  @Column({ type: 'boolean', default: false })
  is_default: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
