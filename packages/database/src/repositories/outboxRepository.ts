import type { Pool, PoolClient } from "pg";
import {
  OutboxStatus,
  type OutboxEventRecord,
  type OutboxStoragePort,
  type TransactionContext,
} from "@jewelcore/shared";
import { getPool } from "../pool.js";

type Queryable = Pool | PoolClient;

interface OutboxSqlExecutor {
  query(
    text: string,
    values?: any[],
  ): Promise<{ rows: any[]; rowCount?: number | null }>;
}

function toIsoString(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") return new Date(val).toISOString();
  return new Date().toISOString();
}

function toIsoStringOrNull(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") return new Date(val).toISOString();
  return null;
}

function mapRowToOutboxRecord(row: any): OutboxEventRecord {
  const payload =
    typeof row.payload_json === "string"
      ? JSON.parse(row.payload_json)
      : (row.payload_json ?? {});

  return {
    id: row.id,
    topic: row.topic,
    payloadJson: payload,
    status: row.status as OutboxStatus,
    retryCount: Number(row.retry_count ?? 0),
    lastError: row.last_error ?? null,
    createdAt: toIsoString(row.created_at),
    publishedAt: toIsoStringOrNull(row.published_at),
  };
}

export async function saveOutboxEvent(
  event: OutboxEventRecord,
  tx?: TransactionContext | Queryable,
): Promise<OutboxEventRecord> {
  const executor = (tx ?? getPool()) as OutboxSqlExecutor;
  const res = await executor.query(
    `INSERT INTO outbox_events (
      id, topic, payload_json, status, retry_count, last_error, created_at, published_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (id) DO NOTHING
    RETURNING *`,
    [
      event.id,
      event.topic,
      JSON.stringify(event.payloadJson),
      event.status,
      event.retryCount,
      event.lastError,
      event.createdAt,
      event.publishedAt,
    ],
  );

  if (res.rows[0]) {
    return mapRowToOutboxRecord(res.rows[0]);
  }

  return event;
}

export async function fetchPendingOutboxEvents(
  limit: number = 50,
  clientOverride?: Queryable,
): Promise<OutboxEventRecord[]> {
  const executor = clientOverride ?? getPool();
  const res = await executor.query(
    `SELECT * FROM outbox_events
     WHERE status = 'PENDING'
     ORDER BY created_at ASC
     LIMIT $1`,
    [Math.max(1, limit)],
  );
  return res.rows.map(mapRowToOutboxRecord);
}

export async function markOutboxEventDispatched(
  id: string,
  publishedAt?: string,
  clientOverride?: Queryable,
): Promise<boolean> {
  const executor = clientOverride ?? getPool();
  const res = await executor.query(
    `UPDATE outbox_events
     SET status = 'PUBLISHED',
         published_at = COALESCE($2::timestamptz, clock_timestamp())
     WHERE id = $1 AND status = 'PENDING'`,
    [id, publishedAt ?? null],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function markOutboxEventFailed(
  id: string,
  errorReason: string,
  retryCount: number,
  markDeadLetter: boolean = true,
  clientOverride?: Queryable,
): Promise<boolean> {
  const executor = clientOverride ?? getPool();
  const nextStatus = markDeadLetter ? OutboxStatus.FAILED : OutboxStatus.PENDING;
  const res = await executor.query(
    `UPDATE outbox_events
     SET retry_count = $2,
         last_error = $3,
         status = $4
     WHERE id = $1`,
    [id, retryCount, errorReason.slice(0, 2000), nextStatus],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Durable PostgreSQL implementation of shared OutboxStoragePort.
 */
export class PostgresOutboxRepository implements OutboxStoragePort {
  private readonly maxRetries: number;

  constructor(maxRetries: number = 5) {
    this.maxRetries = maxRetries;
  }

  async save(event: OutboxEventRecord, tx?: TransactionContext): Promise<void> {
    await saveOutboxEvent(event, tx);
  }

  async fetchPending(limit: number): Promise<OutboxEventRecord[]> {
    return await fetchPendingOutboxEvents(limit);
  }

  async markDispatched(id: string, publishedAt?: string): Promise<void> {
    await markOutboxEventDispatched(id, publishedAt);
  }

  async markFailed(
    id: string,
    errorReason: string,
    retryCount: number,
  ): Promise<void> {
    const deadLetter = retryCount >= this.maxRetries;
    await markOutboxEventFailed(id, errorReason, retryCount, deadLetter);
  }
}

export const postgresOutboxRepository = new PostgresOutboxRepository();
