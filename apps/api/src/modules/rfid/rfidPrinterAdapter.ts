import net from "node:net";
import {
  RfidJobItemStatus,
  RfidFrequencyBand,
  type RfidJobRecord,
} from "@jewelcore/shared";
import {
  getRfidJobById,
  listRfidJobItems,
  processRfidJobItem,
  createRfidTag,
  assignRfidTag,
} from "@jewelcore/database";

export interface RfidEncodeResult {
  success: boolean;
  epc: string;
  tid?: string;
  errorMessage?: string;
  isRetryable?: boolean;
}

export interface RfidPrinterAdapter {
  encodeTag(params: {
    printerDeviceId: string;
    targetEpc?: string | null;
    inventoryItemId: string;
    attempt?: number;
  }): Promise<RfidEncodeResult>;
}

/**
 * Standard RFID Hardware Printer / Encoder Simulator.
 * Simulates thermal transfer printing & UHF RFID encoding stations (e.g. Zebra ZT411 RFID, Sato CL4NX).
 */
export class SimulatedRfidPrinterAdapter implements RfidPrinterAdapter {
  private failAttemptsRemaining = 0;
  private failErrorMessage =
    "Hardware socket disconnect during transponder write";

  /**
   * Configures transient simulated failures to test retry & backoff behavior.
   */
  public simulateTransientFailures(
    attempts: number,
    errorMessage?: string,
  ): void {
    this.failAttemptsRemaining = attempts;
    if (errorMessage) {
      this.failErrorMessage = errorMessage;
    }
  }

  public async encodeTag(params: {
    printerDeviceId: string;
    targetEpc?: string | null;
    inventoryItemId: string;
    attempt?: number;
  }): Promise<RfidEncodeResult> {
    if (this.failAttemptsRemaining > 0) {
      this.failAttemptsRemaining--;
      return {
        success: false,
        epc: params.targetEpc ?? "",
        errorMessage: this.failErrorMessage,
        isRetryable: true,
      };
    }

    const cleanItemId = params.inventoryItemId.replace(/-/g, "").toUpperCase();
    const epc = params.targetEpc ?? `E28011606${cleanItemId.substring(0, 15)}`;

    return {
      success: true,
      epc,
      tid: `E2801160${cleanItemId.substring(15, 31) || "0000000000000001"}`,
    };
  }
}

export interface ZebraPrinterConfig {
  host: string;
  port?: number;
  timeoutMs?: number;
}

/**
 * Direct TCP Raw Socket (Port 9100) Zebra ZPL-II & UHF Gen2 RFID Printer Adapter.
 * Connects over LAN/VPN to Zebra ZT411R / ZD621R encoders and dispatches hardware ZPL frames.
 */
export class ZebraNetworkPrinterAdapter implements RfidPrinterAdapter {
  private readonly host: string;
  private readonly port: number;
  private readonly timeoutMs: number;

  constructor(config: ZebraPrinterConfig) {
    this.host = config.host;
    this.port = config.port ?? 9100;
    this.timeoutMs = config.timeoutMs ?? 4000;
  }

  public buildZplRfidCommand(params: {
    inventoryItemId: string;
    epcHex: string;
  }): string {
    return [
      "^XA",
      "^RS8,,,3",
      `^RFW,H,,,^FD${params.epcHex}^FS`,
      "^FO30,20^A0N,22,22^FDJEWELCORE ATELIER^FS",
      `^FO30,50^BCN,35,Y,N,N^FD${params.inventoryItemId.slice(0, 18)}^FS`,
      "^XZ",
    ].join("\n");
  }

  public async encodeTag(params: {
    printerDeviceId: string;
    targetEpc?: string | null;
    inventoryItemId: string;
    attempt?: number;
  }): Promise<RfidEncodeResult> {
    const cleanItemId = params.inventoryItemId.replace(/-/g, "").toUpperCase();
    const epcHex = (
      params.targetEpc?.replace(/[^0-9A-Fa-f]/g, "") ||
      `E28011606${cleanItemId.substring(0, 15)}`
    )
      .padEnd(24, "0")
      .slice(0, 24)
      .toUpperCase();

    const zplFrame = this.buildZplRfidCommand({
      inventoryItemId: params.inventoryItemId,
      epcHex,
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const socket = net.createConnection(
          { host: this.host, port: this.port },
          () => {
            socket.write(`${zplFrame}\n`, "utf8", (err) => {
              if (err) {
                socket.destroy();
                reject(err);
                return;
              }
              socket.end(() => resolve());
            });
          },
        );

        socket.setTimeout(this.timeoutMs);
        socket.once("timeout", () => {
          socket.destroy();
          reject(
            new Error(
              `Zebra printer TCP timeout (${this.host}:${this.port} after ${this.timeoutMs}ms)`,
            ),
          );
        });
        socket.once("error", (err) => {
          socket.destroy();
          reject(err);
        });
      });

      return {
        success: true,
        epc: params.targetEpc ?? epcHex,
        tid: `E2801160${cleanItemId.substring(15, 31) || "0000000000000001"}`,
      };
    } catch (err: unknown) {
      return {
        success: false,
        epc: params.targetEpc ?? "",
        errorMessage:
          err instanceof Error
            ? err.message
            : "Zebra printer socket write failed",
        isRetryable: true,
      };
    }
  }
}

