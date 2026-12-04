import type { Redis } from "ioredis";
import {
  IdempotencyState,
  type IdempotencyAcquireResult,
  type IdempotencyStoragePort,
} from "@jewelcore/shared";

interface StoredIdempotencyRecord {
  state: IdempotencyState;
  cachedResult?: unknown;
  updatedAt: string;
}

/**
 * Durable Redis-backed Idempotency Storage Port using atomic SET PX NX locking.
 */
export class RedisIdempotencyStoragePort implements IdempotencyStoragePort {
  private readonly redis: Redis;
  private readonly keyPrefix: string;
  private readonly completedTtlMs: number;

  constructor(
    redis: Redis,
    options?: { keyPrefix?: string; completedTtlMs?: number },
  ) {
    this.redis = redis;
    this.keyPrefix = options?.keyPrefix ?? "jewelcore:idempotency:";
    this.completedTtlMs = options?.completedTtlMs ?? 24 * 60 * 60 * 1000;
  }

  private fullKey(key: string): string {
    return `${this.keyPrefix}${key}`;
  }

  async acquire(
    key: string,
    ttlMs: number = 60000,
  ): Promise<IdempotencyAcquireResult> {
    const namespaced = this.fullKey(key);
    const initialValue: StoredIdempotencyRecord = {
      state: IdempotencyState.ACQUIRED,
      updatedAt: new Date().toISOString(),
    };

    const setResult = await this.redis.set(
      namespaced,
      JSON.stringify(initialValue),
      "PX",
      Math.max(1000, ttlMs),
      "NX",
    );

    if (setResult === "OK") {
      return { acquired: true, state: IdempotencyState.ACQUIRED };
    }

    const existingRaw = await this.redis.get(namespaced);
    if (!existingRaw) {
      // Key expired between SET NX and GET; retry once cleanly
      const retry = await this.redis.set(
        namespaced,
        JSON.stringify(initialValue),
        "PX",
        Math.max(1000, ttlMs),
        "NX",
      );
      if (retry === "OK") {
        return { acquired: true, state: IdempotencyState.ACQUIRED };
      }
      return { acquired: false, state: IdempotencyState.ACQUIRED };
    }

    try {
      const parsed = JSON.parse(existingRaw) as StoredIdempotencyRecord;
      return {
        acquired: false,
        state: parsed.state,
        cachedResult: parsed.cachedResult,
      };
    } catch {
      return { acquired: false, state: IdempotencyState.ACQUIRED };
    }
  }

  async complete(key: string, result?: unknown): Promise<void> {
    const record: StoredIdempotencyRecord = {
      state: IdempotencyState.COMPLETED,
      cachedResult: result,
      updatedAt: new Date().toISOString(),
    };
    await this.redis.set(
      this.fullKey(key),
      JSON.stringify(record),
      "PX",
      this.completedTtlMs,
    );
  }

  async fail(key: string, _reason: string): Promise<void> {
    await this.redis.del(this.fullKey(key));
  }
}
