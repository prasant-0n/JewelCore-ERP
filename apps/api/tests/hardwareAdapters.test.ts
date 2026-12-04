import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { describe, it, expect, afterEach } from "vitest";
import {
  ExternalHttpBullionQuoteProvider,
  BullionFeedService,
} from "../src/modules/pricing/bullionFeedService.js";
import {
  ZebraNetworkPrinterAdapter,
  createDefaultRfidPrinterAdapter,
  SimulatedRfidPrinterAdapter,
} from "../src/modules/rfid/rfidPrinterAdapter.js";
import {
  parseMtSicsWeightResponse,
  telemetryService,
} from "../src/modules/telemetry/telemetryService.js";

describe("Phase B External Commodity & Hardware Adapters", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop()!;
      await fn().catch(() => {});
    }
  });

  it("fetches live XAU/USD and USD/INR quotes from HTTP providers and falls back cleanly on outage", async () => {
    let failMode = false;
    const server = http.createServer((req, res) => {
      if (failMode) {
        res.writeHead(503);
        res.end("Service Unavailable");
        return;
      }
      if (req.url === "/xau") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ price: 2800.0 }));
        return;
      }
      if (req.url === "/fx") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ rates: { INR: 86.0 } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${addr.port}`;
    closers.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );

    const provider = new ExternalHttpBullionQuoteProvider({
      bullionUrl: `${base}/xau`,
      fxUrl: `${base}/fx`,
      apiKey: "test-goldapi-key",
    });

    const service = new BullionFeedService(provider);
    const liveResult = await service.syncExchangeFeed({
      sourceExchange: "LBMA",
      customsDutyPercent: 6.0,
      refinerPremiumInr: 45.0,
    });

    expect(liveResult.feedMode).toBe("LIVE_EXTERNAL");
    expect(liveResult.goldSpotUsdPerOz).toBe(2800.0);
    expect(liveResult.usdInrExchangeRate).toBe(86.0);
    const expected24k = Number(
      (((2800.0 * 86.0) / 31.1034768) * 1.06 + 45.0).toFixed(2),
    );
    expect(liveResult.pureGold24k).toBe(expected24k);

    // Outage fallback test
    failMode = true;
    const fallbackResult = await service.syncExchangeFeed({
      sourceExchange: "MCX",
    });
    expect(fallbackResult.feedMode).toBe("CALCULATED_PARITY");
    expect(fallbackResult.goldSpotUsdPerOz).toBe(2800.0);
  });

  it("streams valid ZPL-II RFID encoding frames over TCP to Zebra network printers and flags unreachable hosts as retryable", async () => {
    const receivedFrames: string[] = [];
    let markFrameEnded!: () => void;
    const frameEnded = new Promise<void>((resolve) => {
      markFrameEnded = resolve;
    });

    const printerServer = net.createServer((socket) => {
      socket.on("data", (chunk) => {
        receivedFrames.push(chunk.toString("utf8"));
      });
      socket.on("end", () => {
        markFrameEnded();
      });
    });

    await new Promise<void>((resolve) =>
      printerServer.listen(0, "127.0.0.1", resolve),
    );
    const addr = printerServer.address() as AddressInfo;
    closers.push(
      () => new Promise<void>((resolve) => printerServer.close(() => resolve())),
    );

    const adapter = new ZebraNetworkPrinterAdapter({
      host: "127.0.0.1",
      port: addr.port,
      timeoutMs: 1000,
    });

    const result = await adapter.encodeTag({
      printerDeviceId: "ZEBRA-ZT411-VAULT-01",
      targetEpc: "E28011606000000000001234",
      inventoryItemId: "0192e300-0001-7000-8000-000000000099",
    });

    await frameEnded;

    expect(result.success).toBe(true);
    expect(result.epc).toBe("E28011606000000000001234");
    expect(receivedFrames.join("")).toContain("^XA");
    expect(receivedFrames.join("")).toContain("^RFW,H,,,^FDE28011606000000000001234^FS");
    expect(receivedFrames.join("")).toContain("^XZ");

    // Unreachable port returns retryable failure instead of crashing worker loop
    const deadAdapter = new ZebraNetworkPrinterAdapter({
      host: "127.0.0.1",
      port: 1,
      timeoutMs: 300,
    });
    const failed = await deadAdapter.encodeTag({
      printerDeviceId: "ZEBRA-OFFLINE",
      inventoryItemId: "0192e300-0001-7000-8000-000000000099",
    });
    expect(failed.success).toBe(false);
    expect(failed.isRetryable).toBe(true);

    expect(createDefaultRfidPrinterAdapter({ NODE_ENV: "test" })).toBeInstanceOf(
      SimulatedRfidPrinterAdapter,
    );
    expect(
      createDefaultRfidPrinterAdapter({
        NODE_ENV: "production",
        ZEBRA_PRINTER_HOST: "192.168.1.220",
      }),
    ).toBeInstanceOf(ZebraNetworkPrinterAdapter);
  });

  it("parses MT-SICS ASCII scale responses and polls TCP serial hardware bridges", async () => {
    expect(parseMtSicsWeightResponse("S S     14.8520 g")).toEqual({
      weightGrams: 14.852,
      unit: "g",
      isStable: true,
      rawLine: "S S     14.8520 g",
    });

    expect(parseMtSicsWeightResponse("S D      5.1200 g")).toEqual({
      weightGrams: 5.12,
      unit: "g",
      isStable: false,
      rawLine: "S D      5.1200 g",
    });

    expect(parseMtSicsWeightResponse("S +")).toBeNull();

    const scaleServer = net.createServer((socket) => {
      socket.on("data", (chunk) => {
        if (chunk.toString("utf8").includes("SI")) {
          socket.write("S S     22.6410 g\r\n");
        }
      });
    });

    await new Promise<void>((resolve) =>
      scaleServer.listen(0, "127.0.0.1", resolve),
    );
    const addr = scaleServer.address() as AddressInfo;
    closers.push(
      () => new Promise<void>((resolve) => scaleServer.close(() => resolve())),
    );

    const reading = await telemetryService.pollScaleBridge({
      host: "127.0.0.1",
      port: addr.port,
      timeoutMs: 1000,
    });

    expect(reading.weightGrams).toBe(22.641);
    expect(reading.isStable).toBe(true);
  });
});
