import type { Pool, PoolClient } from "pg";
import { getPool } from "../pool.js";
import {
  Itc04ChallanStatus,
  JobWorkProcessingType,
  KarigarLossStatus,
  type Itc04ChallanRecord,
  type KarigarSettlementRecord,
} from "@jewelcore/shared";

type Queryable = Pool | PoolClient;

const DEFAULT_STORE_ID = "0192e300-0001-7000-8000-000000000001";

function toIsoString(val: Date | string | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapRowToItc04Challan(row: any): Itc04ChallanRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    storeId: row.store_id ?? DEFAULT_STORE_ID,
    challanNumber: row.challan_number,
    jobNumber: row.job_number,
    jobOrderId: row.job_order_id,
    consignorName: row.consignor_name,
    consignorGstin: row.consignor_gstin,
    consignorAddress: row.consignor_address,
    karigarId: row.karigar_id,
    karigarCode: row.karigar_code,
    karigarName: row.karigar_name,
    karigarGstinOrPan: row.karigar_gstin_or_pan,
    karigarAddress: row.karigar_address,
    dispatchState: row.dispatch_state,
    hsnCode: row.hsn_code,
    itemDescription: row.item_description,
    natureOfProcessing: row.nature_of_processing as JobWorkProcessingType,
    issuedPureGoldGrams: Number(row.issued_pure_gold_grams),
    issuedAlloyGrams: Number(row.issued_alloy_grams),
    issuedGrossMetalGrams: Number(row.issued_gross_metal_grams),
    issuedDiamondCarats: Number(row.issued_diamond_carats),
    issuedGemstoneCarats: Number(row.issued_gemstone_carats),
    declaredTaxableValueInr: Number(row.declared_taxable_value_inr),
    statutoryRule: row.statutory_rule,
    status: row.status as Itc04ChallanStatus,
    issuedAt: toIsoString(row.issued_at),
    dueReturnDate: row.due_return_date,
    securitySealNumber: row.security_seal_number,
    authorizedBy: row.authorized_by,
    challanQrPayload: row.challan_qr_payload,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapRowToKarigarSettlement(row: any): KarigarSettlementRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    storeId: row.store_id ?? DEFAULT_STORE_ID,
    jobOrderId: row.job_order_id,
    jobNumber: row.job_number,
    karigarId: row.karigar_id,
    karigarCode: row.karigar_code,
    karigarName: row.karigar_name,
    issuedGrossMetalGrams: Number(row.issued_gross_metal_grams),
    returnedCraftedPieceGrams: Number(row.returned_crafted_piece_grams),
    returnedScrapMetalGrams: Number(row.returned_scrap_metal_grams),
    totalReturnedMetalGrams: Number(row.total_returned_metal_grams),
    unrecoveredLossGrams: Number(row.unrecovered_loss_grams),
    actualLossPct: Number(row.actual_loss_pct),
    allowedTolerancePct: Number(row.allowed_tolerance_pct),
    varianceLossPct: Number(row.variance_loss_pct),
    lossStatus: row.loss_status as KarigarLossStatus,
    excessFineGoldLossGrams: Number(row.excess_fine_gold_loss_grams),
    goldSpotFixRatePerGram: Number(row.gold_spot_fix_rate_per_gram),
    grossShrinkagePenaltyInr: Number(row.gross_shrinkage_penalty_inr),
    laborMakingChargesPayableInr: Number(row.labor_making_charges_payable_inr),
    netSettlementAmountInr: Number(row.net_settlement_amount_inr),
    settlementType: row.settlement_type,
    debitNoteNumber: row.debit_note_number ?? undefined,
    supervisorPinVerified: Boolean(row.supervisor_pin_verified),
    supervisorNotes: row.supervisor_notes,
    settledAt: toIsoString(row.settled_at),
    createdAt: toIsoString(row.created_at),
  };
}

/**
 * Generates the next sequential Form GST ITC-04 Delivery Challan number from PostgreSQL sequence.
 */
