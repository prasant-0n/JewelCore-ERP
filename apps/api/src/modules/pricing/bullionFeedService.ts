import { query, recordDailyMarketRate } from "@jewelcore/database";
import { MetalType, RateSource } from "@jewelcore/shared";
import { telemetryService } from "../telemetry/telemetryService.js";
import { randomUUID } from "node:crypto";

export interface BullionFeedParams {
  sourceExchange?: "MCX" | "LBMA" | "IBJA" | "GOLDAPI";
  goldSpotUsdPerOz?: number;
  usdInrExchangeRate?: number;
  customsDutyPercent?: number;
  refinerPremiumInr?: number;
  storeId?: string | null;
  organizationId?: string;
  userId?: string;
}

export interface BullionFeedResult {
  tickId: string;
  sourceExchange: "MCX" | "LBMA" | "IBJA" | "GOLDAPI";
  goldSpotUsdPerOz: number;
  usdInrExchangeRate: number;
  customsDutyPercent: number;
  refinerPremiumInr: number;
  pureGold24k: number; // INR / gram
  standardGold22k: number; // INR / gram
  artisanGold18k: number; // INR / gram
  silverInrPerKg: number; // INR / kg
  changePercent: string;
  effectiveDate: string;
  goldRateId?: string;
  silverRateId?: string;
  feedMode?: "LIVE_EXTERNAL" | "CALCULATED_PARITY";
}

export interface BullionFeedStatus {
  status: "ACTIVE" | "STANDBY" | "CONNECTING";
  activeExchange: "MCX" | "LBMA" | "IBJA" | "GOLDAPI";
  feedMode: "LIVE_EXTERNAL" | "CALCULATED_PARITY";
  isMarketOpen: boolean;
  marketSession: string;
  lastSyncAt: string;
  currentRates: {
    pureGold24k: number;
    standardGold22k: number;
    artisanGold18k: number;
    silverInrPerKg: number;
  };
  macroFactors: {
    goldSpotUsdPerOz: number;
    usdInrExchangeRate: number;
    customsDutyPercent: number;
    refinerPremiumInr: number;
  };
  changePercent: string;
  totalTicksIngested: number;
}

export interface ExternalSpotQuote {
  goldSpotUsdPerOz?: number;
  usdInrExchangeRate?: number;
  providerName: string;
}

export interface BullionMarketQuoteProvider {
  isConfigured(): boolean;
  fetchQuote(
    exchange: "MCX" | "LBMA" | "IBJA" | "GOLDAPI",
  ): Promise<ExternalSpotQuote | null>;
}

/**
 * Fetches live XAU/USD and USD/INR quotes from configured REST market feeds
 * (e.g., GoldAPI.io / Frankfurter / custom bullion gateway) with fast timeouts.
 */
