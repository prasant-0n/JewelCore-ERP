import type { Pool, PoolClient } from "pg";
import { getPool } from "../pool.js";
import {
  GoldPurityGrade,
  HuidStatus,
  type HuidRecord,
} from "@jewelcore/shared";

type Queryable = Pool | PoolClient;

const DEFAULT_STORE_ID = "0192e300-0001-7000-8000-000000000001";

function toIsoString(val: Date | string | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapRowToHuidRecord(row: any): HuidRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    storeId: row.store_id ?? DEFAULT_STORE_ID,
    pieceSerial: row.piece_serial,
    itemCode: row.item_code,
    materialDescription: row.material_description,
    huid: row.huid,
    purityGrade: row.purity_grade as GoldPurityGrade,
    finenessString: row.fineness_string,
    grossWeightGrams: Number(row.gross_weight_grams),
    hydrostaticDensity: Number(row.hydrostatic_density),
    xrfGoldPercent: Number(row.xrf_gold_percent),
    ahcCenterId: row.ahc_center_id,
    ahcCenterName: row.ahc_center_name,
    assayerName: row.assayer_name,
    laserPulsePowerWatts: Number(row.laser_pulse_power_watts),
    laserEngravingDepthMicrons: Number(row.laser_engraving_depth_microns),
    certificateNumber: row.certificate_number ?? "",
    status: row.status as HuidStatus,
    bisCareQrUrl: row.bis_care_qr_url ?? "",
    registeredAt: toIsoString(row.registered_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

/**
 * Lists BIS Hallmarking & HUID records for an organization with optional status/search filter.
 */
export async function listHuidRecordsFromDb(
  organizationId: string,
  filter?: { status?: string; search?: string },
  client?: Queryable,
): Promise<HuidRecord[]> {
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
      `(LOWER(piece_serial) LIKE ${p} OR LOWER(item_code) LIKE ${p} OR LOWER(material_description) LIKE ${p} OR LOWER(huid) LIKE ${p} OR LOWER(certificate_number) LIKE ${p})`,
    );
  }

  const res = await db.query(
    `SELECT * FROM bis_huid_records
     WHERE ${conditions.join(" AND ")}
     ORDER BY registered_at DESC`,
    params,
  );

  return res.rows.map(mapRowToHuidRecord);
}

/**
 * Checks whether a 6-character HUID is already registered to another piece in the organization.
 */
export async function findActiveHuidConflictInDb(
  organizationId: string,
  huid: string,
  excludePieceSerial?: string,
  client?: Queryable,
): Promise<HuidRecord | null> {
  const db = client ?? getPool();
  const res = await db.query(
    `SELECT * FROM bis_huid_records
     WHERE organization_id = $1
       AND status = $2
       AND huid = $3
       AND ($4::text IS NULL OR piece_serial <> $4)
     LIMIT 1`,
    [organizationId, HuidStatus.HUID_REGISTERED, huid.toUpperCase(), excludePieceSerial ?? null],
  );
  return res.rows[0] ? mapRowToHuidRecord(res.rows[0]) : null;
}

/**
 * Upserts a BIS HUID hallmarking record keyed by (organization_id, piece_serial).
 */