export async function getNextItc04ChallanNumberFromDb(
  client?: Queryable,
): Promise<string> {
  const db = client ?? getPool();
  const res = await db.query(`SELECT nextval('seq_itc04_challan_no') AS seq`);
  const seq = Number(res.rows[0]?.seq ?? 44);
  return `CHL/JW/2026-27/${String(seq).padStart(4, "0")}`;
}

/**
 * Generates the next sequential Karigar Debit Note number from PostgreSQL sequence.
 */
export async function getNextKarigarDebitNoteNumberFromDb(
  client?: Queryable,
): Promise<string> {
  const db = client ?? getPool();
  const res = await db.query(`SELECT nextval('seq_karigar_debit_note_no') AS seq`);
  const seq = Number(res.rows[0]?.seq ?? 101);
  return `DBN-JW-2026-${String(seq).padStart(4, "0")}`;
}

/**
 * Lists all Form GST ITC-04 Delivery Challans for an organization.
 */
export async function listItc04ChallansFromDb(
  organizationId: string,
  client?: Queryable,
): Promise<Itc04ChallanRecord[]> {
  const db = client ?? getPool();
  const res = await db.query(
    `SELECT * FROM itc04_challans
     WHERE organization_id = $1
     ORDER BY created_at DESC`,
    [organizationId],
  );
  return res.rows.map(mapRowToItc04Challan);
}

/**
 * Retrieves a single Form GST ITC-04 Delivery Challan by ID or challan number.
 */
export async function getItc04ChallanByIdOrNumberFromDb(
  organizationId: string,
  idOrNumber: string,
  client?: Queryable,
): Promise<Itc04ChallanRecord | null> {
  const db = client ?? getPool();
  const res = await db.query(
    `SELECT * FROM itc04_challans
     WHERE organization_id = $1
       AND (id = $2 OR LOWER(challan_number) = LOWER($2))
     LIMIT 1`,
    [organizationId, idOrNumber],
  );
  return res.rows[0] ? mapRowToItc04Challan(res.rows[0]) : null;
}

/**
 * Inserts a new Form GST ITC-04 Delivery Challan into PostgreSQL.
 */
export async function insertItc04ChallanInDb(
  record: Itc04ChallanRecord,
  client?: Queryable,
): Promise<Itc04ChallanRecord> {
  const db = client ?? getPool();
  const res = await db.query(
    `INSERT INTO itc04_challans (
      id, organization_id, store_id, challan_number, job_number, job_order_id,
      consignor_name, consignor_gstin, consignor_address,
      karigar_id, karigar_code, karigar_name, karigar_gstin_or_pan, karigar_address,
      dispatch_state, hsn_code, item_description, nature_of_processing,
      issued_pure_gold_grams, issued_alloy_grams, issued_gross_metal_grams,
      issued_diamond_carats, issued_gemstone_carats, declared_taxable_value_inr,
      statutory_rule, status, issued_at, due_return_date,
      security_seal_number, authorized_by, challan_qr_payload, created_at, updated_at
    ) VALUES (
      $1, $2, (SELECT id FROM stores WHERE id = $3 LIMIT 1), $4, $5, $6,
      $7, $8, $9,
      $10, $11, $12, $13, $14,
      $15, $16, $17, $18,
      $19, $20, $21,
      $22, $23, $24,
      $25, $26, $27, $28,
      $29, $30, $31, $32, $33
    )
    RETURNING *`,
    [
      record.id,
      record.organizationId,
      record.storeId,
      record.challanNumber,
      record.jobNumber,
      record.jobOrderId,
      record.consignorName,
      record.consignorGstin,
      record.consignorAddress,
      record.karigarId,
      record.karigarCode,
      record.karigarName,
      record.karigarGstinOrPan,
      record.karigarAddress,
      record.dispatchState,
      record.hsnCode,
      record.itemDescription,
      record.natureOfProcessing,
      record.issuedPureGoldGrams,
      record.issuedAlloyGrams,
      record.issuedGrossMetalGrams,
      record.issuedDiamondCarats,
      record.issuedGemstoneCarats,
      record.declaredTaxableValueInr,
      record.statutoryRule,
      record.status,
      record.issuedAt,
      record.dueReturnDate,
      record.securitySealNumber,
      record.authorizedBy,
      record.challanQrPayload,
      record.createdAt,
      record.updatedAt,
    ],
  );
  return mapRowToItc04Challan(res.rows[0]);
}