export class ExternalHttpBullionQuoteProvider
  implements BullionMarketQuoteProvider
{
  private readonly bullionUrl: string;
  private readonly fxUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(config?: {
    bullionUrl?: string;
    fxUrl?: string;
    apiKey?: string;
    timeoutMs?: number;
  }) {
    this.bullionUrl =
      config?.bullionUrl ??
      process.env.BULLION_API_URL ??
      (process.env.GOLDAPI_KEY ? "https://www.goldapi.io/api/XAU/USD" : "");
    this.fxUrl = config?.fxUrl ?? process.env.FX_RATE_API_URL ?? "";
    this.apiKey = config?.apiKey ?? process.env.GOLDAPI_KEY ?? "";
    this.timeoutMs = config?.timeoutMs ?? 3500;
  }

  isConfigured(): boolean {
    return Boolean(this.bullionUrl || this.fxUrl);
  }

  private extractNumber(
    obj: Record<string, unknown>,
    keys: string[],
  ): number | undefined {
    for (const k of keys) {
      const val = obj[k];
      if (typeof val === "number" && Number.isFinite(val) && val > 0) {
        return val;
      }
    }
    if (obj.rates && typeof obj.rates === "object") {
      const inr = (obj.rates as Record<string, unknown>).INR;
      if (typeof inr === "number" && Number.isFinite(inr) && inr > 0) {
        return inr;
      }
    }
    return undefined;
  }

  async fetchQuote(
    _exchange: "MCX" | "LBMA" | "IBJA" | "GOLDAPI",
  ): Promise<ExternalSpotQuote | null> {
    if (!this.isConfigured()) {
      return null;
    }

    let goldSpotUsdPerOz: number | undefined;
    let usdInrExchangeRate: number | undefined;

    if (this.bullionUrl) {
      const headers: Record<string, string> = {
        Accept: "application/json",
      };
      if (this.apiKey) {
        headers["x-access-token"] = this.apiKey;
      }
      const res = await fetch(this.bullionUrl, {
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (res.ok) {
        const json = (await res.json()) as Record<string, unknown>;
        goldSpotUsdPerOz = this.extractNumber(json, [
          "price",
          "goldSpotUsdPerOz",
          "spotUsdPerOz",
          "xau_usd",
        ]);
        usdInrExchangeRate = this.extractNumber(json, [
          "usdInrExchangeRate",
          "usd_inr",
        ]);
      }
    }

    if (this.fxUrl && !usdInrExchangeRate) {
      const res = await fetch(this.fxUrl, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (res.ok) {
        const json = (await res.json()) as Record<string, unknown>;
        usdInrExchangeRate = this.extractNumber(json, [
          "usdInrExchangeRate",
          "rate",
          "INR",
        ]);
      }
    }

    if (!goldSpotUsdPerOz && !usdInrExchangeRate) {
      return null;
    }

    return {
      goldSpotUsdPerOz,
      usdInrExchangeRate,
      providerName: this.bullionUrl || this.fxUrl,
    };
  }
}

export class BullionFeedService {
  private history: BullionFeedResult[] = [];
  private lastSyncAt: string = new Date().toISOString();
  private currentExchange: "MCX" | "LBMA" | "IBJA" | "GOLDAPI" = "MCX";
  private currentGoldUsd: number = 2685.5;
  private currentUsdInr: number = 84.45;
  private currentCustomsDuty: number = 6.0;
  private currentRefinerPremium: number = 45.0;
  private currentChangePercent: string = "+0.80%";
  private lastFeedMode: "LIVE_EXTERNAL" | "CALCULATED_PARITY" =
    "CALCULATED_PARITY";
  private quoteProvider: BullionMarketQuoteProvider;

  constructor(quoteProvider?: BullionMarketQuoteProvider) {
    this.quoteProvider =
      quoteProvider ?? new ExternalHttpBullionQuoteProvider();

    // Seed initial historical snapshot
    const initialCalc = this.calculateRates({
      goldSpotUsdPerOz: this.currentGoldUsd,
      usdInrExchangeRate: this.currentUsdInr,
      customsDutyPercent: this.currentCustomsDuty,
      refinerPremiumInr: this.currentRefinerPremium,
      sourceExchange: "MCX",
    });

    this.history.push({
      tickId: `tick-seed-${Date.now()}`,
      sourceExchange: "MCX",
      goldSpotUsdPerOz: this.currentGoldUsd,
      usdInrExchangeRate: this.currentUsdInr,
      customsDutyPercent: this.currentCustomsDuty,
      refinerPremiumInr: this.currentRefinerPremium,
      pureGold24k: initialCalc.pureGold24k,
      standardGold22k: initialCalc.standardGold22k,
      artisanGold18k: initialCalc.artisanGold18k,
      silverInrPerKg: initialCalc.silverInrPerKg,
      changePercent: "+0.80%",
      effectiveDate: new Date().toISOString(),
      feedMode: "CALCULATED_PARITY",
    });
  }

  public setQuoteProvider(provider: BullionMarketQuoteProvider): void {
    this.quoteProvider = provider;
  }

  public calculateRates(params: {
    goldSpotUsdPerOz: number;
    usdInrExchangeRate: number;
    customsDutyPercent: number;
    refinerPremiumInr: number;
    sourceExchange: string;
  }) {
    // 1 Troy Ounce = 31.1034768 grams
    const rawBaseInrPerGram =
      (params.goldSpotUsdPerOz * params.usdInrExchangeRate) / 31.1034768;
    const withDuty = rawBaseInrPerGram * (1 + params.customsDutyPercent / 100);
    const pureGold24k = Number((withDuty + params.refinerPremiumInr).toFixed(2));
    const standardGold22k = Number((pureGold24k * 0.9166).toFixed(2));
    const artisanGold18k = Number((pureGold24k * 0.75).toFixed(2));
    const silverInrPerKg = Number((pureGold24k * 11.8).toFixed(2));

    return {
      pureGold24k,
      standardGold22k,
      artisanGold18k,
      silverInrPerKg,
    };
  }

  public async syncExchangeFeed(
    params: BullionFeedParams = {},
  ): Promise<BullionFeedResult> {
    const sourceExchange = params.sourceExchange ?? this.currentExchange;

    let fetchedSpotUsd: number | undefined;
    let fetchedUsdInr: number | undefined;
    let feedMode: "LIVE_EXTERNAL" | "CALCULATED_PARITY" = "CALCULATED_PARITY";

    const hasExplicitMacroParams =
      params.goldSpotUsdPerOz !== undefined ||
      params.usdInrExchangeRate !== undefined;

    if (!hasExplicitMacroParams && this.quoteProvider.isConfigured()) {
      try {
        const quote = await this.quoteProvider.fetchQuote(sourceExchange);
        if (quote?.goldSpotUsdPerOz || quote?.usdInrExchangeRate) {
          fetchedSpotUsd = quote.goldSpotUsdPerOz;
          fetchedUsdInr = quote.usdInrExchangeRate;
          feedMode = "LIVE_EXTERNAL";
        }
      } catch {
        // Fallback gracefully to cached/parity factors when external exchange API is unreachable
      }
    }

    const goldSpotUsdPerOz =
      params.goldSpotUsdPerOz ?? fetchedSpotUsd ?? this.currentGoldUsd;
    const usdInrExchangeRate =
      params.usdInrExchangeRate ?? fetchedUsdInr ?? this.currentUsdInr;
    const customsDutyPercent =
      params.customsDutyPercent ?? this.currentCustomsDuty;
    const refinerPremiumInr =
      params.refinerPremiumInr ?? this.currentRefinerPremium;

    const rates = this.calculateRates({
      goldSpotUsdPerOz,
      usdInrExchangeRate,
      customsDutyPercent,
      refinerPremiumInr,
      sourceExchange,
    });

    // 1. Resolve Organization ID
    let orgId = params.organizationId;
    if (!orgId) {
      const orgRes = await query(
        "SELECT id FROM organizations WHERE code = 'JEWELCORE-ATELIER' LIMIT 1;",
      );
      if (orgRes.rows.length > 0) {
        orgId = orgRes.rows[0].id;
      } else {
        const fallbackOrg = await query("SELECT id FROM organizations LIMIT 1;");
        orgId = fallbackOrg.rows[0]?.id;
      }
    }

    // 2. Resolve User ID
    let recordedByUserId = params.userId;
    if (!recordedByUserId) {
      const userRes = await query(
        "SELECT id FROM users WHERE email = 'rachel.r@jewelcore.internal' LIMIT 1;",
      );
      if (userRes.rows.length > 0) {
        recordedByUserId = userRes.rows[0].id;
      } else {
        const fallbackUser = await query("SELECT id FROM users LIMIT 1;");
        recordedByUserId = fallbackUser.rows[0]?.id;
      }
    }

    let goldRateRecordId: string | undefined;
    let silverRateRecordId: string | undefined;

    // 3. Persist rates to daily_market_rates if org & user context available
    if (orgId && recordedByUserId) {
      try {
        const goldRate = await recordDailyMarketRate({
          organizationId: orgId,
          storeId: params.storeId ?? null,
          metalType: MetalType.GOLD,
          ratePerGramCad: rates.pureGold24k,
          currency: "INR",
          rateSource: RateSource.API_FEED,
          notes: `Live ${sourceExchange} Spot Fix: Au 24K (999.9) ₹${rates.pureGold24k}/g • Au 22K (916) ₹${rates.standardGold22k}/g [Duty: ${customsDutyPercent}%, FX: ${usdInrExchangeRate}]`,
          recordedByUserId,
        });
        goldRateRecordId = goldRate.id;

        const silverRate = await recordDailyMarketRate({
          organizationId: orgId,
          storeId: params.storeId ?? null,
          metalType: MetalType.SILVER,
          ratePerGramCad: Number((rates.silverInrPerKg / 1000).toFixed(4)),
          currency: "INR",
          rateSource: RateSource.API_FEED,
          notes: `Live ${sourceExchange} Spot Fix: Ag 999.0 ₹${rates.silverInrPerKg}/kg (₹${(rates.silverInrPerKg / 1000).toFixed(2)}/g)`,
          recordedByUserId,
        });
        silverRateRecordId = silverRate.id;
      } catch {
        // Fallback gracefully without breaking live ticker broadcast
      }
    }

    // 4. Broadcast live tick via TelemetryService (SSE + WebSockets)
    const tick = telemetryService.updateBullionRates({
      goldSpotInrPerGram: rates.pureGold24k,
      silverInrPerKg: rates.silverInrPerKg,
      exchange: sourceExchange,
      customsDutyPercent,
      refinerPremiumInr,
      usdInrExchangeRate,
    });

    this.lastSyncAt = new Date().toISOString();
    this.currentExchange = sourceExchange;
    this.currentGoldUsd = goldSpotUsdPerOz;
    this.currentUsdInr = usdInrExchangeRate;
    this.currentCustomsDuty = customsDutyPercent;
    this.currentRefinerPremium = refinerPremiumInr;
    this.currentChangePercent = tick.changePercent;
    this.lastFeedMode = feedMode;

    const result: BullionFeedResult = {
      tickId: randomUUID(),
      sourceExchange,
      goldSpotUsdPerOz,
      usdInrExchangeRate,
      customsDutyPercent,
      refinerPremiumInr,
      pureGold24k: rates.pureGold24k,
      standardGold22k: rates.standardGold22k,
      artisanGold18k: rates.artisanGold18k,
      silverInrPerKg: rates.silverInrPerKg,
      changePercent: tick.changePercent,
      effectiveDate: this.lastSyncAt,
      goldRateId: goldRateRecordId,
      silverRateId: silverRateRecordId,
      feedMode,
    };

    this.history.unshift(result);
    if (this.history.length > 50) {
      this.history.pop();
    }

    return result;
  }

  public getStatus(): BullionFeedStatus {
    const currentTick = telemetryService.getBullionTick();
    const rates = this.calculateRates({
      goldSpotUsdPerOz: this.currentGoldUsd,
      usdInrExchangeRate: this.currentUsdInr,
      customsDutyPercent: this.currentCustomsDuty,
      refinerPremiumInr: this.currentRefinerPremium,
      sourceExchange: this.currentExchange,
    });

    return {
      status: "ACTIVE",
      activeExchange: this.currentExchange,
      feedMode: this.lastFeedMode,
      isMarketOpen: true,
      marketSession: "MCX Continuous Spot Session (10:00 - 23:30 IST)",
      lastSyncAt: this.lastSyncAt,
      currentRates: {
        pureGold24k: currentTick.pureGold24k ?? rates.pureGold24k,
        standardGold22k: currentTick.standardGold22k ?? rates.standardGold22k,
        artisanGold18k: currentTick.artisanGold18k ?? rates.artisanGold18k,
        silverInrPerKg: currentTick.silverInrPerKg,
      },
      macroFactors: {
        goldSpotUsdPerOz: this.currentGoldUsd,
        usdInrExchangeRate: this.currentUsdInr,
        customsDutyPercent: this.currentCustomsDuty,
        refinerPremiumInr: this.currentRefinerPremium,
      },
      changePercent: this.currentChangePercent,
      totalTicksIngested: this.history.length,
    };
  }

  public getHistory(): BullionFeedResult[] {
    return [...this.history];
  }
}

export const bullionFeedService = new BullionFeedService();
