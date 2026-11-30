import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { ValueTransformer } from 'typeorm';

/**
 * AES-256-GCM field encryption for BYTEA columns.
 * Stored layout:  [1 byte key-version][12 bytes IV][16 bytes auth tag][ciphertext]
 *
 * The key comes from env ENCRYPTION_KEY (base64, 32 bytes). In production, load it
 * from KMS/Secrets Manager into that env var at boot. The version byte lets you
 * rotate keys later without re-encrypting everything at once.
 */
const KEY_VERSION = 0x01;
const IV_LEN = 12;
const TAG_LEN = 16;

let cachedKey: Buffer | null = null;
let cachedRawKey: string | undefined;

export function resetEncryptionKeyCache(): void {
  cachedKey = null;
  cachedRawKey = undefined;
}

function getKey(): Buffer {
  const raw = process.env.ENCRYPTION_KEY;
  if (!raw) throw new Error('ENCRYPTION_KEY is not set');
  if (cachedKey && cachedRawKey === raw) return cachedKey;
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes (base64)');
  cachedRawKey = raw;
  return (cachedKey = key);
}

export function encryptString(plain: string): Buffer {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', getKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([KEY_VERSION]), iv, cipher.getAuthTag(), enc]);
}

export function decryptString(blob: Buffer): string {
  if (blob[0] !== KEY_VERSION) throw new Error(`Unsupported key version ${blob[0]}`);
  const iv = blob.subarray(1, 1 + IV_LEN);
  const tag = blob.subarray(1 + IV_LEN, 1 + IV_LEN + TAG_LEN);
  const data = blob.subarray(1 + IV_LEN + TAG_LEN);
  const decipher = createDecipheriv('aes-256-gcm', getKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export const encryptedStringTransformer: ValueTransformer = {
  // undefined must stay undefined so partial updates don't touch the column
  to: (v?: string | null) => (v === undefined ? undefined : v === null ? null : encryptString(v)),
  from: (v?: Buffer | null) => (v == null ? null : decryptString(v)),
};
