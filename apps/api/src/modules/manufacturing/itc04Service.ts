import { randomBytes } from "node:crypto";
import {
  Itc04ChallanStatus,
  KarigarLossStatus,
  type Itc04ChallanRecord,
  type CreateItc04ChallanInput,
  type KarigarSettlementRecord,
  type SettleKarigarLossInput,
  BadRequestError,
  NotFoundError,
  IamAuditCategory,
  IamAuditSeverity,
} from "@jewelcore/shared";
import {
  getNextItc04ChallanNumberFromDb,
  getNextKarigarDebitNoteNumberFromDb,
  listItc04ChallansFromDb,
  getItc04ChallanByIdOrNumberFromDb,
  insertItc04ChallanInDb,
  reconcileItc04ChallanByJobNumberInDb,
  insertKarigarSettlementInDb,
  listKarigarSettlementsFromDb,
} from "@jewelcore/database";
import { recordIamAuditEvent } from "../auth/authService.js";

const DEFAULT_STORE_ID = "0192e300-0001-7000-8000-000000000001";

/**
 * List all Form GST ITC-04 Delivery Challans from PostgreSQL
 */
export async function listItc04ChallansService(
  orgId: string,
): Promise<Itc04ChallanRecord[]> {
  return await listItc04ChallansFromDb(orgId);
}

/**
 * Get Form GST ITC-04 Challan by ID or Challan Number from PostgreSQL
 */
export async function getItc04ChallanByIdService(
  orgId: string,
  idOrNumber: string,
): Promise<Itc04ChallanRecord> {
  const challan = await getItc04ChallanByIdOrNumberFromDb(orgId, idOrNumber);
  if (!challan) {
    throw new NotFoundError(`Form GST ITC-04 Challan ${idOrNumber} not found`);
  }
  return challan;
}

/**
 * Issue new statutory Form GST ITC-04 Delivery Challan (persisted to PostgreSQL)
 */
export async function createItc04ChallanService(
  orgId: string,
  storeId: string,
  input: CreateItc04ChallanInput,
  userId?: string,
): Promise<Itc04ChallanRecord> {
  const challanNumber = await getNextItc04ChallanNumberFromDb();

  const qrPayload = JSON.stringify({
    chl: challanNumber,
    job: input.jobNumber,
    gstin: "27AAACJ8912K1Z5",
    krg: input.karigarGstinOrPan,
    netG: input.issuedGrossMetalGrams,
    val: input.declaredTaxableValueInr,
    seal: input.securitySealNumber,
  });

  const now = new Date().toISOString();
  const record: Itc04ChallanRecord = {
    id: `chl-${Date.now()}-${randomBytes(3).toString("hex")}`,
    organizationId: orgId,
    storeId: storeId || DEFAULT_STORE_ID,
    challanNumber,
    jobNumber: input.jobNumber,
    jobOrderId: input.jobOrderId,
    consignorName: "JewelCore Luxury Atelier Ltd.",
    consignorGstin: "27AAACJ8912K1Z5",
    consignorAddress: "Flagship Mumbai, Zaveri Bazaar Atelier Suite 101, Mumbai 400002",
    karigarId: input.karigarId,
    karigarCode: input.karigarCode,
    karigarName: input.karigarName,
    karigarGstinOrPan: input.karigarGstinOrPan,
    karigarAddress: input.karigarAddress,
    dispatchState: input.dispatchState,
    hsnCode: input.hsnCode,
    itemDescription: input.itemDescription,
    natureOfProcessing: input.natureOfProcessing,
    issuedPureGoldGrams: input.issuedPureGoldGrams,
    issuedAlloyGrams: input.issuedAlloyGrams,
    issuedGrossMetalGrams: input.issuedGrossMetalGrams,
    issuedDiamondCarats: input.issuedDiamondCarats,
    issuedGemstoneCarats: input.issuedGemstoneCarats,
    declaredTaxableValueInr: input.declaredTaxableValueInr,
    statutoryRule: "Rule 45(1) of CGST Rules, 2017 & Section 143",
    status: Itc04ChallanStatus.ISSUED_IN_TRANSIT,
    issuedAt: now,
    dueReturnDate: input.dueReturnDate,
    securitySealNumber: input.securitySealNumber,
    authorizedBy: input.authorizedBy,
    challanQrPayload: qrPayload,
    createdAt: now,
    updatedAt: now,
  };

  const persisted = await insertItc04ChallanInDb(record);

  try {
    await recordIamAuditEvent({
      action: "STATUTORY_ITC04_CHALLAN_GENERATED",
      category: IamAuditCategory.STATUTORY_COMPLIANCE,
      severity: IamAuditSeverity.INFO,
      stationId: "KARKHANA-ATELIER-01",
      ipAddress: "192.168.1.103 (Karkhana LAN)",
      actorUserId: userId || "SYSTEM",
      actorName: "Vikram Malhotra",
      actorEmail: "vikram@jewelcore.internal",
      actorRole: "PRODUCTION_DIRECTOR",
      details: `Statutory Form GST ITC-04 Delivery Challan ${challanNumber} generated for artisan ${input.karigarName} (${input.jobNumber})`,
      metadata: {
        challanNumber,
        jobNumber: input.jobNumber,
        grossMetalGrams: input.issuedGrossMetalGrams,
        taxableValue: input.declaredTaxableValueInr,
      },
    });
  } catch {
    // Non-fatal if audit logging fails
  }

  return persisted;
}

