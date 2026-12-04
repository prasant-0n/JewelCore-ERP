import type { Pool, PoolClient } from "pg";
import { getPool } from "../pool.js";
import {
  EInvoiceDocType,
  EInvoiceStatus,
  EInvoiceSupplyType,
  EWayBillStatus,
  type EInvoiceItem,
} from "@jewelcore/shared";

type Queryable = Pool | PoolClient;

const DEFAULT_STORE_ID = "0192e300-0001-7000-8000-000000000001";

function toIsoStringOrNull(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapRowToEInvoice(row: any): EInvoiceItem {
  return {
    id: row.id,
    organizationId: row.organization_id,
    storeId: row.store_id ?? DEFAULT_STORE_ID,
    invoiceNumber: row.invoice_number,
    docType: row.doc_type as EInvoiceDocType,
    supplyType: row.supply_type as EInvoiceSupplyType,
    invoiceDate: row.invoice_date,
    supplierGstin: row.supplier_gstin,
    supplierLegalName: row.supplier_legal_name,
    recipientGstin: row.recipient_gstin,
    recipientLegalName: row.recipient_legal_name,
    recipientStateCode: row.recipient_state_code,
    recipientAddress: row.recipient_address,
    hsnCode: row.hsn_code,
    hsnDescription: row.hsn_description,
    quantityGrams: Number(row.quantity_grams),
    taxableAmountInr: Number(row.taxable_amount_inr),
    gstRate: Number(row.gst_rate),
    cgstAmountInr: Number(row.cgst_amount_inr),
    sgstAmountInr: Number(row.sgst_amount_inr),
    igstAmountInr: Number(row.igst_amount_inr),
    totalAmountInr: Number(row.total_amount_inr),
    status: row.status as EInvoiceStatus,
    irn: row.irn ?? null,
    ackNo: row.ack_no ?? null,
    ackDate: toIsoStringOrNull(row.ack_date),
    signedQrCode: row.signed_qr_code ?? null,
    signedInvoicePayload: row.signed_invoice_payload ?? null,
    ewayBillNumber: row.eway_bill_number ?? null,
    ewayBillDate: toIsoStringOrNull(row.eway_bill_date),
    ewayBillValidUpto: toIsoStringOrNull(row.eway_bill_valid_upto),
    ewayBillStatus: row.eway_bill_status as EWayBillStatus,
    transporterId: row.transporter_id ?? null,
    transporterName: row.transporter_name ?? null,
    vehicleNumber: row.vehicle_number ?? null,
    distanceKm: Number(row.distance_km ?? 0),
    cancellationReason: row.cancellation_reason ?? null,
    cancelledAt: toIsoStringOrNull(row.cancelled_at),
    createdAt: toIsoStringOrNull(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIsoStringOrNull(row.updated_at) ?? new Date().toISOString(),
  };
}

/**
 * Lists statutory GST e-invoices for an organization with optional status & text filters.
 */
export async function listEInvoicesFromDb(
  organizationId: string,
  filter?: { status?: string; search?: string },
  client?: Queryable,
): Promise<EInvoiceItem[]> {
  const db = client ?? getPool();
  const conditions: string[] = ["organization_id = $1"];
  const params: any[] = [organizationId];

  if (filter?.status && filter.status !== "ALL") {
    params.push(filter.status);
    conditions.push(`status = $${params.length}`);
  }

  if (filter?.search && filter.search.trim().length > 0) {
    params.push(`%${filter.search.trim().toLowerCase()}%`);
    const p = `$${params.length}`;
    conditions.push(
      `(LOWER(invoice_number) LIKE ${p} OR LOWER(recipient_legal_name) LIKE ${p} OR LOWER(recipient_gstin) LIKE ${p} OR LOWER(COALESCE(irn, '')) LIKE ${p} OR COALESCE(eway_bill_number, '') LIKE ${p})`,
    );
  }

  const res = await db.query(
    `SELECT * FROM gst_einvoices
     WHERE ${conditions.join(" AND ")}
     ORDER BY created_at DESC`,
    params,
  );

  return res.rows.map(mapRowToEInvoice);
}

/**
 * Fetches a single GST e-invoice by ID scoped to organization.
 */
export async function getEInvoiceByIdFromDb(
  organizationId: string,
  invoiceId: string,
  client?: Queryable,
): Promise<EInvoiceItem | null> {
  const db = client ?? getPool();
  const res = await db.query(
    `SELECT * FROM gst_einvoices WHERE id = $1 AND organization_id = $2 LIMIT 1`,
    [invoiceId, organizationId],
  );
  return res.rows[0] ? mapRowToEInvoice(res.rows[0]) : null;
}

/**
 * Persists IRN generation results on an existing e-invoice record.
 */
export async function updateEInvoiceIrnInDb(
  organizationId: string,
  invoiceId: string,
  data: {
    irn: string;
    ackNo: string;
    ackDate: string;
    signedQrCode: string;
    signedInvoicePayload: string;
  },
  client?: Queryable,
): Promise<EInvoiceItem | null> {
  const db = client ?? getPool();
  const res = await db.query(
    `UPDATE gst_einvoices
     SET status = $3,
         irn = $4,
         ack_no = $5,
         ack_date = $6,
         signed_qr_code = $7,
         signed_invoice_payload = $8,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND organization_id = $2
     RETURNING *`,
    [
      invoiceId,
      organizationId,
      EInvoiceStatus.IRN_ACTIVE,
      data.irn,
      data.ackNo,
      data.ackDate,
      data.signedQrCode,
      data.signedInvoicePayload,
    ],
  );
  return res.rows[0] ? mapRowToEInvoice(res.rows[0]) : null;
}

/**
 * Persists E-Way Bill dispatch metadata on an active IRN e-invoice.
 */
export async function updateEInvoiceEWayBillInDb(
  organizationId: string,
  invoiceId: string,
  data: {
    ewayBillNumber: string;
    ewayBillDate: string;
    ewayBillValidUpto: string;
    transporterId: string;
    transporterName: string;
    vehicleNumber: string;
    distanceKm: number;
  },
  client?: Queryable,
): Promise<EInvoiceItem | null> {
  const db = client ?? getPool();
  const res = await db.query(
    `UPDATE gst_einvoices
     SET eway_bill_number = $3,
         eway_bill_date = $4,
         eway_bill_valid_upto = $5,
         eway_bill_status = $6,
         transporter_id = $7,
         transporter_name = $8,
         vehicle_number = $9,
         distance_km = $10,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND organization_id = $2
     RETURNING *`,
    [
      invoiceId,
      organizationId,
      data.ewayBillNumber,
      data.ewayBillDate,
      data.ewayBillValidUpto,
      EWayBillStatus.ACTIVE_IN_TRANSIT,
      data.transporterId,
      data.transporterName,
      data.vehicleNumber,
      data.distanceKm,
    ],
  );
  return res.rows[0] ? mapRowToEInvoice(res.rows[0]) : null;
}

/**
 * Marks an e-invoice (and any active attached E-Way bill) as cancelled.
 */
export async function cancelEInvoiceInDb(
  organizationId: string,
  invoiceId: string,
  cancellationReason: string,
  client?: Queryable,
): Promise<EInvoiceItem | null> {
  const db = client ?? getPool();
  const res = await db.query(
    `UPDATE gst_einvoices
     SET status = $3,
         cancellation_reason = $4,
         cancelled_at = CURRENT_TIMESTAMP,
         eway_bill_status = CASE
           WHEN eway_bill_status = $5 THEN $6
           ELSE eway_bill_status
         END,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND organization_id = $2
     RETURNING *`,
    [
      invoiceId,
      organizationId,
      EInvoiceStatus.CANCELLED,
      cancellationReason,
      EWayBillStatus.ACTIVE_IN_TRANSIT,
      EWayBillStatus.CANCELLED,
    ],
  );
  return res.rows[0] ? mapRowToEInvoice(res.rows[0]) : null;
}

/**
 * Cancels an active E-Way Bill on an e-invoice.
 */
export async function cancelEWayBillInDb(
  organizationId: string,
  invoiceId: string,
  client?: Queryable,
): Promise<EInvoiceItem | null> {
  const db = client ?? getPool();
  const res = await db.query(
    `UPDATE gst_einvoices
     SET eway_bill_status = $3,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND organization_id = $2
     RETURNING *`,
    [invoiceId, organizationId, EWayBillStatus.CANCELLED],
  );
  return res.rows[0] ? mapRowToEInvoice(res.rows[0]) : null;
}

/**
 * Inserts or updates a GST e-invoice record (used for new invoice creation or test fixture reset).
 */
export async function upsertEInvoiceInDb(
  item: EInvoiceItem & { salesInvoiceId?: string | null },
  client?: Queryable,
): Promise<EInvoiceItem> {
  const db = client ?? getPool();
  const res = await db.query(
    `INSERT INTO gst_einvoices (
      id, organization_id, store_id, sales_invoice_id, invoice_number, doc_type, supply_type,
      invoice_date, supplier_gstin, supplier_legal_name, recipient_gstin, recipient_legal_name,
      recipient_state_code, recipient_address, hsn_code, hsn_description, quantity_grams,
      taxable_amount_inr, gst_rate, cgst_amount_inr, sgst_amount_inr, igst_amount_inr,
      total_amount_inr, status, irn, ack_no, ack_date, signed_qr_code, signed_invoice_payload,
      eway_bill_number, eway_bill_date, eway_bill_valid_upto, eway_bill_status,
      transporter_id, transporter_name, vehicle_number, distance_km,
      cancellation_reason, cancelled_at, created_at, updated_at
    ) VALUES (
      $1, $2, (SELECT id FROM stores WHERE id = $3 LIMIT 1), $4, $5, $6, $7,
      $8, $9, $10, $11, $12,
      $13, $14, $15, $16, $17,
      $18, $19, $20, $21, $22,
      $23, $24, $25, $26, $27, $28, $29,
      $30, $31, $32, $33,
      $34, $35, $36, $37,
      $38, $39, $40, $41
    )
    ON CONFLICT (id) DO UPDATE SET
      status = EXCLUDED.status,
      irn = EXCLUDED.irn,
      ack_no = EXCLUDED.ack_no,
      ack_date = EXCLUDED.ack_date,
      signed_qr_code = EXCLUDED.signed_qr_code,
      signed_invoice_payload = EXCLUDED.signed_invoice_payload,
      eway_bill_number = EXCLUDED.eway_bill_number,
      eway_bill_date = EXCLUDED.eway_bill_date,
      eway_bill_valid_upto = EXCLUDED.eway_bill_valid_upto,
      eway_bill_status = EXCLUDED.eway_bill_status,
      transporter_id = EXCLUDED.transporter_id,
      transporter_name = EXCLUDED.transporter_name,
      vehicle_number = EXCLUDED.vehicle_number,
      distance_km = EXCLUDED.distance_km,
      cancellation_reason = EXCLUDED.cancellation_reason,
      cancelled_at = EXCLUDED.cancelled_at,
      updated_at = EXCLUDED.updated_at
    RETURNING *`,
    [
      item.id,
      item.organizationId,
      item.storeId,
      item.salesInvoiceId ?? null,
      item.invoiceNumber,
      item.docType,
      item.supplyType,
      item.invoiceDate,
      item.supplierGstin,
      item.supplierLegalName,
      item.recipientGstin,
      item.recipientLegalName,
      item.recipientStateCode,
      item.recipientAddress,
      item.hsnCode,
      item.hsnDescription,
      item.quantityGrams,
      item.taxableAmountInr,
      item.gstRate,
      item.cgstAmountInr,
      item.sgstAmountInr,
      item.igstAmountInr,
      item.totalAmountInr,
      item.status,
      item.irn,
      item.ackNo,
      item.ackDate,
      item.signedQrCode,
      item.signedInvoicePayload,
      item.ewayBillNumber,
      item.ewayBillDate,
      item.ewayBillValidUpto,
      item.ewayBillStatus,
      item.transporterId,
      item.transporterName,
      item.vehicleNumber,
      item.distanceKm,
      item.cancellationReason,
      item.cancelledAt,
      item.createdAt,
      item.updatedAt,
    ],
  );
  return mapRowToEInvoice(res.rows[0]);
}
