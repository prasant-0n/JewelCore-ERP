import type { MigrationDefinition } from "../migrator.js";

export const migration00048CreateStatutoryEinvoicesHuidItc04: MigrationDefinition = {
  name: "00048_create_statutory_einvoices_huid_itc04",
  up: `
    -- =========================================================================
    -- 1. Statutory GST E-Invoice & E-Way Bill Registry (Milestone 11)
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS gst_einvoices (
      id VARCHAR(100) PRIMARY KEY,
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
      sales_invoice_id UUID REFERENCES sales_invoices(id) ON DELETE SET NULL,
      invoice_number VARCHAR(100) NOT NULL,
      doc_type VARCHAR(20) NOT NULL CHECK (doc_type IN ('INV', 'CRN', 'DBN')),
      supply_type VARCHAR(20) NOT NULL CHECK (supply_type IN ('B2B', 'SEZWP', 'SEZWOP', 'EXPWP', 'EXPWOP', 'DEXP')),
      invoice_date VARCHAR(32) NOT NULL,
      supplier_gstin VARCHAR(32) NOT NULL,
      supplier_legal_name VARCHAR(255) NOT NULL,
      recipient_gstin VARCHAR(32) NOT NULL,
      recipient_legal_name VARCHAR(255) NOT NULL,
      recipient_state_code VARCHAR(10) NOT NULL,
      recipient_address TEXT NOT NULL,
      hsn_code VARCHAR(32) NOT NULL,
      hsn_description TEXT NOT NULL,
      quantity_grams NUMERIC(12, 4) NOT NULL,
      taxable_amount_inr NUMERIC(16, 2) NOT NULL,
      gst_rate NUMERIC(6, 2) NOT NULL,
      cgst_amount_inr NUMERIC(16, 2) NOT NULL DEFAULT 0,
      sgst_amount_inr NUMERIC(16, 2) NOT NULL DEFAULT 0,
      igst_amount_inr NUMERIC(16, 2) NOT NULL DEFAULT 0,
      total_amount_inr NUMERIC(16, 2) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'PENDING_IRN' CHECK (status IN ('PENDING_IRN', 'IRN_ACTIVE', 'CANCELLED', 'FAILED')),
      irn VARCHAR(128),
      ack_no VARCHAR(32),
      ack_date TIMESTAMPTZ,
      signed_qr_code TEXT,
      signed_invoice_payload TEXT,
      eway_bill_number VARCHAR(32),
      eway_bill_date TIMESTAMPTZ,
      eway_bill_valid_upto TIMESTAMPTZ,
      eway_bill_status VARCHAR(32) NOT NULL DEFAULT 'NOT_GENERATED' CHECK (eway_bill_status IN ('NOT_GENERATED', 'ACTIVE_IN_TRANSIT', 'DELIVERED', 'CANCELLED', 'EXTENDED')),
      transporter_id VARCHAR(64),
      transporter_name VARCHAR(255),
      vehicle_number VARCHAR(64),
      distance_km INTEGER NOT NULL DEFAULT 0,
      cancellation_reason TEXT,
      cancelled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_gst_einvoices_org_inv UNIQUE (organization_id, invoice_number)
    );

    CREATE INDEX IF NOT EXISTS idx_gst_einvoices_org_status ON gst_einvoices(organization_id, status);
    CREATE INDEX IF NOT EXISTS idx_gst_einvoices_irn ON gst_einvoices(irn);
    CREATE INDEX IF NOT EXISTS idx_gst_einvoices_ewb ON gst_einvoices(eway_bill_number);

    -- Seed baseline B2B E-Invoices for JewelCore Atelier Org
    INSERT INTO gst_einvoices (
      id, organization_id, store_id, invoice_number, doc_type, supply_type, invoice_date,
      supplier_gstin, supplier_legal_name, recipient_gstin, recipient_legal_name,
      recipient_state_code, recipient_address, hsn_code, hsn_description,
      quantity_grams, taxable_amount_inr, gst_rate, cgst_amount_inr, sgst_amount_inr,
      igst_amount_inr, total_amount_inr, status, irn, ack_no, ack_date,
      signed_qr_code, signed_invoice_payload, eway_bill_number, eway_bill_date,
      eway_bill_valid_upto, eway_bill_status, transporter_id, transporter_name,
      vehicle_number, distance_km, cancellation_reason, cancelled_at, created_at, updated_at
    )
    SELECT
      v.id,
      o.id,
      (SELECT id FROM stores WHERE id = '0192e300-0001-7000-8000-000000000001'),
      v.invoice_number, v.doc_type, v.supply_type, v.invoice_date,
      v.supplier_gstin, v.supplier_legal_name, v.recipient_gstin, v.recipient_legal_name,
      v.recipient_state_code, v.recipient_address, v.hsn_code, v.hsn_description,
      v.quantity_grams, v.taxable_amount_inr, v.gst_rate, v.cgst_amount_inr, v.sgst_amount_inr,
      v.igst_amount_inr, v.total_amount_inr, v.status, v.irn, v.ack_no, v.ack_date,
      v.signed_qr_code, v.signed_invoice_payload, v.eway_bill_number, v.eway_bill_date,
      v.eway_bill_valid_upto, v.eway_bill_status, v.transporter_id, v.transporter_name,
      v.vehicle_number, v.distance_km, NULL, NULL, v.created_at, v.updated_at
    FROM organizations o
    CROSS JOIN (
      VALUES
        (
          'einv_0192e300_0001', 'INV-2026-B2B-001', 'INV', 'B2B', '2026-11-08',
          '27AABCU9603R1ZM', 'JewelCore Haute Joaillerie Private Limited',
          '24AAACZ1234F1Z8', 'Zaveri Gems & Sons Jewellers LLP',
          '24', 'Plot 104, Surat Special Economic Zone (SEZ), Sachin, Surat, Gujarat 394230',
          '71131930', 'Articles of Jewellery of Gold set with Gemstones / Solitaires',
          420.5000, 2450000.00, 3.00, 0.00, 0.00, 73500.00, 2523500.00,
          'PENDING_IRN', NULL, NULL, NULL::timestamptz, NULL, NULL,
          NULL, NULL::timestamptz, NULL::timestamptz, 'NOT_GENERATED',
          NULL, NULL, NULL, 285,
          CURRENT_TIMESTAMP - INTERVAL '24 hours', CURRENT_TIMESTAMP - INTERVAL '24 hours'
        ),
        (
          'einv_0192e300_0002', 'INV-2026-B2B-002', 'INV', 'B2B', '2026-11-07',
          '27AABCU9603R1ZM', 'JewelCore Haute Joaillerie Private Limited',
          '27AAACT0851M1ZQ', 'Tribhovandas Bhimji Zaveri Ltd',
          '27', '241/43 Zaveri Bazaar, Kalbadevi, Mumbai, Maharashtra 400002',
          '71081200', 'Gold Bullion 999 Fineness Unwrought Cast Bars',
          250.0000, 1850000.00, 3.00, 27750.00, 27750.00, 0.00, 1905500.00,
          'IRN_ACTIVE',
          '9f8a42b10c8973d4a6e5b2c1f0e9d8a7c6b5a4930192e30000017000800000000001',
          '112610984521098',
          CURRENT_TIMESTAMP - INTERVAL '36 hours',
          'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.NIC_GST_SIGNED_QR_STAMP_MOCK',
          '{"Irn":"9f8a42b10c8973d4a6e5b2c1f0e9d8a7c6b5a4930192e30000017000800000000001","AckNo":112610984521098,"AckDt":"2026-11-07 14:22:10","Status":"ACT"}',
          '241098217741',
          CURRENT_TIMESTAMP - INTERVAL '36 hours',
          CURRENT_TIMESTAMP + INTERVAL '48 hours',
          'ACTIVE_IN_TRANSIT',
          'BRINKS-SEC-IND', 'Brinks India Armored Logistics Pvt Ltd', 'MH-01-AR-9901', 25,
          CURRENT_TIMESTAMP - INTERVAL '36 hours', CURRENT_TIMESTAMP - INTERVAL '36 hours'
        ),
        (
          'einv_0192e300_0003', 'INV-2026-B2B-003', 'INV', 'B2B', '2026-11-09',
          '27AABCU9603R1ZM', 'JewelCore Haute Joaillerie Private Limited',
          '32AAACM3456K1Z9', 'Malabar Gold & Diamonds Private Limited',
          '32', 'Malabar Gate, Ram Mohan Road, Kozhikode, Kerala 673004',
          '71023910', 'Diamonds Unworked or Simply Sawn, Cleaved or Bruted',
          85.2000, 4120000.00, 1.50, 0.00, 0.00, 61800.00, 4181800.00,
          'PENDING_IRN', NULL, NULL, NULL::timestamptz, NULL, NULL,
          NULL, NULL::timestamptz, NULL::timestamptz, 'NOT_GENERATED',
          NULL, NULL, NULL, 1140,
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        ),
        (
          'einv_0192e300_0004', 'INV-2026-B2B-004', 'INV', 'B2B', '2026-11-06',
          '27AABCU9603R1ZM', 'JewelCore Haute Joaillerie Private Limited',
          '32AABCK4567L1ZA', 'Kalyan Jewellers India Limited',
          '32', 'TC-32/2042, Round West, Thrissur, Kerala 680001',
          '71131910', 'Handcrafted Heritage Polki Choker Set 22K Gold',
          145.0000, 850000.00, 3.00, 0.00, 0.00, 25500.00, 875500.00,
          'IRN_ACTIVE',
          'e7f3b194d2105c86a987ef102435ab78c912048563d71e920485a3bc89104719',
          '112610984521077',
          CURRENT_TIMESTAMP - INTERVAL '72 hours',
          'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.NIC_GST_SIGNED_QR_STAMP_MOCK',
          '{"Irn":"e7f3b194d2105c86a987ef102435ab78c912048563d71e920485a3bc89104719","AckNo":112610984521077,"AckDt":"2026-11-06 11:15:30","Status":"ACT"}',
          NULL, NULL::timestamptz, NULL::timestamptz, 'NOT_GENERATED',
          NULL, NULL, NULL, 1250,
          CURRENT_TIMESTAMP - INTERVAL '72 hours', CURRENT_TIMESTAMP - INTERVAL '72 hours'
        )
    ) AS v(
      id, invoice_number, doc_type, supply_type, invoice_date,
      supplier_gstin, supplier_legal_name, recipient_gstin, recipient_legal_name,
      recipient_state_code, recipient_address, hsn_code, hsn_description,
      quantity_grams, taxable_amount_inr, gst_rate, cgst_amount_inr, sgst_amount_inr,
      igst_amount_inr, total_amount_inr, status, irn, ack_no, ack_date,
      signed_qr_code, signed_invoice_payload, eway_bill_number, eway_bill_date,
      eway_bill_valid_upto, eway_bill_status, transporter_id, transporter_name,
      vehicle_number, distance_km, created_at, updated_at
    )
    WHERE o.id = '0192e300-0000-7000-8000-000000000001'
    ON CONFLICT (id) DO NOTHING;

    -- =========================================================================
    -- 2. Bureau of Indian Standards (BIS) Hallmarking & HUID Registry (Milestone 12)
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS bis_huid_records (
      id VARCHAR(100) PRIMARY KEY,
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
      inventory_item_id UUID REFERENCES inventory_items(id) ON DELETE SET NULL,
      piece_serial VARCHAR(100) NOT NULL,
      item_code VARCHAR(100) NOT NULL,
      material_description TEXT NOT NULL,
      huid VARCHAR(12) NOT NULL,
      purity_grade VARCHAR(32) NOT NULL CHECK (purity_grade IN ('KARAT_24_999', 'KARAT_22_916', 'KARAT_18_750', 'KARAT_14_585', 'SILVER_925')),
      fineness_string VARCHAR(128) NOT NULL,
      gross_weight_grams NUMERIC(12, 4) NOT NULL,
      hydrostatic_density NUMERIC(8, 3) NOT NULL DEFAULT 17.65,
      xrf_gold_percent NUMERIC(6, 3) NOT NULL,
      ahc_center_id VARCHAR(64) NOT NULL,
      ahc_center_name VARCHAR(255) NOT NULL,
      assayer_name VARCHAR(255) NOT NULL,
      laser_pulse_power_watts INTEGER NOT NULL DEFAULT 20,
      laser_engraving_depth_microns INTEGER NOT NULL DEFAULT 15,
      certificate_number VARCHAR(100) NOT NULL DEFAULT '',
      status VARCHAR(32) NOT NULL DEFAULT 'PENDING_HUID' CHECK (status IN ('PENDING_HUID', 'HUID_REGISTERED', 'PURITY_DISCREPANT', 'REVOKED')),
      bis_care_qr_url TEXT NOT NULL DEFAULT '',
      registered_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_bis_huid_org_serial UNIQUE (organization_id, piece_serial)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_bis_huid_org_active_code
      ON bis_huid_records (organization_id, huid)
      WHERE status = 'HUID_REGISTERED';
    CREATE INDEX IF NOT EXISTS idx_bis_huid_code ON bis_huid_records(huid);
    CREATE INDEX IF NOT EXISTS idx_bis_huid_org_status ON bis_huid_records(organization_id, status);

    -- Seed baseline BIS HUID records for JewelCore Atelier Org
    INSERT INTO bis_huid_records (
      id, organization_id, store_id, piece_serial, item_code, material_description,
      huid, purity_grade, fineness_string, gross_weight_grams, hydrostatic_density,
      xrf_gold_percent, ahc_center_id, ahc_center_name, assayer_name,
      laser_pulse_power_watts, laser_engraving_depth_microns, certificate_number,
      status, bis_care_qr_url, registered_at, updated_at
    )
    SELECT
      v.id,
      o.id,
      (SELECT id FROM stores WHERE id = '0192e300-0001-7000-8000-000000000001'),
      v.piece_serial, v.item_code, v.material_description,
      v.huid, v.purity_grade, v.fineness_string, v.gross_weight_grams, v.hydrostatic_density,
      v.xrf_gold_percent, v.ahc_center_id, v.ahc_center_name, v.assayer_name,
      v.laser_pulse_power_watts, v.laser_engraving_depth_microns, v.certificate_number,
      v.status, v.bis_care_qr_url, v.registered_at, v.updated_at
    FROM organizations o
    CROSS JOIN (
      VALUES
        (
          'huid_rec_01', 'VAL-BAR-01', 'QC-ITM-01', '999.9 Fine Gold Cast Ingot (Valcambi Lot)',
          'JC9041', 'KARAT_24_999', '999.9 Fine Investment Gold', 1000.0420, 19.320, 99.980,
          'AHC-MH-MUM-0192', 'Zaveri Bazaar Assaying & Hallmarking Centre', 'Dr. A. Joshi, Chief Metallurgist',
          20, 15, 'BIS-AHC-2026-90412', 'HUID_REGISTERED', 'https://www.manakonline.in/BIS_Care/verify/JC9041',
          CURRENT_TIMESTAMP - INTERVAL '48 hours', CURRENT_TIMESTAMP - INTERVAL '48 hours'
        ),
        (
          'huid_rec_02', 'JWL-2026-08913', 'QC-ITM-04', '22K Kundan Choker Necklace (Heritage Collection)',
          'HM7892', 'KARAT_22_916', '916 (22K) Fine Gold', 48.6500, 17.650, 91.680,
          'AHC-MH-MUM-0192', 'Zaveri Bazaar Assaying & Hallmarking Centre', 'M. Kulkarni, Senior Assayer',
          18, 14, 'BIS-AHC-2026-78921', 'HUID_REGISTERED', 'https://www.manakonline.in/BIS_Care/verify/HM7892',
          CURRENT_TIMESTAMP - INTERVAL '24 hours', CURRENT_TIMESTAMP - INTERVAL '24 hours'
        ),
        (
          'huid_rec_03', 'JWL-2026-09021', 'QC-ITM-05', '18K Solitaire Engagement Ring with GIA Diamond',
          'SK4521', 'KARAT_18_750', '750 (18K) Fine Gold', 4.2500, 15.600, 75.050,
          'AHC-MH-MUM-0192', 'Zaveri Bazaar Assaying & Hallmarking Centre', 'Dr. A. Joshi, Chief Metallurgist',
          15, 12, 'BIS-AHC-2026-45210', 'HUID_REGISTERED', 'https://www.manakonline.in/BIS_Care/verify/SK4521',
          CURRENT_TIMESTAMP - INTERVAL '12 hours', CURRENT_TIMESTAMP - INTERVAL '12 hours'
        ),
        (
          'huid_rec_04', 'JWL-2026-09145', 'QC-ITM-06', 'Heritage Temple Gold Bangle 22K with Floral Filigree',
          'PENDNG', 'KARAT_22_916', '916 (22K) Fine Gold', 32.4000, 17.650, 91.650,
          'AHC-MH-MUM-0192', 'Zaveri Bazaar Assaying & Hallmarking Centre', 'Dr. A. Joshi, Chief Metallurgist',
          20, 15, '', 'PENDING_HUID', '',
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
    ) AS v(
      id, piece_serial, item_code, material_description,
      huid, purity_grade, fineness_string, gross_weight_grams, hydrostatic_density,
      xrf_gold_percent, ahc_center_id, ahc_center_name, assayer_name,
      laser_pulse_power_watts, laser_engraving_depth_microns, certificate_number,
      status, bis_care_qr_url, registered_at, updated_at
    )
    WHERE o.id = '0192e300-0000-7000-8000-000000000001'
    ON CONFLICT (id) DO NOTHING;

    -- =========================================================================
    -- 3. Form GST ITC-04 Delivery Challans & Karigar Settlements (Milestone 13)
    -- =========================================================================
    CREATE SEQUENCE IF NOT EXISTS seq_itc04_challan_no START WITH 44 INCREMENT BY 1;
    CREATE SEQUENCE IF NOT EXISTS seq_karigar_debit_note_no START WITH 101 INCREMENT BY 1;

    CREATE TABLE IF NOT EXISTS itc04_challans (
      id VARCHAR(100) PRIMARY KEY,
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
      challan_number VARCHAR(100) NOT NULL,
      job_number VARCHAR(100) NOT NULL,
      job_order_id VARCHAR(100) NOT NULL,
      consignor_name VARCHAR(255) NOT NULL,
      consignor_gstin VARCHAR(32) NOT NULL,
      consignor_address TEXT NOT NULL,
      karigar_id VARCHAR(100) NOT NULL,
      karigar_code VARCHAR(64) NOT NULL,
      karigar_name VARCHAR(255) NOT NULL,
      karigar_gstin_or_pan VARCHAR(32) NOT NULL,
      karigar_address TEXT NOT NULL,
      dispatch_state VARCHAR(100) NOT NULL,
      hsn_code VARCHAR(16) NOT NULL,
      item_description TEXT NOT NULL,
      nature_of_processing VARCHAR(64) NOT NULL,
      issued_pure_gold_grams NUMERIC(12, 3) NOT NULL,
      issued_alloy_grams NUMERIC(12, 3) NOT NULL DEFAULT 0,
      issued_gross_metal_grams NUMERIC(12, 3) NOT NULL,
      issued_diamond_carats NUMERIC(12, 3) NOT NULL DEFAULT 0,
      issued_gemstone_carats NUMERIC(12, 3) NOT NULL DEFAULT 0,
      declared_taxable_value_inr NUMERIC(16, 2) NOT NULL,
      statutory_rule VARCHAR(255) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'ISSUED_IN_TRANSIT' CHECK (status IN ('ISSUED_IN_TRANSIT', 'PARTIALLY_RETURNED', 'RECONCILED_CLOSED', 'CANCELLED')),
      issued_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      due_return_date VARCHAR(32) NOT NULL,
      security_seal_number VARCHAR(64) NOT NULL,
      authorized_by VARCHAR(255) NOT NULL,
      challan_qr_payload TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_itc04_challans_org_number UNIQUE (organization_id, challan_number)
    );

    CREATE INDEX IF NOT EXISTS idx_itc04_challans_org ON itc04_challans(organization_id, issued_at DESC);
    CREATE INDEX IF NOT EXISTS idx_itc04_challans_job ON itc04_challans(job_number);

    CREATE TABLE IF NOT EXISTS karigar_settlements (
      id VARCHAR(100) PRIMARY KEY,
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
      job_order_id VARCHAR(100) NOT NULL,
      job_number VARCHAR(100) NOT NULL,
      karigar_id VARCHAR(100) NOT NULL,
      karigar_code VARCHAR(64) NOT NULL,
      karigar_name VARCHAR(255) NOT NULL,
      issued_gross_metal_grams NUMERIC(12, 3) NOT NULL,
      returned_crafted_piece_grams NUMERIC(12, 3) NOT NULL,
      returned_scrap_metal_grams NUMERIC(12, 3) NOT NULL,
      total_returned_metal_grams NUMERIC(12, 3) NOT NULL,
      unrecovered_loss_grams NUMERIC(12, 3) NOT NULL,
      actual_loss_pct NUMERIC(6, 3) NOT NULL,
      allowed_tolerance_pct NUMERIC(6, 3) NOT NULL,
      variance_loss_pct NUMERIC(6, 3) NOT NULL,
      loss_status VARCHAR(32) NOT NULL CHECK (loss_status IN ('WITHIN_TOLERANCE', 'EXCESS_LOSS_PENALIZED', 'EXCESS_LOSS_WAIVED')),
      excess_fine_gold_loss_grams NUMERIC(12, 3) NOT NULL DEFAULT 0,
      gold_spot_fix_rate_per_gram NUMERIC(12, 2) NOT NULL,
      gross_shrinkage_penalty_inr NUMERIC(16, 2) NOT NULL DEFAULT 0,
      labor_making_charges_payable_inr NUMERIC(16, 2) NOT NULL,
      net_settlement_amount_inr NUMERIC(16, 2) NOT NULL,
      settlement_type VARCHAR(32) NOT NULL CHECK (settlement_type IN ('LABOR_OFFSET', 'DEBIT_NOTE_ISSUED', 'SUPERVISOR_WAIVER')),
      debit_note_number VARCHAR(100),
      supervisor_pin_verified BOOLEAN NOT NULL DEFAULT TRUE,
      supervisor_notes TEXT NOT NULL,
      settled_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_karigar_settlements_org ON karigar_settlements(organization_id, settled_at DESC);

    -- Seed baseline ITC-04 Delivery Challans for JewelCore Atelier Org
    INSERT INTO itc04_challans (
      id, organization_id, store_id, challan_number, job_number, job_order_id,
      consignor_name, consignor_gstin, consignor_address,
      karigar_id, karigar_code, karigar_name, karigar_gstin_or_pan, karigar_address,
      dispatch_state, hsn_code, item_description, nature_of_processing,
      issued_pure_gold_grams, issued_alloy_grams, issued_gross_metal_grams,
      issued_diamond_carats, issued_gemstone_carats, declared_taxable_value_inr,
      statutory_rule, status, issued_at, due_return_date,
      security_seal_number, authorized_by, challan_qr_payload, created_at, updated_at
    )
    SELECT
      v.id,
      o.id,
      (SELECT id FROM stores WHERE id = '0192e300-0001-7000-8000-000000000001'),
      v.challan_number, v.job_number, v.job_order_id,
      'JewelCore Luxury Atelier Ltd.', '27AAACJ8912K1Z5', 'Flagship Mumbai, Zaveri Bazaar Atelier Suite 101, Mumbai 400002',
      v.karigar_id, v.karigar_code, v.karigar_name, v.karigar_gstin_or_pan, v.karigar_address,
      v.dispatch_state, v.hsn_code, v.item_description, v.nature_of_processing,
      v.issued_pure_gold_grams, v.issued_alloy_grams, v.issued_gross_metal_grams,
      v.issued_diamond_carats, v.issued_gemstone_carats, v.declared_taxable_value_inr,
      'Rule 45(1) of CGST Rules, 2017 & Section 143', v.status, v.issued_at, v.due_return_date,
      v.security_seal_number, 'Vikram Malhotra, Production Director', v.challan_qr_payload,
      v.created_at, v.updated_at
    FROM organizations o
    CROSS JOIN (
      VALUES
        (
          'chl-01', 'CHL/JW/2026-27/0041', 'JOB-2026-4819', 'job-4819',
          'krg-01', 'KRG-MUM-01', 'Master Rameshwar Chitrakar', 'RCHIT1122K', 'Zaveri Bazaar Atelier Suite 402, Mumbai',
          'Maharashtra (27)', '7113', '18K Oval Solitaire Halo Ring with Micro-Prong Diamond Setting', 'DIAMOND_MICRO_PAVE',
          12.500, 1.300, 13.800, 1.520, 0.000, 102500.00,
          'ISSUED_IN_TRANSIT', CURRENT_TIMESTAMP - INTERVAL '48 hours', TO_CHAR(CURRENT_DATE + 5, 'YYYY-MM-DD'),
          'SEC-JW-9011',
          '{"chl":"CHL/JW/2026-27/0041","job":"JOB-2026-4819","gstin":"27AAACJ8912K1Z5","krg":"RCHIT1122K","netG":13.8,"val":102500}',
          CURRENT_TIMESTAMP - INTERVAL '48 hours', CURRENT_TIMESTAMP - INTERVAL '48 hours'
        ),
        (
          'chl-02', 'CHL/JW/2026-27/0042', 'JOB-2026-4820', 'job-4820',
          'krg-02', 'KRG-KOL-02', 'Ustad Birendra Swarnakar', 'BSWAR2233M', 'Bowbazar Crafting Lane 12, Kolkata',
          'West Bengal (19)', '7113', '22K Kundan Choker Necklace with Temple Floral Motifs', 'JADAU_KUNDAN_SETTING',
          45.000, 3.800, 48.800, 3.200, 12.500, 385000.00,
          'PARTIALLY_RETURNED', CURRENT_TIMESTAMP - INTERVAL '24 hours', TO_CHAR(CURRENT_DATE + 3, 'YYYY-MM-DD'),
          'SEC-JW-9012',
          '{"chl":"CHL/JW/2026-27/0042","job":"JOB-2026-4820","gstin":"27AAACJ8912K1Z5","krg":"BSWAR2233M","netG":48.8,"val":385000}',
          CURRENT_TIMESTAMP - INTERVAL '24 hours', CURRENT_TIMESTAMP - INTERVAL '24 hours'
        ),
        (
          'chl-03', 'CHL/JW/2026-27/0043', 'JOB-2026-4821', 'job-4821',
          'krg-03', 'KRG-SUR-03', 'Bhavesh & Sons Casting Works', 'BHAVP3344J', 'Varachha Industrial Diamond Hub, Surat',
          'Gujarat (24)', '7108', '18K Gold Cast Ingots for Diamond Tennis Bracelet Mounts', 'CASTING_AND_MOLDING',
          28.000, 3.200, 31.200, 0.000, 0.000, 245000.00,
          'RECONCILED_CLOSED', CURRENT_TIMESTAMP - INTERVAL '72 hours', TO_CHAR(CURRENT_DATE - 1, 'YYYY-MM-DD'),
          'SEC-JW-9013',
          '{"chl":"CHL/JW/2026-27/0043","job":"JOB-2026-4821","gstin":"27AAACJ8912K1Z5","krg":"BHAVP3344J","netG":31.2,"val":245000}',
          CURRENT_TIMESTAMP - INTERVAL '72 hours', CURRENT_TIMESTAMP - INTERVAL '12 hours'
        )
    ) AS v(
      id, challan_number, job_number, job_order_id,
      karigar_id, karigar_code, karigar_name, karigar_gstin_or_pan, karigar_address,
      dispatch_state, hsn_code, item_description, nature_of_processing,
      issued_pure_gold_grams, issued_alloy_grams, issued_gross_metal_grams,
      issued_diamond_carats, issued_gemstone_carats, declared_taxable_value_inr,
      status, issued_at, due_return_date, security_seal_number, challan_qr_payload,
      created_at, updated_at
    )
    WHERE o.id = '0192e300-0000-7000-8000-000000000001'
    ON CONFLICT (id) DO NOTHING;

    -- Seed baseline Karigar Loss Settlement
    INSERT INTO karigar_settlements (
      id, organization_id, store_id, job_order_id, job_number,
      karigar_id, karigar_code, karigar_name,
      issued_gross_metal_grams, returned_crafted_piece_grams, returned_scrap_metal_grams,
      total_returned_metal_grams, unrecovered_loss_grams, actual_loss_pct,
      allowed_tolerance_pct, variance_loss_pct, loss_status,
      excess_fine_gold_loss_grams, gold_spot_fix_rate_per_gram, gross_shrinkage_penalty_inr,
      labor_making_charges_payable_inr, net_settlement_amount_inr, settlement_type,
      debit_note_number, supervisor_pin_verified, supervisor_notes, settled_at, created_at
    )
    SELECT
      'set-01',
      o.id,
      (SELECT id FROM stores WHERE id = '0192e300-0001-7000-8000-000000000001'),
      'job-4821', 'JOB-2026-4821',
      'krg-03', 'KRG-SUR-03', 'Bhavesh & Sons Casting Works',
      31.200, 22.400, 8.520, 30.920, 0.280, 0.897,
      1.000, -0.103, 'WITHIN_TOLERANCE',
      0.000, 7850.00, 0.00,
      18500.00, 18500.00, 'LABOR_OFFSET',
      NULL, TRUE, 'Loss strictly within 1.0% casting tolerance. Full labor released.',
      CURRENT_TIMESTAMP - INTERVAL '12 hours', CURRENT_TIMESTAMP - INTERVAL '12 hours'
    FROM organizations o
    WHERE o.id = '0192e300-0000-7000-8000-000000000001'
    ON CONFLICT (id) DO NOTHING;
  `,
  down: `
    DROP TABLE IF EXISTS karigar_settlements CASCADE;
    DROP TABLE IF EXISTS itc04_challans CASCADE;
    DROP SEQUENCE IF EXISTS seq_karigar_debit_note_no;
    DROP SEQUENCE IF EXISTS seq_itc04_challan_no;
    DROP TABLE IF EXISTS bis_huid_records CASCADE;
    DROP TABLE IF EXISTS gst_einvoices CASCADE;
  `,
};
