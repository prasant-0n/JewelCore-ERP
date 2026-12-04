import { describe, it, expect, vi, afterAll } from "vitest";
import {
  OutboxStatus,
  type OutboxEventRecord,
  type OutboxStoragePort,
  type DomainEventEnvelope,
} from "@jewelcore/shared";
import { pino } from "pino";
import {
  PostgresOutboxRelay,
  normalizeOutboxRecordToEnvelope,
} from "../src/engine/outboxRelay.js";
import { createRedisConnection } from "../src/infrastructure/redis.js";
import { RedisIdempotencyStoragePort } from "../src/infrastructure/redisIdempotencyPort.js";
import { getWorkerConfig } from "../src/config.js";

const silentLogger = pino({ level: "silent" });

describe("PostgresOutboxRelay & RedisIdempotencyStoragePort (Phase B Worker)", () => {
  const createdClients: Array<{ quit: () => Promise<string> }> = [];

  afterAll(async () => {
    for (const c of createdClients) {
      await c.quit().catch(() => {});
    }
  });

  it("normalizes legacy raw outbox payloads into valid DomainEventEnvelope contracts", () => {
    const record: OutboxEventRecord = {
      id: "0192e300-0000-7000-8000-000000009001",
      topic: "rfid.job.created",
      payloadJson: {
        jobId: "job-uuid-123",
        organizationId: "org-uuid-123",
        totalItems: 3,
      },
      status: OutboxStatus.PENDING,
      retryCount: 0,
      lastError: null,
      createdAt: "2026-12-04T12:00:00.000Z",
      publishedAt: null,
    };

    const envelope = normalizeOutboxRecordToEnvelope(record);
    expect(envelope.id).toBe(record.id);
    expect(envelope.type).toBe("rfid.job.created");
    expect(envelope.aggregateId).toBe("job-uuid-123");
    expect(envelope.payload).toEqual(record.payloadJson);
  });

  it("dispatches pending outbox events and routes exhausted failures to DLQ", async () => {
    const records: OutboxEventRecord[] = [
      {
        id: "0192e300-0000-7000-8000-000000009010",
        topic: "rfid.job.created",
        payloadJson: { jobId: "job-10", totalItems: 1 },
        status: OutboxStatus.PENDING,
        retryCount: 0,
        lastError: null,
        createdAt: "2026-12-04T12:00:00.000Z",
        publishedAt: null,
      },
      {
        id: "0192e300-0000-7000-8000-000000009011",
        topic: "inventory.item.born",
        payloadJson: { itemId: "item-11" },
        status: OutboxStatus.PENDING,
        retryCount: 1,
        lastError: "Prior transient timeout",
        createdAt: "2026-12-04T12:00:01.000Z",
        publishedAt: null,
      },
    ];

    const dispatchedIds: string[] = [];
    const failedCalls: Array<{ id: string; retryCount: number }> = [];
    const dlqCalls: string[] = [];

    const mockStorage: OutboxStoragePort = {
      async save() {},
      async fetchPending() {
        return records;
      },
      async markDispatched(id) {
        dispatchedIds.push(id);
      },
      async markFailed(id, _reason, retryCount) {
        failedCalls.push({ id, retryCount });
      },
    };

    const mockPublish = vi.fn(
      async (topic: string, envelope: DomainEventEnvelope) => {
        if (topic === "inventory.item.born") {
          throw new Error("Queue unavailable");
        }
        return { messageId: envelope.id };
      },
    );

    const relay = new PostgresOutboxRelay({
      storage: mockStorage,
      publisher: {
        publish: mockPublish,
        publishDeadLetter: async (rec) => {
          dlqCalls.push(rec.id);
        },
      },
      maxRetries: 2,
      logger: silentLogger,
    });

    const count = await relay.dispatchPending(10);
    expect(count).toBe(1);
    expect(dispatchedIds).toEqual(["0192e300-0000-7000-8000-000000009010"]);
    expect(failedCalls).toEqual([
      { id: "0192e300-0000-7000-8000-000000009011", retryCount: 2 },
    ]);
    expect(dlqCalls).toEqual(["0192e300-0000-7000-8000-000000009011"]);
  });

  it("enforces atomic Redis SET PX NX idempotency across concurrent event delivery", async () => {
    const config = getWorkerConfig({
      REDIS_HOST: process.env.REDIS_HOST ?? "127.0.0.1",
      REDIS_PORT: process.env.REDIS_PORT ?? "6380",
    });
    const redis = createRedisConnection(config);
    createdClients.push(redis);

    const port = new RedisIdempotencyStoragePort(redis, {
      keyPrefix: "jewelcore:test:idemp:",
    });

    const testKey = `evt-${Date.now()}`;
    await redis.del(`jewelcore:test:idemp:${testKey}`);

    const first = await port.acquire(testKey, 5000);
    expect(first.acquired).toBe(true);
    expect(first.state).toBe("ACQUIRED");

    const second = await port.acquire(testKey, 5000);
    expect(second.acquired).toBe(false);
    expect(second.state).toBe("ACQUIRED");

    await port.complete(testKey, { ok: true });
    const third = await port.acquire(testKey, 5000);
    expect(third.acquired).toBe(false);
    expect(third.state).toBe("COMPLETED");
    expect(third.cachedResult).toEqual({ ok: true });

    await port.fail(testKey, "Reset for cleanup");
    const afterFail = await port.acquire(testKey, 5000);
    expect(afterFail.acquired).toBe(true);

    await redis.del(`jewelcore:test:idemp:${testKey}`);
  });
});