export function createDefaultRfidPrinterAdapter(
  env: NodeJS.ProcessEnv = process.env,
): RfidPrinterAdapter {
  const mode = (env.RFID_PRINTER_MODE || "").toLowerCase();
  const host = env.ZEBRA_PRINTER_HOST;
  if ((mode === "network" || host) && env.NODE_ENV !== "test") {
    return new ZebraNetworkPrinterAdapter({
      host: host || "127.0.0.1",
      port: env.ZEBRA_PRINTER_PORT ? Number(env.ZEBRA_PRINTER_PORT) : 9100,
    });
  }
  return new SimulatedRfidPrinterAdapter();
}

/**
 * Executes batch RFID print and encoding job worker lifecycle (FEAT-RFID-03).
 *
 * Implements:
 * - Sequential or parallel item dispatch to hardware printer adapter
 * - Exponential backoff retry logic (up to maxRetries, default 3)
 * - Automatic RFID tag master creation and piece binding upon successful encoding
 * - Per-item and job aggregate status synchronization
 */
export async function executeRfidJobWorker(
  jobId: string,
  organizationId: string,
  options?: {
    printerAdapter?: RfidPrinterAdapter;
    maxRetries?: number;
    baseBackoffMs?: number;
    userId?: string;
  },
): Promise<RfidJobRecord> {
  const adapter = options?.printerAdapter ?? new SimulatedRfidPrinterAdapter();
  const maxRetries = options?.maxRetries ?? 3;
  const baseBackoffMs = options?.baseBackoffMs ?? 5; // 5ms for test speed, configurable

  const job = await getRfidJobById(jobId, organizationId);
  if (!job) {
    throw new Error(`RFID job with ID '${jobId}' not found`);
  }

  const items = await listRfidJobItems(jobId);
  const pendingItems = items.filter(
    (it) => it.status === RfidJobItemStatus.PENDING,
  );

  for (const item of pendingItems) {
    let success = false;
    let lastError = "Unknown encoding error";
    let encodedTagId: string | undefined;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const result = await adapter.encodeTag({
          printerDeviceId: job.printerDeviceId,
          targetEpc: item.targetEpc,
          inventoryItemId: item.inventoryItemId,
          attempt,
        });

        if (result.success) {
          success = true;

          // Register new active RFID tag in master repository
          const tag = await createRfidTag({
            organizationId: job.organizationId,
            epc: result.epc,
            tid: result.tid,
            frequencyBand: RfidFrequencyBand.UHF_860_960_MHZ,
          });

          // Bind tag to piece
          await assignRfidTag(
            {
              organizationId: job.organizationId,
              inventoryItemId: item.inventoryItemId,
              rfidTagId: tag.id,
            },
            { userId: options?.userId ?? job.createdByUserId },
          );

          encodedTagId = tag.id;
          break;
        } else {
          lastError = result.errorMessage ?? "Hardware encoding failed";
          if (!result.isRetryable) {
            break;
          }
        }
      } catch (err: any) {
        lastError = err.message ?? "Exception during hardware print dispatch";
      }

      if (attempt < maxRetries) {
        // Exponential backoff delay
        const delay = baseBackoffMs * Math.pow(2, attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    if (success && encodedTagId) {
      await processRfidJobItem(item.id, {
        status: RfidJobItemStatus.ENCODED,
        rfidTagId: encodedTagId,
      });
    } else {
      await processRfidJobItem(item.id, {
        status: RfidJobItemStatus.FAILED,
        errorMessage: lastError,
      });
    }
  }

  return (await getRfidJobById(jobId, organizationId))!;
}
