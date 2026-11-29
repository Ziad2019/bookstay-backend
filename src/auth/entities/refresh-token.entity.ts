// Path: src/auth/entities/refresh-token.entity.ts
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../../modules/users/entities/user.entity';


@Entity('refresh_tokens')
@Index(['user_id', 'is_revoked'])
export class RefreshToken {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  user_id: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  /**
   * SHA-256 hash of the issued refresh token for fast lookup and rotation
   */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 128, unique: true })
  token_hash: string;

  @Column({ type: 'boolean', default: false })
  remember_me: boolean;

  @Column({ type: 'boolean', default: false })
  is_revoked: boolean;

  @Column({ type: 'varchar', length: 255, nullable: true })
  user_agent: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ip_address: string | null;

  @Column({ type: 'timestamptz' })
  expires_at: Date;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}