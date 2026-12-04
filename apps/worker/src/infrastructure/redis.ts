import { Redis, type RedisOptions } from "ioredis";
import { getWorkerConfig, type WorkerConfig } from "../config.js";
import { workerLogger } from "./logger.js";

/**
 * Derives BullMQ-compatible Redis connection options from the worker configuration.
 * Note: BullMQ requires maxRetriesPerRequest: null on client connections.
 */
export function getRedisConnectionOptions(
  configOverride?: WorkerConfig,
): RedisOptions {
  const config = configOverride ?? getWorkerConfig();

  let host = config.REDIS_HOST;
  let port = config.REDIS_PORT;
  let password = config.REDIS_PASSWORD;
  let db = config.REDIS_DB;
  let useTls = config.REDIS_TLS;

  if (config.REDIS_URL) {
    try {
      const parsed = new URL(config.REDIS_URL);
      host = parsed.hostname || host;
      if (parsed.port) port = Number(parsed.port);
      if (parsed.password) password = decodeURIComponent(parsed.password);
      if (parsed.pathname && parsed.pathname.length > 1) {
        const parsedDb = Number(parsed.pathname.slice(1));
        if (!Number.isNaN(parsedDb)) db = parsedDb;
      }
      if (parsed.protocol === "rediss:") {
        useTls = true;
      }
    } catch {
      // Fallback to explicit REDIS_HOST/PORT fields if REDIS_URL is malformed
    }
  }

  const options: RedisOptions = {
    host,
    port,
    db,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    retryStrategy: (times: number) => {
      // Exponential backoff with a cap at 3000ms
      const delay = Math.min(times * 100, 3000);
      return delay;
    },
  };

  if (password) {
    options.password = password;
  }

  if (useTls) {
    options.tls = {};
  }

  return options;
}

/**
 * Creates and initializes an ioredis client instance.
 */
export function createRedisConnection(configOverride?: WorkerConfig): Redis {
  const options = getRedisConnectionOptions(configOverride);
  const client = new Redis(options);

  client.on("connect", () => {
    workerLogger.info(
      { host: options.host, port: options.port },
      "Connected to Redis instance",
    );
  });

  client.on("error", (err: Error) => {
    workerLogger.error({ err: err.message }, "Redis connection error occurred");
  });

  client.on("close", () => {
    workerLogger.warn("Redis connection closed");
  });

  return client;
}
