/**
 * @jewelcore/worker
 * BullMQ background worker engine for asynchronous job processing and transactional outbox relay.
 */

export * from "./config.js";
export * from "./infrastructure/logger.js";
export * from "./infrastructure/redis.js";
export * from "./infrastructure/redisIdempotencyPort.js";
export * from "./infrastructure/queueConfig.js";
export * from "./infrastructure/workerFactory.js";
export * from "./engine/eventProcessor.js";
export * from "./engine/outboxRelay.js";
export * from "./lifecycle.js";
export * from "./handlers/vaultReconciliationWorker.js";
export * from "./handlers/merkleBatchingWorker.js";
export * from "./handlers/zplPrintSpoolerWorker.js";
export * from "./handlers/bullionFeedWorker.js";
export * from "./handlers/rfidJobWorker.js";

import { PostgresOutboxRepository, closePool } from "@jewelcore/database";
import { getWorkerConfig } from "./config.js";
import { workerLogger } from "./infrastructure/logger.js";
import { createRedisConnection } from "./infrastructure/redis.js";
import { RedisIdempotencyStoragePort } from "./infrastructure/redisIdempotencyPort.js";
import { QUEUE_NAMES } from "./infrastructure/queueConfig.js";
import { createDomainEventWorker } from "./infrastructure/workerFactory.js";
import { EventProcessor } from "./engine/eventProcessor.js";
import {
  BullMqEventPublisher,
  PostgresOutboxRelay,
} from "./engine/outboxRelay.js";
import { WorkerLifecycleManager } from "./lifecycle.js";
import { createVaultReconciliationWorker } from "./handlers/vaultReconciliationWorker.js";
import { createMerkleBatchWorker } from "./handlers/merkleBatchingWorker.js";
import { createZplPrintSpoolerWorker } from "./handlers/zplPrintSpoolerWorker.js";
import { createBullionFeedWorker } from "./handlers/bullionFeedWorker.js";
import { createRfidJobWorker } from "./handlers/rfidJobWorker.js";

export function bootstrapWorker(): WorkerLifecycleManager {
  const config = getWorkerConfig();
  workerLogger.info(
    "JewelCore BullMQ background worker engine initialized with active job pipelines and outbox relay.",
  );

  const lifecycle = new WorkerLifecycleManager();

  try {
    const idempotencyRedis = createRedisConnection(config);
    lifecycle.registerRedisClient(idempotencyRedis);

    const idempotencyPort = new RedisIdempotencyStoragePort(idempotencyRedis);
    const eventProcessor = new EventProcessor({
      queueName: QUEUE_NAMES.DOMAIN_EVENTS,
      idempotencyPort,
      logger: workerLogger,
    });

    const domainWorker = createDomainEventWorker(
      QUEUE_NAMES.DOMAIN_EVENTS,
      eventProcessor,
    );
    const rfidJobWorker = createRfidJobWorker();
    const vaultWorker = createVaultReconciliationWorker();
    const merkleWorker = createMerkleBatchWorker();
    const zplWorker = createZplPrintSpoolerWorker();
    const bullionWorker = createBullionFeedWorker();

    lifecycle.registerWorker(domainWorker);
    lifecycle.registerWorker(rfidJobWorker as any);
    lifecycle.registerWorker(vaultWorker as any);
    lifecycle.registerWorker(merkleWorker as any);
    lifecycle.registerWorker(zplWorker as any);
    lifecycle.registerWorker(bullionWorker as any);

    const outboxStorage = new PostgresOutboxRepository(
      config.OUTBOX_MAX_RETRIES,
    );
    const outboxPublisher = new BullMqEventPublisher();
    const outboxRelay = new PostgresOutboxRelay({
      storage: outboxStorage,
      publisher: outboxPublisher,
      pollIntervalMs: config.OUTBOX_POLL_INTERVAL_MS,
      batchSize: config.OUTBOX_BATCH_SIZE,
      maxRetries: config.OUTBOX_MAX_RETRIES,
      logger: workerLogger,
    });

    lifecycle.registerShutdownHook({
      name: "postgres-outbox-relay",
      close: async () => {
        await outboxRelay.stop();
        await outboxPublisher.close();
        await closePool();
      },
    });

    void outboxRelay.start();
  } catch (err: unknown) {
    workerLogger.warn({ err }, "Workers initialized in standalone mode");
  }

  lifecycle.setupSignalHandlers();

  return lifecycle;
}

// If executed directly
if (
  process.env.NODE_ENV !== "test" &&
  process.argv[1]?.endsWith("dist/index.js")
) {
  bootstrapWorker();
}
