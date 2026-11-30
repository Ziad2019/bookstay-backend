import { Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';

export interface StoredRefreshRecord {
  userId: string;
  familyId: string;
  status: 'active' | 'used';
  rememberMe: boolean;
}

export interface StoredOtpRecord {
  hash: string;
  attempts: number;
}

@Injectable()
export class AuthRedisService implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor() {
    this.redis = new Redis({
      host: process.env.REDIS_HOST || '127.0.0.1',
      port: Number(process.env.REDIS_PORT || 6379),
      maxRetriesPerRequest: 3,
      lazyConnect: false,
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis.status !== 'end') {
      await this.redis.quit().catch(() => this.redis.disconnect());
    }
  }

  // --------------------------------------------------------------------------
  // Refresh Token Family Store (SHA-256 hashed tokens + reuse detection)
  // --------------------------------------------------------------------------

  private rtKey(tokenHash: string): string {
    return `auth:rt:${tokenHash}`;
  }

  private familyKey(familyId: string): string {
    return `auth:rt-family:${familyId}`;
  }

  private userFamiliesKey(userId: string): string {
    return `auth:user-families:${userId}`;
  }

  async storeRefreshToken(
    tokenHash: string,
    record: StoredRefreshRecord,
    ttlSeconds: number,
  ): Promise<void> {
    const pipeline = this.redis.pipeline();
    pipeline.set(this.rtKey(tokenHash), JSON.stringify(record), 'EX', ttlSeconds);
    pipeline.sadd(this.familyKey(record.familyId), tokenHash);
    pipeline.expire(this.familyKey(record.familyId), ttlSeconds);
    pipeline.sadd(this.userFamiliesKey(record.userId), record.familyId);
    pipeline.expire(this.userFamiliesKey(record.userId), ttlSeconds);
    await pipeline.exec();
  }

  async getRefreshToken(tokenHash: string): Promise<StoredRefreshRecord | null> {
    const raw = await this.redis.get(this.rtKey(tokenHash));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredRefreshRecord;
    } catch {
      return null;
    }
  }

  async markRefreshTokenUsed(tokenHash: string): Promise<void> {
    const key = this.rtKey(tokenHash);
    const [raw, ttl] = await Promise.all([this.redis.get(key), this.redis.ttl(key)]);
    if (!raw || ttl <= 0) return;
    const rec = JSON.parse(raw) as StoredRefreshRecord;
    rec.status = 'used';
    await this.redis.set(key, JSON.stringify(rec), 'EX', ttl);
  }

  async revokeFamily(userId: string, familyId: string): Promise<void> {
    const hashes = await this.redis.smembers(this.familyKey(familyId));
    const pipeline = this.redis.pipeline();
    for (const h of hashes) {
      pipeline.del(this.rtKey(h));
    }
    pipeline.del(this.familyKey(familyId));
    pipeline.srem(this.userFamiliesKey(userId), familyId);
    await pipeline.exec();
  }

  async revokeAllForUser(userId: string): Promise<void> {
    const families = await this.redis.smembers(this.userFamiliesKey(userId));
    for (const familyId of families) {
      await this.revokeFamily(userId, familyId);
    }
    await this.redis.del(this.userFamiliesKey(userId));
  }

  // --------------------------------------------------------------------------
  // Ephemeral OTP Store (5-minute TTL)
  // --------------------------------------------------------------------------

  private otpKey(purpose: string, target: string): string {
    return `auth:otp:${purpose}:${target}`;
  }

  async storeOtp(
    purpose: string,
    target: string,
    hash: string,
    ttlSeconds = 300,
  ): Promise<void> {
    const rec: StoredOtpRecord = { hash, attempts: 0 };
    await this.redis.set(this.otpKey(purpose, target), JSON.stringify(rec), 'EX', ttlSeconds);
  }

  async getOtp(purpose: string, target: string): Promise<StoredOtpRecord | null> {
    const raw = await this.redis.get(this.otpKey(purpose, target));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredOtpRecord;
    } catch {
      return null;
    }
  }

  async incrementOtpAttempts(purpose: string, target: string): Promise<number> {
    const key = this.otpKey(purpose, target);
    const [raw, ttl] = await Promise.all([this.redis.get(key), this.redis.ttl(key)]);
    if (!raw || ttl <= 0) return 0;
    const rec = JSON.parse(raw) as StoredOtpRecord;
    rec.attempts += 1;
    await this.redis.set(key, JSON.stringify(rec), 'EX', ttl);
    return rec.attempts;
  }

  async deleteOtp(purpose: string, target: string): Promise<void> {
    await this.redis.del(this.otpKey(purpose, target));
  }

  // --------------------------------------------------------------------------
  // Sliding-Window Rate Limiter (SDD NFR-08)
  // --------------------------------------------------------------------------

  async checkRateLimit(
    bucketKey: string,
    limit: number,
    windowSeconds: number,
  ): Promise<{ allowed: boolean; remaining: number }> {
    const now = Date.now();
    const windowStart = now - windowSeconds * 1000;
    const key = `auth:rl:${bucketKey}`;
    const member = `${now}:${Math.random().toString(36).slice(2, 10)}`;

    const pipeline = this.redis.pipeline();
    pipeline.zremrangebyscore(key, 0, windowStart);
    pipeline.zcard(key);
    const results = await pipeline.exec();
    const currentCount = Number(results?.[1]?.[1] ?? 0);

    if (currentCount >= limit) {
      return { allowed: false, remaining: 0 };
    }

    const addPipeline = this.redis.pipeline();
    addPipeline.zadd(key, now, member);
    addPipeline.expire(key, windowSeconds + 1);
    await addPipeline.exec();

    return { allowed: true, remaining: Math.max(0, limit - currentCount - 1) };
  }

  /** Clears rate-limit keys (useful in automated tests). */
  async clearRateLimits(): Promise<void> {
    const keys = await this.redis.keys('auth:rl:*');
    if (keys.length > 0) {
      await this.redis.del(...keys);
    }
  }
}
