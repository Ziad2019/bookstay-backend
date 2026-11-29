// Path: src/auth/entities/otp-verification.entity.ts
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum OtpPurpose {
  LOGIN = 'login',                 // Client login by phone number (01ab0f16.png)
  PHONE_VERIFY = 'phone_verify',   // Phone confirmation in Owner registration step 1
  TWO_FACTOR = 'two_factor',       // 2FA verification for the Owner portal (Auth-Profile.png)
  PASSWORD_RESET = 'password_reset', // Password recovery (Forgot password?)
}

@Entity('otp_verifications')
@Index(['target', 'purpose', 'is_used'])
export class OtpVerification {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /**
   * Egyptian mobile phone number (01xxxxxxxxx) or email address
   */
  @Column({ type: 'varchar', length: 150 })
  target: string;

  @Column({ type: 'enum', enum: OtpPurpose })
  purpose: OtpPurpose;

  /**
   * Bcrypt-hashed 6-digit OTP code
   */
  @Column({ type: 'varchar', length: 255 })
  otp_hash: string;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ type: 'boolean', default: false })
  is_used: boolean;

  @Column({ type: 'timestamptz' })
  expires_at: Date;

  @Column({ type: 'timestamptz', nullable: true })
  verified_at: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}