export async function upsertHuidRecordInDb(
  record: HuidRecord,
  client?: Queryable,
): Promise<HuidRecord> {
  const db = client ?? getPool();
  const res = await db.query(
    `INSERT INTO bis_huid_records (
      id, organization_id, store_id, inventory_item_id, piece_serial, item_code,
      material_description, huid, purity_grade, fineness_string, gross_weight_grams,
      hydrostatic_density, xrf_gold_percent, ahc_center_id, ahc_center_name, assayer_name,
      laser_pulse_power_watts, laser_engraving_depth_microns, certificate_number,
      status, bis_care_qr_url, registered_at, updated_at
    ) VALUES (
      $1, $2,
      (SELECT id FROM stores WHERE id = $3 LIMIT 1),
      (SELECT id FROM inventory_items WHERE organization_id = $2 AND serial_number = $4 LIMIT 1),
      $4, $5, $6, $7, $8, $9, $10,
      $11, $12, $13, $14, $15,
      $16, $17, $18,
      $19, $20, $21, $22
    )
    ON CONFLICT (organization_id, piece_serial) DO UPDATE SET
      store_id = COALESCE(EXCLUDED.store_id, bis_huid_records.store_id),
      inventory_item_id = COALESCE(EXCLUDED.inventory_item_id, bis_huid_records.inventory_item_id),
      item_code = EXCLUDED.item_code,
      material_description = EXCLUDED.material_description,
      huid = EXCLUDED.huid,
      purity_grade = EXCLUDED.purity_grade,
      fineness_string = EXCLUDED.fineness_string,
      gross_weight_grams = EXCLUDED.gross_weight_grams,
      hydrostatic_density = EXCLUDED.hydrostatic_density,
      xrf_gold_percent = EXCLUDED.xrf_gold_percent,
      ahc_center_id = EXCLUDED.ahc_center_id,
      ahc_center_name = EXCLUDED.ahc_center_name,
      assayer_name = EXCLUDED.assayer_name,
      laser_pulse_power_watts = EXCLUDED.laser_pulse_power_watts,
      laser_engraving_depth_microns = EXCLUDED.laser_engraving_depth_microns,
      certificate_number = EXCLUDED.certificate_number,
      status = EXCLUDED.status,
      bis_care_qr_url = EXCLUDED.bis_care_qr_url,
      registered_at = EXCLUDED.registered_at,
      updated_at = EXCLUDED.updated_at
    RETURNING *`,
    [
      record.id,
      record.organizationId,
      record.storeId,
      record.pieceSerial,
      record.itemCode,
      record.materialDescription,
      record.huid,
      record.purityGrade,
      record.finenessString,
      record.grossWeightGrams,
      record.hydrostaticDensity,
      record.xrfGoldPercent,
      record.ahcCenterId,
      record.ahcCenterName,
      record.assayerName,
      record.laserPulsePowerWatts,
      record.laserEngravingDepthMicrons,
      record.certificateNumber,
      record.status,
      record.bisCareQrUrl,
      record.registeredAt,
      record.updatedAt,
    ],
  );
  return mapRowToHuidRecord(res.rows[0]);
}

/**
 * Public/statutory lookup of a verified 6-character BIS HUID code.
 */
export async function lookupVerifiedHuidInDb(
  huid: string,
  client?: Queryable,
): Promise<HuidRecord | null> {
  const db = client ?? getPool();
  const res = await db.query(
    `SELECT * FROM bis_huid_records
     WHERE huid = $1 AND status = $2
     ORDER BY registered_at DESC
     LIMIT 1`,
    [huid.toUpperCase(), HuidStatus.HUID_REGISTERED],
  );
  return res.rows[0] ? mapRowToHuidRecord(res.rows[0]) : null;
}

/**
 * Seeds baseline HUID records for a specific organization (used in tests and initial org provisioning).
 */