/**
 * Closes any ITC-04 challan associated with the settled job number.
 */
export async function reconcileItc04ChallanByJobNumberInDb(
  organizationId: string,
  jobNumber: string,
  client?: Queryable,
): Promise<void> {
  const db = client ?? getPool();
  await db.query(
    `UPDATE itc04_challans
     SET status = $3, updated_at = CURRENT_TIMESTAMP
     WHERE organization_id = $1 AND job_number = $2`,
    [organizationId, jobNumber, Itc04ChallanStatus.RECONCILED_CLOSED],
  );
}

/**
 * Inserts a Karigar shrinkage settlement record into PostgreSQL.
 */
export async function insertKarigarSettlementInDb(
  settlement: KarigarSettlementRecord,
  client?: Queryable,
): Promise<KarigarSettlementRecord> {
  const db = client ?? getPool();
  const res = await db.query(
    `INSERT INTO karigar_settlements (
      id, organization_id, store_id, job_order_id, job_number,
      karigar_id, karigar_code, karigar_name,
      issued_gross_metal_grams, returned_crafted_piece_grams, returned_scrap_metal_grams,
      total_returned_metal_grams, unrecovered_loss_grams, actual_loss_pct,
      allowed_tolerance_pct, variance_loss_pct, loss_status,
      excess_fine_gold_loss_grams, gold_spot_fix_rate_per_gram, gross_shrinkage_penalty_inr,
      labor_making_charges_payable_inr, net_settlement_amount_inr, settlement_type,
      debit_note_number, supervisor_pin_verified, supervisor_notes, settled_at, created_at
    ) VALUES (
      $1, $2, (SELECT id FROM stores WHERE id = $3 LIMIT 1), $4, $5,
      $6, $7, $8,
      $9, $10, $11,
      $12, $13, $14,
      $15, $16, $17,
      $18, $19, $20,
      $21, $22, $23,
      $24, $25, $26, $27, $28
    )
    RETURNING *`,
    [
      settlement.id,
      settlement.organizationId,
      settlement.storeId,
      settlement.jobOrderId,
      settlement.jobNumber,
      settlement.karigarId,
      settlement.karigarCode,
      settlement.karigarName,
      settlement.issuedGrossMetalGrams,
      settlement.returnedCraftedPieceGrams,
      settlement.returnedScrapMetalGrams,
      settlement.totalReturnedMetalGrams,
      settlement.unrecoveredLossGrams,
      settlement.actualLossPct,
      settlement.allowedTolerancePct,
      settlement.varianceLossPct,
      settlement.lossStatus,
      settlement.excessFineGoldLossGrams,
      settlement.goldSpotFixRatePerGram,
      settlement.grossShrinkagePenaltyInr,
      settlement.laborMakingChargesPayableInr,
      settlement.netSettlementAmountInr,
      settlement.settlementType,
      settlement.debitNoteNumber ?? null,
      settlement.supervisorPinVerified,
      settlement.supervisorNotes,
      settlement.settledAt,
      settlement.createdAt,
    ],
  );
  return mapRowToKarigarSettlement(res.rows[0]);
}

/**
 * Lists all Karigar shrinkage loss settlements for an organization.
 */
export async function listKarigarSettlementsFromDb(
  organizationId: string,
  client?: Queryable,
): Promise<KarigarSettlementRecord[]> {
  const db = client ?? getPool();
  const res = await db.query(
    `SELECT * FROM karigar_settlements
     WHERE organization_id = $1
     ORDER BY settled_at DESC`,
    [organizationId],
  );
  return res.rows.map(mapRowToKarigarSettlement);
}