/**
 * Settle Karigar Shrinkage Loss & Reconcile Accounts in PostgreSQL
 */
export async function settleKarigarLossService(
  orgId: string,
  storeId: string,
  input: SettleKarigarLossInput,
  userId?: string,
): Promise<KarigarSettlementRecord> {
  if (!input.supervisorPin || input.supervisorPin !== "1234") {
    throw new BadRequestError("Invalid supervisor authorization PIN");
  }

  const totalReturned = input.returnedCraftedPieceGrams + input.returnedScrapMetalGrams;
  const unrecoveredLossGrams = Math.max(
    0,
    Number((input.issuedGrossMetalGrams - totalReturned).toFixed(3)),
  );
  const actualLossPct = Number(
    ((unrecoveredLossGrams / input.issuedGrossMetalGrams) * 100).toFixed(3),
  );
  const varianceLossPct = Number((actualLossPct - input.allowedTolerancePct).toFixed(3));

  let lossStatus: KarigarLossStatus;
  let excessFineGoldLossGrams = 0;
  let grossShrinkagePenaltyInr = 0;

  if (input.settlementType === "SUPERVISOR_WAIVER") {
    lossStatus = KarigarLossStatus.EXCESS_LOSS_WAIVED;
    excessFineGoldLossGrams = 0;
    grossShrinkagePenaltyInr = 0;
  } else if (varianceLossPct > 0.001) {
    lossStatus = KarigarLossStatus.EXCESS_LOSS_PENALIZED;
    const allowedLossGrams =
      (input.issuedGrossMetalGrams * input.allowedTolerancePct) / 100;
    excessFineGoldLossGrams = Number(
      Math.max(0, unrecoveredLossGrams - allowedLossGrams).toFixed(3),
    );
    grossShrinkagePenaltyInr = Math.round(
      excessFineGoldLossGrams * input.goldSpotFixRatePerGram,
    );
  } else {
    lossStatus = KarigarLossStatus.WITHIN_TOLERANCE;
    excessFineGoldLossGrams = 0;
    grossShrinkagePenaltyInr = 0;
  }

  const netSettlementAmountInr = Math.max(
    0,
    input.laborMakingChargesPayableInr - grossShrinkagePenaltyInr,
  );

  const debitNoteNumber =
    lossStatus === KarigarLossStatus.EXCESS_LOSS_PENALIZED && grossShrinkagePenaltyInr > 0
      ? await getNextKarigarDebitNoteNumberFromDb()
      : undefined;

  const now = new Date().toISOString();
  const settlement: KarigarSettlementRecord = {
    id: `set-${Date.now()}-${randomBytes(3).toString("hex")}`,
    organizationId: orgId,
    storeId: storeId || DEFAULT_STORE_ID,
    jobOrderId: input.jobOrderId,
    jobNumber: input.jobNumber,
    karigarId: input.karigarId,
    karigarCode: input.karigarCode,
    karigarName: input.karigarName,
    issuedGrossMetalGrams: input.issuedGrossMetalGrams,
    returnedCraftedPieceGrams: input.returnedCraftedPieceGrams,
    returnedScrapMetalGrams: input.returnedScrapMetalGrams,
    totalReturnedMetalGrams: Number(totalReturned.toFixed(3)),
    unrecoveredLossGrams,
    actualLossPct,
    allowedTolerancePct: input.allowedTolerancePct,
    varianceLossPct,
    lossStatus,
    excessFineGoldLossGrams,
    goldSpotFixRatePerGram: input.goldSpotFixRatePerGram,
    grossShrinkagePenaltyInr,
    laborMakingChargesPayableInr: input.laborMakingChargesPayableInr,
    netSettlementAmountInr,
    settlementType: input.settlementType,
    debitNoteNumber,
    supervisorPinVerified: true,
    supervisorNotes: input.supervisorNotes,
    settledAt: now,
    createdAt: now,
  };

  const persisted = await insertKarigarSettlementInDb(settlement);
  await reconcileItc04ChallanByJobNumberInDb(orgId, input.jobNumber);

  try {
    await recordIamAuditEvent({
      action: "KARIGAR_LOSS_SETTLED",
      category: IamAuditCategory.STATUTORY_COMPLIANCE,
      severity: IamAuditSeverity.INFO,
      stationId: "KARKHANA-ATELIER-01",
      ipAddress: "192.168.1.103 (Karkhana LAN)",
      actorUserId: userId || "SYSTEM",
      actorName: "Vikram Malhotra",
      actorEmail: "vikram@jewelcore.internal",
      actorRole: "PRODUCTION_DIRECTOR",
      details: `Artisan loss settled for ${input.karigarName} (${input.jobNumber}): status ${lossStatus}, penalty ₹${grossShrinkagePenaltyInr}`,
      metadata: {
        jobNumber: input.jobNumber,
        lossStatus,
        excessFineGoldLossGrams,
        grossShrinkagePenaltyInr,
        debitNoteNumber,
      },
    });
  } catch {
    // Non-fatal if audit logging fails
  }

  return persisted;
}

/**
 * List all Karigar Loss Settlements from PostgreSQL
 */
export async function listKarigarSettlementsService(
  orgId: string,
): Promise<KarigarSettlementRecord[]> {
  return await listKarigarSettlementsFromDb(orgId);
}
