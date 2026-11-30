import { Column, Entity, JoinColumn, OneToOne, PrimaryColumn } from 'typeorm';
import type { Relation } from 'typeorm';
import { bigintTransformer, numericTransformer } from '../../../common/transformers/numeric.transformer';
import { User } from './user.entity';

/**
 * Denormalized counters for fast display (Admin CRM, host card).
 * Update atomically:  repo.increment({ user_id }, 'bookings_count', 1)
 * Money balances are NOT here — they are derived from the ledger.
 */
@Entity('user_stats')
export class UserStats {
  @PrimaryColumn('uuid')
  user_id: string;

  @OneToOne(() => User, (u) => u.stats, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: Relation<User>;

  @Column({ type: 'int', default: 0 })
  bookings_count: number;

  @Column({ type: 'bigint', default: 0, transformer: bigintTransformer })
  total_spent_minor: number;

  @Column({ type: 'numeric', precision: 3, scale: 2, nullable: true, transformer: numericTransformer })
  avg_rating: number | null;

  @Column({ type: 'int', default: 0 })
  reviews_count: number;
}
