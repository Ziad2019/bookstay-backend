// Path: src/common/transformers/encryption.transformer.ts
import { ValueTransformer } from 'typeorm';
import * as crypto from 'crypto';

/**
 * Automatically encrypts sensitive fields (National ID, Bank Account, IBAN)
 * using AES-256-GCM before saving to PostgreSQL and decrypts them when read.
 * Requires process.env.ENCRYPTION_KEY (64-char hex string = 32 bytes).
 * The app refuses to encrypt/decrypt without a valid key: a hard-coded
 * fallback key would silently make every "encrypted" value readable by anyone
 * who has the source code.
 */
export class EncryptionTransformer implements ValueTransformer {
  private readonly algorithm = 'aes-256-gcm';

  private getKey(): Buffer {
    const rawKey = process.env.ENCRYPTION_KEY;
    if (!rawKey || !/^[0-9a-fA-F]{64}$/.test(rawKey.trim())) {
      throw new Error(
        'ENCRYPTION_KEY must be set to a 64-character hex string (32 bytes)',
      );
    }
    return Buffer.from(rawKey.trim(), 'hex');
  }

  to(plainText?: string | null): string | null {
    if (!plainText) return null;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(this.algorithm, this.getKey(), iv);
    const encrypted = Buffer.concat([
      cipher.update(plainText, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  from(cipherText?: string | null): string | null {
    if (!cipherText) return null;
    const parts = cipherText.split(':');
    if (parts.length !== 3) {
      throw new Error('Encrypted value is malformed');
    }
    const [ivHex, authTagHex, encryptedHex] = parts;
    const decipher = crypto.createDecipheriv(
      this.algorithm,
      this.getKey(),
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(encryptedHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }
}