export async function seedBaselineHuidRecordsForOrg(
  organizationId: string,
  storeId: string = DEFAULT_STORE_ID,
  client?: Queryable,
): Promise<void> {
  const db = client ?? getPool();
  const prefix = organizationId === "0192e300-0000-7000-8000-000000000001"
    ? ""
    : `${organizationId.slice(0, 8)}_`;
  const now = new Date();
  const records: HuidRecord[] = [
    {
      id: `${prefix}huid_rec_01`,
      organizationId,
      storeId,
      pieceSerial: "VAL-BAR-01",
      itemCode: "QC-ITM-01",
      materialDescription: "999.9 Fine Gold Cast Ingot (Valcambi Lot)",
      huid: "JC9041",
      purityGrade: GoldPurityGrade.KARAT_24_999,
      finenessString: "999.9 Fine Investment Gold",
      grossWeightGrams: 1000.042,
      hydrostaticDensity: 19.32,
      xrfGoldPercent: 99.98,
      ahcCenterId: "AHC-MH-MUM-0192",
      ahcCenterName: "Zaveri Bazaar Assaying & Hallmarking Centre",
      assayerName: "Dr. A. Joshi, Chief Metallurgist",
      laserPulsePowerWatts: 20,
      laserEngravingDepthMicrons: 15,
      certificateNumber: "BIS-AHC-2026-90412",
      status: HuidStatus.HUID_REGISTERED,
      bisCareQrUrl: "https://www.manakonline.in/BIS_Care/verify/JC9041",
      registeredAt: new Date(now.getTime() - 48 * 3600 * 1000).toISOString(),
      updatedAt: new Date(now.getTime() - 48 * 3600 * 1000).toISOString(),
    },
    {
      id: `${prefix}huid_rec_02`,
      organizationId,
      storeId,
      pieceSerial: "JWL-2026-08913",
      itemCode: "QC-ITM-04",
      materialDescription: "22K Kundan Choker Necklace (Heritage Collection)",
      huid: "HM7892",
      purityGrade: GoldPurityGrade.KARAT_22_916,
      finenessString: "916 (22K) Fine Gold",
      grossWeightGrams: 48.65,
      hydrostaticDensity: 17.65,
      xrfGoldPercent: 91.68,
      ahcCenterId: "AHC-MH-MUM-0192",
      ahcCenterName: "Zaveri Bazaar Assaying & Hallmarking Centre",
      assayerName: "M. Kulkarni, Senior Assayer",
      laserPulsePowerWatts: 18,
      laserEngravingDepthMicrons: 14,
      certificateNumber: "BIS-AHC-2026-78921",
      status: HuidStatus.HUID_REGISTERED,
      bisCareQrUrl: "https://www.manakonline.in/BIS_Care/verify/HM7892",
      registeredAt: new Date(now.getTime() - 24 * 3600 * 1000).toISOString(),
      updatedAt: new Date(now.getTime() - 24 * 3600 * 1000).toISOString(),
    },
    {
      id: `${prefix}huid_rec_03`,
      organizationId,
      storeId,
      pieceSerial: "JWL-2026-09021",
      itemCode: "QC-ITM-05",
      materialDescription: "18K Solitaire Engagement Ring with GIA Diamond",
      huid: "SK4521",
      purityGrade: GoldPurityGrade.KARAT_18_750,
      finenessString: "750 (18K) Fine Gold",
      grossWeightGrams: 4.25,
      hydrostaticDensity: 15.6,
      xrfGoldPercent: 75.05,
      ahcCenterId: "AHC-MH-MUM-0192",
      ahcCenterName: "Zaveri Bazaar Assaying & Hallmarking Centre",
      assayerName: "Dr. A. Joshi, Chief Metallurgist",
      laserPulsePowerWatts: 15,
      laserEngravingDepthMicrons: 12,
      certificateNumber: "BIS-AHC-2026-45210",
      status: HuidStatus.HUID_REGISTERED,
      bisCareQrUrl: "https://www.manakonline.in/BIS_Care/verify/SK4521",
      registeredAt: new Date(now.getTime() - 12 * 3600 * 1000).toISOString(),
      updatedAt: new Date(now.getTime() - 12 * 3600 * 1000).toISOString(),
    },
    {
      id: `${prefix}huid_rec_04`,
      organizationId,
      storeId,
      pieceSerial: "JWL-2026-09145",
      itemCode: "QC-ITM-06",
      materialDescription: "Heritage Temple Gold Bangle 22K with Floral Filigree",
      huid: "PENDNG",
      purityGrade: GoldPurityGrade.KARAT_22_916,
      finenessString: "916 (22K) Fine Gold",
      grossWeightGrams: 32.4,
      hydrostaticDensity: 17.65,
      xrfGoldPercent: 91.65,
      ahcCenterId: "AHC-MH-MUM-0192",
      ahcCenterName: "Zaveri Bazaar Assaying & Hallmarking Centre",
      assayerName: "Dr. A. Joshi, Chief Metallurgist",
      laserPulsePowerWatts: 20,
      laserEngravingDepthMicrons: 15,
      certificateNumber: "",
      status: HuidStatus.PENDING_HUID,
      bisCareQrUrl: "",
      registeredAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
  ];

  for (const r of records) {
    await upsertHuidRecordInDb(r, db);
  }
}
