import type { MigrationDefinition } from "../migrator.js";

export const migration00049CreateAuthWorkstationSecurityTables: MigrationDefinition = {
  name: "00049_create_auth_workstation_security_tables",
  up: `
    -- =========================================================================
    -- 1. User & Organization Security Initialization / Perimeter Profiles
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS user_workstation_profiles (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      simulated_ip VARCHAR(64),
      sessions_initialized BOOLEAN NOT NULL DEFAULT FALSE,
      passkeys_initialized BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS organization_security_settings (
      organization_id UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
      devices_initialized BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- =========================================================================
    -- 2. Workstation Active Sessions (Milestone 1)
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS workstation_sessions (
      id VARCHAR(120) PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      station_id VARCHAR(100) NOT NULL,
      store_code VARCHAR(50) NOT NULL,
      store_name VARCHAR(255) NOT NULL,
      device_type VARCHAR(32) NOT NULL CHECK (device_type IN ('desktop', 'tablet', 'pos_terminal')),
      browser VARCHAR(255) NOT NULL,
      ip_address VARCHAR(100) NOT NULL,
      is_current BOOLEAN NOT NULL DEFAULT FALSE,
      status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_active_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_workstation_sessions_user_status
      ON workstation_sessions(user_id, status);

    -- =========================================================================
    -- 3. Forensic IAM Security Audit Stream (Milestone 4 / INV-09 Append-Only)
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS iam_audit_events (
      id VARCHAR(120) PRIMARY KEY,
      timestamp TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      action VARCHAR(100) NOT NULL,
      category VARCHAR(64) NOT NULL,
      severity VARCHAR(32) NOT NULL,
      station_id VARCHAR(100) NOT NULL,
      ip_address VARCHAR(100) NOT NULL,
      actor_user_id VARCHAR(100) NOT NULL,
      actor_name VARCHAR(255) NOT NULL,
      actor_email VARCHAR(255) NOT NULL,
      actor_role VARCHAR(100) NOT NULL,
      details TEXT NOT NULL,
      metadata JSONB
    );

    CREATE INDEX IF NOT EXISTS idx_iam_audit_events_ts
      ON iam_audit_events(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_iam_audit_events_cat_sev
      ON iam_audit_events(category, severity);
    CREATE INDEX IF NOT EXISTS idx_iam_audit_events_station
      ON iam_audit_events(station_id);

    -- Immutability Enforcement Trigger (INV-09)
    CREATE OR REPLACE FUNCTION fn_prevent_iam_audit_events_mutation()
    RETURNS TRIGGER AS $$
    BEGIN
      RAISE EXCEPTION 'Forensic IAM audit events are strictly append-only; UPDATE and DELETE operations are prohibited (INV-09)';
    END;
    $$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS trg_iam_audit_events_immutability ON iam_audit_events;
    CREATE TRIGGER trg_iam_audit_events_immutability
      BEFORE UPDATE OR DELETE ON iam_audit_events
      FOR EACH ROW
      EXECUTE FUNCTION fn_prevent_iam_audit_events_mutation();

    -- Seed baseline Forensic IAM Security Audit Events
    INSERT INTO iam_audit_events (
      id, timestamp, action, category, severity, station_id, ip_address,
      actor_user_id, actor_name, actor_email, actor_role, details, metadata
    )
    VALUES
      (
        'iam_evt_01', CURRENT_TIMESTAMP - INTERVAL '120 minutes',
        'AUTH_LOGIN_SUCCESS', 'AUTHENTICATION', 'INFO',
        'MAIN-SHOWROOM-DESK-01', '192.168.1.102 (Showroom LAN)',
        '0192e300-0002-7000-8000-000000000001', 'Rachel R.', 'rachel@jewelcore.internal', 'STORE_MANAGER',
        'Argon2id primary password authenticated successfully on Main Showroom Desk', NULL
      ),
      (
        'iam_evt_02', CURRENT_TIMESTAMP - INTERVAL '118 minutes',
        'AUTH_MFA_CHALLENGE_VERIFIED', 'AUTHENTICATION', 'NOTICE',
        'MAIN-SHOWROOM-DESK-01', '192.168.1.102 (Showroom LAN)',
        '0192e300-0002-7000-8000-000000000001', 'Rachel R.', 'rachel@jewelcore.internal', 'STORE_MANAGER',
        'RFC 6238 TOTP hardware authenticator token verified', NULL
      ),
      (
        'iam_evt_03', CURRENT_TIMESTAMP - INTERVAL '75 minutes',
        'AUTH_INACTIVITY_LOCKED', 'WORKSTATION_ACCESS', 'NOTICE',
        'POS-TERMINAL-02', '192.168.1.105 (Showroom LAN)',
        '0192e300-0002-7000-8000-000000000001', 'Rachel R.', 'rachel@jewelcore.internal', 'STORE_MANAGER',
        'Workstation auto-locked after 300s of inactivity on showroom counter', NULL
      ),
      (
        'iam_evt_04', CURRENT_TIMESTAMP - INTERVAL '68 minutes',
        'AUTH_PIN_UNLOCKED', 'WORKSTATION_ACCESS', 'INFO',
        'POS-TERMINAL-02', '192.168.1.105 (Showroom LAN)',
        '0192e300-0002-7000-8000-000000000001', 'Rachel R.', 'rachel@jewelcore.internal', 'STORE_MANAGER',
        'Workstation session resumed via 4-digit showroom PIN entry', NULL
      ),
      (
        'iam_evt_05', CURRENT_TIMESTAMP - INTERVAL '42 minutes',
        'AUTH_DELEGATION_GRANTED', 'PRIVILEGE_ELEVATION', 'WARNING',
        'MAIN-SHOWROOM-DESK-01', '192.168.1.102 (Showroom LAN)',
        '0192e300-0002-7000-8000-000000000001', 'Rachel R.', 'rachel@jewelcore.internal', 'STORE_MANAGER',
        'Time-bound privilege elevation to Acting Store Manager co-signed by Supervisor Vikram M. (Duration: 2h)', NULL
      ),
      (
        'iam_evt_06', CURRENT_TIMESTAMP - INTERVAL '25 minutes',
        'AUTH_PASSWORD_ROTATED', 'CREDENTIAL_SECURITY', 'NOTICE',
        'MAIN-SHOWROOM-DESK-01', '192.168.1.102 (Showroom LAN)',
        '0192e300-0002-7000-8000-000000000001', 'Rachel R.', 'rachel@jewelcore.internal', 'STORE_MANAGER',
        'NIST SP 800-63B password rotation verified (Military Grade entropy); remote sessions invalidated', NULL
      ),
      (
        'iam_evt_07', CURRENT_TIMESTAMP - INTERVAL '10 minutes',
        'AUTH_SESSION_REVOKED', 'WORKSTATION_ACCESS', 'WARNING',
        'SALON-IPAD-01', '192.168.1.140 (Showroom Wi-Fi)',
        '0192e300-0002-7000-8000-000000000001', 'Rachel R.', 'rachel@jewelcore.internal', 'STORE_MANAGER',
        'Remote salon iPad session terminated via Workstation Sessions Manager', NULL
      )
    ON CONFLICT (id) DO NOTHING;

    -- =========================================================================
    -- 4. FIDO2 / WebAuthn Hardware Passkeys (Milestone 5)
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS webauthn_passkeys (
      id VARCHAR(120) PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name VARCHAR(120) NOT NULL,
      credential_id VARCHAR(255) NOT NULL,
      public_key TEXT NOT NULL,
      transports JSONB NOT NULL DEFAULT '["usb"]',
      aaguid VARCHAR(64) NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_used_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_webauthn_passkeys_user
      ON webauthn_passkeys(user_id);

    -- =========================================================================
    -- 5. Break-Glass Emergency Bypass Sessions (Milestone 8 / NIST SP 800-53)
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS break_glass_sessions (
      id VARCHAR(120) PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_name VARCHAR(255) NOT NULL,
      actor_role VARCHAR(120) NOT NULL,
      incident_ref VARCHAR(100) NOT NULL,
      reason TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL,
      activated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at TIMESTAMPTZ NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      revoked_at TIMESTAMPTZ,
      revoked_by VARCHAR(100)
    );

    CREATE INDEX IF NOT EXISTS idx_break_glass_sessions_user_active
      ON break_glass_sessions(user_id, is_active, activated_at DESC);

    -- =========================================================================
    -- 6. Workstation Hardware Devices & AAL3 Binding (Milestone 10)
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS workstation_devices (
      id VARCHAR(120) PRIMARY KEY,
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      station_code VARCHAR(64) NOT NULL,
      device_name VARCHAR(255) NOT NULL,
      device_fingerprint VARCHAR(255) NOT NULL,
      trust_tier VARCHAR(64) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE_BOUND',
      enrolled_by_user_id VARCHAR(100) NOT NULL,
      enrolled_by_user_name VARCHAR(255) NOT NULL,
      enrolled_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ip_address VARCHAR(100) NOT NULL,
      hardware_security_module VARCHAR(255),
      resident_key_enforced BOOLEAN NOT NULL DEFAULT TRUE
    );

    CREATE INDEX IF NOT EXISTS idx_workstation_devices_org_station
      ON workstation_devices(organization_id, station_code);
  `,
  down: `
    DROP TABLE IF EXISTS workstation_devices CASCADE;
    DROP TABLE IF EXISTS break_glass_sessions CASCADE;
    DROP TABLE IF EXISTS webauthn_passkeys CASCADE;
    DROP TRIGGER IF EXISTS trg_iam_audit_events_immutability ON iam_audit_events;
    DROP FUNCTION IF EXISTS fn_prevent_iam_audit_events_mutation();
    DROP TABLE IF EXISTS iam_audit_events CASCADE;
    DROP TABLE IF EXISTS workstation_sessions CASCADE;
    DROP TABLE IF EXISTS organization_security_settings CASCADE;
    DROP TABLE IF EXISTS user_workstation_profiles CASCADE;
  `,
};
