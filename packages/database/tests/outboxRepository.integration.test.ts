import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { OutboxStatus } from "@jewelcore/shared";
import {
  runAllMigrations,
  closePool,
  query,
  uuidv7,
  PostgresOutboxRepository,
} from "../src/index.js";

describe("PostgresOutboxRepository (Phase B Outbox Persistence)", () => {
  const testTopicPrefix = "test.phaseb.outbox.";

  async function cleanOutboxFixtures() {
    await query("DELETE FROM outbox_events WHERE topic LIKE $1;", [
      `${testTopicPrefix}%`,
    ]);
  }

  beforeAll(async () => {
    await runAllMigrations();
    await cleanOutboxFixtures();
  });

  afterAll(async () => {
    try {
      await cleanOutboxFixtures();
    } finally {
      await closePool();
    }
  });

  it("saves pending outbox events, fetches in chronological order, and marks dispatched", async () => {
    const repo = new PostgresOutboxRepository(3);
    const id1 = uuidv7();
    const id2 = uuidv7();

    await repo.save({
      id: id1,
      topic: `${testTopicPrefix}created`,
      payloadJson: { jobId: "job-001", totalItems: 4 },
      status: OutboxStatus.PENDING,
      retryCount: 0,
      lastError: null,
      createdAt: new Date(Date.now() - 2000).toISOString(),
      publishedAt: null,
    });

    await repo.save({
      id: id2,
      topic: `${testTopicPrefix}updated`,
      payloadJson: { jobId: "job-002", totalItems: 2 },
      status: OutboxStatus.PENDING,
      retryCount: 0,
      lastError: null,
      createdAt: new Date().toISOString(),
      publishedAt: null,
    });

    const pending = await repo.fetchPending(50);
    const ours = pending.filter((r) => r.id === id1 || r.id === id2);
    expect(ours.map((r) => r.id)).toEqual([id1, id2]);

    await repo.markDispatched(id1);
    const afterDispatch = await repo.fetchPending(50);
    expect(afterDispatch.some((r) => r.id === id1)).toBe(false);
    expect(afterDispatch.some((r) => r.id === id2)).toBe(true);

    const dbRow = await query("SELECT status, published_at FROM outbox_events WHERE id = $1;", [
      id1,
    ]);
    expect(dbRow.rows[0]?.status).toBe("PUBLISHED");
    expect(dbRow.rows[0]?.published_at).not.toBeNull();
  });

  it("retains PENDING during retry threshold and marks FAILED when maxRetries reached", async () => {
    const repo = new PostgresOutboxRepository(2);
    const id = uuidv7();

    await repo.save({
      id,
      topic: `${testTopicPrefix}failure`,
      payloadJson: { test: true },
      status: OutboxStatus.PENDING,
      retryCount: 0,
      lastError: null,
      createdAt: new Date().toISOString(),
      publishedAt: null,
    });

    await repo.markFailed(id, "Redis socket temporarily unavailable", 1);
    let row = await query(
      "SELECT status, retry_count, last_error FROM outbox_events WHERE id = $1;",
      [id],
    );
    expect(row.rows[0]?.status).toBe("PENDING");
    expect(Number(row.rows[0]?.retry_count)).toBe(1);

    await repo.markFailed(id, "Permanent broker failure", 2);
    row = await query(
      "SELECT status, retry_count, last_error FROM outbox_events WHERE id = $1;",
      [id],
    );
    expect(row.rows[0]?.status).toBe("FAILED");
    expect(Number(row.rows[0]?.retry_count)).toBe(2);
    expect(row.rows[0]?.last_error).toContain("Permanent broker failure");
  });
});
