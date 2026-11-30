import { createHmac } from 'crypto';

/**
 * Generates a short-lived signed URL for private object-storage keys
 * (e.g. KYC documents in S3/Cloudinary). Never expose raw keys directly.
 */
export function signStorageKey(
  key: string | null | undefined,
  ttlSeconds = 300,
): string | null {
  if (!key) return null;
  const baseUrl = (
    process.env.STORAGE_BASE_URL || 'https://storage.bookstay.local'
  ).replace(/\/+$/, '');
  const secret =
    process.env.STORAGE_SIGNING_SECRET || 'bookstay_dev_storage_signing_secret';
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = createHmac('sha256', secret)
    .update(`${key}:${exp}`)
    .digest('hex');
  return `${baseUrl}/${encodeURIComponent(key)}?exp=${exp}&sig=${sig}`;
}
