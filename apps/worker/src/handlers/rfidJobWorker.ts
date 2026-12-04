import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { DomainEventEnvelope } from "@jewelcore/shared";
import { getRfidJobById, listRfidJobItems } from "@jewelcore/database";
import { QUEUE_NAMES } from "../infrastructure/queueConfig.js";
import { workerLogger } from "../infrastructure/logger.js";
import { getWorkerConfig } from "../config.js";
import { getRedisConnectionOptions } from "../infrastructure/redis.js";

export interface RfidJobDispatchResult {
  jobId: string;
  organizationId: string;
  status: string;
  itemCount: number;
  verifiedAt: string;
}

export async function processRfidJobOutboxEvent(
  envelope: DomainEventEnvelope,
): Promise<RfidJobDispatchResult> {
  const payload = envelope.payload ?? {};
  const jobId = String(payload.jobId ?? envelope.aggregateId);
  const organizationId = String(payload.organizationId ?? "");

  let status = "QUEUED";
  let itemCount = Number(payload.totalItems ?? 0);

  if (organizationId) {
    const job = await getRfidJobById(jobId, organizationId);
    if (job) {
      status = job.status;
      const items = await listRfidJobItems(jobId);
      itemCount = items.length;
    }
  }

  workerLogger.info(
    {
      eventId: envelope.id,
      jobId,
      organizationId,
      status,
      itemCount,
    },
    `Processed RFID job outbox event '${envelope.type}' for job ${jobId}`,
  );

  return {
    jobId,
    organizationId,
    status,
    itemCount,
    verifiedAt: new Date().toISOString(),
  };
}

export function createRfidJobWorker(
  connection?: Redis,
): Worker<DomainEventEnvelope, RfidJobDispatchResult> {
  const config = getWorkerConfig();
  const conn = connection ?? getRedisConnectionOptions(config);

  return new Worker<DomainEventEnvelope, RfidJobDispatchResult>(
    QUEUE_NAMES.RFID_JOBS,
    async (job: Job<DomainEventEnvelope>) => {
      return await processRfidJobOutboxEvent(job.data);
    },
    {
      concurrency: config.WORKER_CONCURRENCY,
      connection: conn,
    },
  );
}
