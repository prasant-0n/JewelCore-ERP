import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import {
  type DomainEventEnvelope,
  type EventPublisherPort,
  type OutboxEventRecord,
  type OutboxRelayPort,
  type OutboxStoragePort,
} from "@jewelcore/shared";
import {
  QUEUE_NAMES,
  defaultJobOptions,
  dlqJobOptions,
} from "../infrastructure/queueConfig.js";
import { getWorkerConfig } from "../config.js";
import { getRedisConnectionOptions } from "../infrastructure/redis.js";
import { workerLogger } from "../infrastructure/logger.js";

/**
 * BullMQ implementation of EventPublisherPort that routes outbox topics to specialized queues.
 */
export class BullMqEventPublisher implements EventPublisherPort {
  private readonly queues = new Map<string, Queue>();
  private readonly connectionOptions: ReturnType<typeof getRedisConnectionOptions>;

  constructor(connection?: Redis) {
    this.connectionOptions = connection
      ? (connection as unknown as ReturnType<typeof getRedisConnectionOptions>)
      : getRedisConnectionOptions(getWorkerConfig());
  }

  private getOrCreateQueue(queueName: string): Queue {
    const existing = this.queues.get(queueName);
    if (existing) return existing;

    const queue = new Queue(queueName, {
      connection: this.connectionOptions,
      defaultJobOptions:
        queueName === QUEUE_NAMES.DEAD_LETTER
          ? dlqJobOptions
          : defaultJobOptions,
    });
    this.queues.set(queueName, queue);
    return queue;
  }

  private resolveQueueForTopic(topic: string): string {
    if (topic.startsWith("rfid.job.")) {
      return QUEUE_NAMES.RFID_JOBS;
    }
    return QUEUE_NAMES.DOMAIN_EVENTS;
  }

  async publish(
    topic: string,
    event: DomainEventEnvelope,
  ): Promise<{ messageId: string }> {
    const queueName = this.resolveQueueForTopic(topic);
    const queue = this.getOrCreateQueue(queueName);
    const job = await queue.add(topic, event, {
      ...defaultJobOptions,
      jobId: event.id,
    });
    return { messageId: String(job.id ?? event.id) };
  }

  async publishDeadLetter(
    record: OutboxEventRecord,
    errorReason: string,
  ): Promise<void> {
    const dlq = this.getOrCreateQueue(QUEUE_NAMES.DEAD_LETTER);
    await dlq.add(
      `dlq:${record.topic}`,
      {
        outboxId: record.id,
        topic: record.topic,
        payloadJson: record.payloadJson,
        retryCount: record.retryCount,
        errorReason,
        failedAt: new Date().toISOString(),
      },
      {
        ...dlqJobOptions,
        jobId: `dlq-${record.id}`,
      },
    );
  }

  async close(): Promise<void> {
    for (const queue of this.queues.values()) {
      await queue.close();
    }
    this.queues.clear();
  }
}

export function normalizeOutboxRecordToEnvelope(
  record: OutboxEventRecord,
): DomainEventEnvelope {
  const raw = record.payloadJson ?? {};
  if (
    typeof raw.id === "string" &&
    typeof raw.type === "string" &&
    typeof raw.aggregateId === "string" &&
    typeof raw.payload === "object"
  ) {
    return raw as unknown as DomainEventEnvelope;
  }

  const fallbackAggregateId =
    typeof raw.jobId === "string"
      ? raw.jobId
      : typeof raw.aggregateId === "string"
        ? raw.aggregateId
        : record.id;

  return {
    id: record.id,
    type: record.topic,
    version: 1,
    occurredAt: record.createdAt,
    aggregateType: record.topic.split(".")[0] ?? "OutboxEvent",
    aggregateId: fallbackAggregateId,
    correlationId:
      typeof raw.correlationId === "string" ? raw.correlationId : record.id,
    payload: raw,
    metadata: {
      actorType: "SYSTEM",
      schemaVersion: "1.0.0",
    },
  };
}

export interface PostgresOutboxRelayOptions {
  storage: OutboxStoragePort;
  publisher: EventPublisherPort & {
    publishDeadLetter?: (
      record: OutboxEventRecord,
      errorReason: string,
    ) => Promise<void>;
  };
  pollIntervalMs?: number;
  batchSize?: number;
  maxRetries?: number;
  logger?: Logger;
}

/**
 * Polling PostgreSQL Transactional Outbox Relay that dispatches pending events to BullMQ.
 */
export class PostgresOutboxRelay implements OutboxRelayPort {
  private readonly storage: OutboxStoragePort;
  private readonly publisher: PostgresOutboxRelayOptions["publisher"];
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly maxRetries: number;
  private readonly logger: Logger;

  private timer: NodeJS.Timeout | null = null;
  private isPolling = false;
  private isRunning = false;

  constructor(options: PostgresOutboxRelayOptions) {
    this.storage = options.storage;
    this.publisher = options.publisher;
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.batchSize = options.batchSize ?? 50;
    this.maxRetries = options.maxRetries ?? 5;
    this.logger = options.logger ?? workerLogger;
  }

  async dispatchPending(limit: number = this.batchSize): Promise<number> {
    if (this.isPolling) {
      return 0;
    }

    this.isPolling = true;
    let dispatchedCount = 0;

    try {
      const pendingRecords = await this.storage.fetchPending(limit);
      for (const record of pendingRecords) {
        try {
          const envelope = normalizeOutboxRecordToEnvelope(record);
          const { messageId } = await this.publisher.publish(
            record.topic,
            envelope,
          );
          await this.storage.markDispatched(
            record.id,
            new Date().toISOString(),
          );
          dispatchedCount++;
          this.logger.debug(
            { outboxId: record.id, topic: record.topic, messageId },
            "Dispatched outbox event to BullMQ",
          );
        } catch (err: unknown) {
          const errorReason = err instanceof Error ? err.message : String(err);
          const nextRetryCount = record.retryCount + 1;
          await this.storage.markFailed(record.id, errorReason, nextRetryCount);

          if (
            nextRetryCount >= this.maxRetries &&
            this.publisher.publishDeadLetter
          ) {
            try {
              await this.publisher.publishDeadLetter(
                { ...record, retryCount: nextRetryCount },
                errorReason,
              );
            } catch (dlqErr: unknown) {
              this.logger.error(
                {
                  outboxId: record.id,
                  err: dlqErr instanceof Error ? dlqErr.message : String(dlqErr),
                },
                "Failed to route exhausted outbox event to DLQ",
              );
            }
          }

          this.logger.warn(
            {
              outboxId: record.id,
              topic: record.topic,
              retryCount: nextRetryCount,
              err: errorReason,
            },
            "Failed to dispatch outbox event",
          );
        }
      }
    } finally {
      this.isPolling = false;
    }

    return dispatchedCount;
  }

  async start(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;

    // Immediate initial flush on startup
    try {
      await this.dispatchPending(this.batchSize);
    } catch (err: unknown) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "Initial outbox poll failed; will retry on schedule",
      );
    }

    this.timer = setInterval(() => {
      void this.dispatchPending(this.batchSize).catch((err: unknown) => {
        this.logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "Scheduled outbox poll error",
        );
      });
    }, this.pollIntervalMs);
  }

  async stop(): Promise<void> {
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    while (this.isPolling) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}
