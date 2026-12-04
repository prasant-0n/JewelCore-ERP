import type { MigrationDefinition } from "../migrator.js";

export const migration00050CreateVipVaultHoldings: MigrationDefinition = {
  name: "00050_create_vip_vault_holdings",
  up: `
    -- =========================================================================
    -- VIP Client Digital Vault Holdings Ledger
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS vip_vault_holdings (
      id VARCHAR(100) PRIMARY KEY,
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      inventory_item_id UUID REFERENCES inventory_items(id) ON DELETE SET NULL,
      serial_number VARCHAR(100) NOT NULL,
      item_name VARCHAR(255) NOT NULL,
      category VARCHAR(120) NOT NULL,
      metal_purity VARCHAR(120) NOT NULL,
      gross_weight_grams NUMERIC(12, 4) NOT NULL,
      net_gold_grams NUMERIC(12, 4) NOT NULL,
      diamond_carat NUMERIC(10, 3) NOT NULL DEFAULT 0,
      diamond_specs VARCHAR(255) NOT NULL DEFAULT '',
      hallmark_id VARCHAR(64) NOT NULL,
      epc_tag VARCHAR(128) NOT NULL,
      acquisition_date VARCHAR(32) NOT NULL,
      original_price_inr NUMERIC(16, 2) NOT NULL,
      appreciation_factor NUMERIC(6, 4) NOT NULL DEFAULT 1.1500,
      merkle_root_hash VARCHAR(128) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_vip_vault_holdings_customer_serial UNIQUE (organization_id, customer_id, serial_number)
    );

    CREATE INDEX IF NOT EXISTS idx_vip_vault_holdings_customer
      ON vip_vault_holdings(organization_id, customer_id);

    -- Seed baseline holdings for CLI-01 (Radhika Singhania) & CLI-02 (Vikramaditya Birla) if present
    INSERT INTO vip_vault_holdings (
      id, organization_id, customer_id, inventory_item_id, serial_number, item_name,
      category, metal_purity, gross_weight_grams, net_gold_grams, diamond_carat,
      diamond_specs, hallmark_id, epc_tag, acquisition_date, original_price_inr,
      appreciation_factor, merkle_root_hash
    )
    SELECT
      v.id,
      c.organization_id,
      c.id,
      (SELECT id FROM inventory_items WHERE organization_id = c.organization_id AND serial_number = v.serial_number LIMIT 1),
      v.serial_number,
      v.item_name,
      v.category,
      v.metal_purity,
      v.gross_weight_grams,
      v.net_gold_grams,
      v.diamond_carat,
      v.diamond_specs,
      v.hallmark_id,
      v.epc_tag,
      v.acquisition_date,
      v.original_price_inr,
      v.appreciation_factor,
      v.merkle_root_hash
    FROM (
      VALUES
        (
          'pc-vip-01', 'CLI-01', 'JC-SOL-2026-081',
          '18K Oval Solitaire Diamond Ring (1.52ct F-VVS1)', 'Solitaire Rings',
          '18K White Gold (Au 750)', 5.4200, 5.1160, 1.520,
          'F-VVS1 Triple Ex (GIA-2210894511)', 'BIS-750-MUM-8912', 'EPC-E280-1160-9941',
          '2025-11-14', 485000.00, 1.1800,
          '7a8f9c0e1234567890abcdef1234567890abcdef1234567890abcdef12345678'
        ),
        (
          'pc-vip-02', 'CLI-01', 'JC-CHK-2026-015',
          '18K Rose Gold Waterfall Cascading Necklace (18.5ct)', 'Necklaces & Chokers',
          '18K Rose Gold (Au 750)', 68.3000, 52.1000, 18.500,
          'F-G Color VVS-VS (IGI-DIA-44102)', 'BIS-750-MUM-4412', 'EPC-E280-1160-8813',
          '2026-01-20', 1850000.00, 1.1500,
          'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
        ),
        (
          'pc-vip-03', 'CLI-01', 'JC-KAD-2026-005',
          '18K White Gold Micro-Prong Tennis Bangle (5.20ct)', 'Bangles & Kadas',
          '18K White Gold (Au 750)', 28.6000, 27.5600, 5.200,
          'E-F VVS Syndicate (HRD-ANT-8819)', 'BIS-750-MUM-1102', 'EPC-E280-1160-7714',
          '2026-02-10', 625000.00, 1.1600,
          '4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a'
        ),
        (
          'pc-vip-04', 'CLI-02', 'JC-CHK-2026-014',
          '22K Antique Heritage Jadau Polki Choker', 'Necklaces & Chokers',
          '22K Yellow Gold (Au 916)', 54.2000, 46.8500, 6.500,
          'Syndicate Natural Uncut Polki Diamonds', 'BIS-916-MUM-0014', 'EPC-E280-1160-9951',
          '2025-08-19', 1250000.00, 1.2200,
          'ef2d127de37b942baad06145e54b0c619a1f22327b2ebbcfbec78f5564afe39d'
        ),
        (
          'pc-vip-05', 'CLI-03', 'JC-SOL-2026-082',
          '18K Yellow Gold Cushion Halo Ring (2.01ct D-VVS2)', 'Solitaire Rings',
          '18K Yellow Gold (Au 750)', 6.8400, 6.4380, 2.010,
          'D-VVS2 Cushion Brilliant (GIA-66120984)', 'BIS-750-MUM-9942', 'EPC-E280-1160-9942',
          '2026-03-04', 890000.00, 1.1700,
          '9c1a7f2e5b4d3c8a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8a'
        )
    ) AS v(
      id, customer_code, serial_number, item_name, category, metal_purity,
      gross_weight_grams, net_gold_grams, diamond_carat, diamond_specs,
      hallmark_id, epc_tag, acquisition_date, original_price_inr,
      appreciation_factor, merkle_root_hash
    )
    JOIN customers c ON c.customer_code = v.customer_code
      AND c.organization_id = '0192e300-0000-7000-8000-000000000001'
    ON CONFLICT (id) DO NOTHING;
  `,
  down: `
    DROP TABLE IF EXISTS vip_vault_holdings CASCADE;
  `,
};
