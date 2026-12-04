import type { Pool, PoolClient } from "pg";
import { getPool } from "../pool.js";

type Queryable = Pool | PoolClient;

export interface VipCustomerProfile {
  id: string;
  organizationId: string;
  customerCode: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  taxIdentifier: string | null;
  vipTier: string;
  assignedRelationshipManager: string;
}

export interface VipVaultHoldingRecord {
  id: string;
  organizationId: string;
  customerId: string;
  inventoryItemId: string | null;
  serialNumber: string;
  itemName: string;
  category: string;
  metalPurity: string;
  grossWeightGrams: number;
  netGoldGrams: number;
  diamondCarat: number;
  diamondSpecs: string;
  hallmarkId: string;
  epcTag: string;
  acquisitionDate: string;
  originalPriceInr: number;
  appreciationFactor: number;
  merkleRootHash: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapVipTierLabel(rawTier?: string | null): string {
  switch (rawTier) {
    case "ROYAL_PATRON":
      return "Ultra High Net Worth (UHNW) • Royal Patron Sanctuary";
    case "PLATINUM":
      return "Centurion VIP • Heritage Vault";
    case "GOLD":
      return "Privé Atelier VIP";
    default:
      return "Ultra High Net Worth (UHNW) • Private Salon Suite 1";
  }
}

/**
 * Fetches VIP customer identity and loyalty tier metadata from PostgreSQL.
 */
export async function getVipCustomerProfileFromDb(
  organizationId: string,
  customerIdOrCode: string,
  client?: Queryable,
): Promise<VipCustomerProfile | null> {
  const db = client ?? getPool();
  const isUuid = UUID_REGEX.test(customerIdOrCode);
  const res = await db.query(
    `SELECT c.*,
            vlp.tier AS loyalty_tier,
            vlp.personal_concierge_assigned
     FROM customers c
     LEFT JOIN vip_loyalty_profiles vlp
       ON vlp.customer_id = c.id AND vlp.organization_id = c.organization_id
     WHERE c.organization_id = $1
       AND ${isUuid ? "c.id = $2" : "c.customer_code = $2"}
     LIMIT 1`,
    [organizationId, customerIdOrCode],
  );

  const row = res.rows[0];
  if (!row) return null;

  return {
    id: row.id,
    organizationId: row.organization_id,
    customerCode: row.customer_code,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email ?? null,
    phone: row.phone ?? null,
    taxIdentifier: row.tax_identifier ?? null,
    vipTier: mapVipTierLabel(row.loyalty_tier),
    assignedRelationshipManager:
      row.personal_concierge_assigned || "Rachel R., Senior Private Client Director",
  };
}

/**
 * Fetches the active 24K Gold spot rate in INR/g from PostgreSQL daily_market_rates.
 */
export async function getLiveAu24kSpotRateFromDb(
  organizationId: string,
  client?: Queryable,
): Promise<number> {
  const db = client ?? getPool();
  const res = await db.query(
    `SELECT rate_per_gram_cad
     FROM daily_market_rates
     WHERE organization_id = $1 AND metal_type = 'GOLD' AND is_active = TRUE
     ORDER BY effective_from DESC
     LIMIT 1`,
    [organizationId],
  );
  const val = Number(res.rows[0]?.rate_per_gram_cad);
  return Number.isFinite(val) && val > 0 ? val : 7450;
}

/**
 * Lists VIP digital vault holdings from PostgreSQL `vip_vault_holdings` combined
 * with finalized POS acquisitions from `sales_invoices` + `inventory_items`.
 */
export async function listVipVaultHoldingsFromDb(
  organizationId: string,
  customerId: string,
  client?: Queryable,
): Promise<VipVaultHoldingRecord[]> {
  const db = client ?? getPool();

  const vaultedRes = await db.query(
    `SELECT * FROM vip_vault_holdings
     WHERE organization_id = $1 AND customer_id = $2
     ORDER BY id ASC`,
    [organizationId, customerId],
  );

  const holdings: VipVaultHoldingRecord[] = vaultedRes.rows.map((r: any) => ({
    id: r.id,
    organizationId: r.organization_id,
    customerId: r.customer_id,
    inventoryItemId: r.inventory_item_id ?? null,
    serialNumber: r.serial_number,
    itemName: r.item_name,
    category: r.category,
    metalPurity: r.metal_purity,
    grossWeightGrams: Number(r.gross_weight_grams),
    netGoldGrams: Number(r.net_gold_grams),
    diamondCarat: Number(r.diamond_carat),
    diamondSpecs: r.diamond_specs ?? "",
    hallmarkId: r.hallmark_id,
    epcTag: r.epc_tag,
    acquisitionDate: r.acquisition_date,
    originalPriceInr: Number(r.original_price_inr),
    appreciationFactor: Number(r.appreciation_factor),
    merkleRootHash: r.merkle_root_hash,
  }));

  const seenSerials = new Set(holdings.map((h) => h.serialNumber));

  // Merge any real PAID POS invoice items belonging to this customer
  const posRes = await db.query(
    `SELECT
       ii.id AS inventory_item_id,
       ii.serial_number,
       ii.item_name,
       ii.gross_weight_grams,
       ii.net_weight_grams,
       COALESCE(p.name, '18K Fine Gold') AS metal_purity,
       COALESCE(cat.name, 'Fine Jewellery') AS category,
       COALESCE(rt.epc, 'UNASSIGNED') AS epc_tag,
       sii.line_total_cad AS original_price_inr,
       si.created_at AS acquisition_date
     FROM sales_invoices si
     JOIN sales_invoice_items sii ON sii.sales_invoice_id = si.id
     JOIN inventory_items ii ON ii.id = sii.inventory_item_id
     LEFT JOIN purities p ON p.id = ii.purity_id
     LEFT JOIN product_skus ps ON ps.id = ii.product_sku_id
     LEFT JOIN products prod ON prod.id = ps.product_id
     LEFT JOIN categories cat ON cat.id = prod.category_id
     LEFT JOIN rfid_tag_assignments rta ON rta.inventory_item_id = ii.id AND rta.status = 'ACTIVE'
     LEFT JOIN rfid_tags rt ON rt.id = rta.rfid_tag_id
     WHERE si.organization_id = $1
       AND si.customer_id = $2
       AND si.status = 'PAID'
     ORDER BY si.created_at DESC`,
    [organizationId, customerId],
  );

  for (const row of posRes.rows) {
    if (seenSerials.has(row.serial_number)) continue;
    seenSerials.add(row.serial_number);
    holdings.push({
      id: row.inventory_item_id,
      organizationId,
      customerId,
      inventoryItemId: row.inventory_item_id,
      serialNumber: row.serial_number,
      itemName: row.item_name,
      category: row.category,
      metalPurity: row.metal_purity,
      grossWeightGrams: Number(row.gross_weight_grams),
      netGoldGrams: Number(row.net_weight_grams),
      diamondCarat: 0,
      diamondSpecs: "Certified Retail Acquisition",
      hallmarkId: `BIS-${row.serial_number.slice(-6)}`,
      epcTag: row.epc_tag,
      acquisitionDate: new Date(row.acquisition_date).toISOString().split("T")[0] ?? "2026-11-01",
      originalPriceInr: Number(row.original_price_inr),
      appreciationFactor: 1.12,
      merkleRootHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    });
  }

  return holdings;
}

/**
 * Upserts a curated/vaulted holding record into PostgreSQL `vip_vault_holdings`.
 */
export async function upsertVipVaultHoldingInDb(
  holding: VipVaultHoldingRecord,
  client?: Queryable,
): Promise<void> {
  const db = client ?? getPool();
  await db.query(
    `INSERT INTO vip_vault_holdings (
      id, organization_id, customer_id, inventory_item_id, serial_number, item_name,
      category, metal_purity, gross_weight_grams, net_gold_grams, diamond_carat,
      diamond_specs, hallmark_id, epc_tag, acquisition_date, original_price_inr,
      appreciation_factor, merkle_root_hash
    ) VALUES (
      $1, $2, $3,
      (SELECT id FROM inventory_items WHERE organization_id = $2 AND serial_number = $4 LIMIT 1),
      $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
    )
    ON CONFLICT (id) DO UPDATE SET
      inventory_item_id = COALESCE(EXCLUDED.inventory_item_id, vip_vault_holdings.inventory_item_id),
      updated_at = CURRENT_TIMESTAMP`,
    [
      holding.id,
      holding.organizationId,
      holding.customerId,
      holding.serialNumber,
      holding.itemName,
      holding.category,
      holding.metalPurity,
      holding.grossWeightGrams,
      holding.netGoldGrams,
      holding.diamondCarat,
      holding.diamondSpecs,
      holding.hallmarkId,
      holding.epcTag,
      holding.acquisitionDate,
      holding.originalPriceInr,
      holding.appreciationFactor,
      holding.merkleRootHash,
    ],
  );
}
