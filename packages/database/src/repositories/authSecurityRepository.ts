import type { Pool, PoolClient } from "pg";
import { getPool } from "../pool.js";
import { withTransaction } from "../transaction.js";
import {
  DeviceBindingStatus,
  DeviceTrustTier,
  IamAuditCategory,
  IamAuditSeverity,
  type BreakGlassSession,
  type IamAuditEvent,
  type PasskeyRecord,
  type WorkstationDevice,
} from "@jewelcore/shared";

type Queryable = Pool | PoolClient;

export interface WorkstationSession {
  id: string;
  userId: string;
  stationId: string;
  storeCode: string;
  storeName: string;
  deviceType: "desktop" | "tablet" | "pos_terminal";
  browser: string;
  ipAddress: string;
  isCurrent: boolean;
  createdAt: string;
  lastActiveAt: string;
  status: "ACTIVE" | "REVOKED";
}

function toIsoString(val: Date | string | null | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function toIsoStringOrNull(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapRowToWorkstationSession(row: any): WorkstationSession {
  return {
    id: row.id,
    userId: row.user_id,
    stationId: row.station_id,
    storeCode: row.store_code,
    storeName: row.store_name,
    deviceType: row.device_type,
    browser: row.browser,
    ipAddress: row.ip_address,
    isCurrent: Boolean(row.is_current),
    createdAt: toIsoString(row.created_at),
    lastActiveAt: toIsoString(row.last_active_at),
    status: row.status,
  };
}

function mapRowToIamAuditEvent(row: any): IamAuditEvent {
  return {
    id: row.id,
    timestamp: toIsoString(row.timestamp),
    action: row.action,
    category: row.category as IamAuditCategory,
    severity: row.severity as IamAuditSeverity,
    stationId: row.station_id,
    ipAddress: row.ip_address,
    actorUserId: row.actor_user_id,
    actorName: row.actor_name,
    actorEmail: row.actor_email,
    actorRole: row.actor_role,
    details: row.details,
    metadata: row.metadata ?? undefined,
  };
}

function mapRowToPasskey(row: any): PasskeyRecord {
  const transports = Array.isArray(row.transports)
    ? row.transports
    : typeof row.transports === "string"
      ? JSON.parse(row.transports)
      : ["usb"];
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    credentialId: row.credential_id,
    publicKey: row.public_key,
    transports,
    aaguid: row.aaguid,
    signCount: row.sign_count !== undefined ? Number(row.sign_count) : 0,
    attestationFormat: row.attestation_format ?? "none",
    createdAt: toIsoString(row.created_at),
    lastUsedAt: toIsoStringOrNull(row.last_used_at),
  };
}

function mapRowToBreakGlassSession(row: any): BreakGlassSession {
  return {
    id: row.id,
    userId: row.user_id,
    actorName: row.actor_name,
    actorRole: row.actor_role,
    incidentRef: row.incident_ref,
    reason: row.reason,
    durationMinutes: Number(row.duration_minutes),
    activatedAt: toIsoString(row.activated_at),
    expiresAt: toIsoString(row.expires_at),
    isActive: Boolean(row.is_active),
    revokedAt: toIsoStringOrNull(row.revoked_at),
    revokedBy: row.revoked_by ?? null,
  };
}

function mapRowToWorkstationDevice(row: any): WorkstationDevice {
  return {
    id: row.id,
    organizationId: row.organization_id,
    stationCode: row.station_code,
    deviceName: row.device_name,
    deviceFingerprint: row.device_fingerprint,
    trustTier: row.trust_tier as DeviceTrustTier,
    status: row.status as DeviceBindingStatus,
    enrolledByUserId: row.enrolled_by_user_id,
    enrolledByUserName: row.enrolled_by_user_name,
    enrolledAt: toIsoString(row.enrolled_at),
    lastHeartbeatAt: toIsoString(row.last_heartbeat_at),
    ipAddress: row.ip_address,
    hardwareSecurityModule: row.hardware_security_module ?? undefined,
    residentKeyEnforced: Boolean(row.resident_key_enforced),
  };
}

// ============================================================================
// 1. Workstation Sessions (Milestone 1)
// ============================================================================

async function ensureUserSessionsInitialized(userId: string): Promise<void> {
  await withTransaction(async (tx) => {
    await tx.query(
      `INSERT INTO user_workstation_profiles (user_id)
       VALUES ($1)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );

    const profileRes = await tx.query(
      `SELECT sessions_initialized FROM user_workstation_profiles WHERE user_id = $1 FOR UPDATE`,
      [userId],
    );

    if (profileRes.rows[0]?.sessions_initialized) {
      return;
    }

    const now = Date.now();
    const defaults: Array<{
      id: string;
      stationId: string;
      deviceType: "desktop" | "tablet" | "pos_terminal";
      browser: string;
      ip: string;
      isCurrent: boolean;
      createdOffsetMs: number;
      activeOffsetMs: number;
    }> = [
      {
        id: `sess_${userId}_current`,
        stationId: "STATION-DESK-01",
        deviceType: "desktop",
        browser: "Chrome 131 on Linux / Atelier Terminal",
        ip: "192.168.1.102 (Showroom LAN)",
        isCurrent: true,
        createdOffsetMs: 2 * 60 * 60 * 1000,
        activeOffsetMs: 0,
      },
      {
        id: `sess_${userId}_pos`,
        stationId: "POS-TERMINAL-02",
        deviceType: "pos_terminal",
        browser: "JewelCore Native POS Stand (Win11)",
        ip: "192.168.1.105 (Showroom LAN)",
        isCurrent: false,
        createdOffsetMs: 5 * 60 * 60 * 1000,
        activeOffsetMs: 15 * 60 * 1000,
      },
      {
        id: `sess_${userId}_ipad`,
        stationId: "SALON-IPAD-01",
        deviceType: "tablet",
        browser: "Safari 18 on iPad Pro 12.9 (VIP Salon)",
        ip: "192.168.1.140 (Showroom Wi-Fi)",
        isCurrent: false,
        createdOffsetMs: 24 * 60 * 60 * 1000,
        activeOffsetMs: 45 * 60 * 1000,
      },
    ];

    for (const s of defaults) {
      await tx.query(
        `INSERT INTO workstation_sessions (
          id, user_id, station_id, store_code, store_name, device_type,
          browser, ip_address, is_current, status, created_at, last_active_at
        ) VALUES ($1, $2, $3, 'HQ-MUM-01', 'Flagship Mumbai Atelier', $4, $5, $6, $7, 'ACTIVE', $8, $9)
        ON CONFLICT (id) DO NOTHING`,
        [
          s.id,
          userId,
          s.stationId,
          s.deviceType,
          s.browser,
          s.ip,
          s.isCurrent,
          new Date(now - s.createdOffsetMs).toISOString(),
          new Date(now - s.activeOffsetMs).toISOString(),
        ],
      );
    }

    await tx.query(
      `UPDATE user_workstation_profiles
       SET sessions_initialized = TRUE, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1`,
      [userId],
    );
  });
}

export async function listActiveUserSessionsFromDb(
  userId: string,
): Promise<WorkstationSession[]> {
  await ensureUserSessionsInitialized(userId);
  const db = getPool();
  const res = await db.query(
    `SELECT * FROM workstation_sessions
     WHERE user_id = $1 AND status = 'ACTIVE'
     ORDER BY is_current DESC, last_active_at DESC`,
    [userId],
  );
  return res.rows.map(mapRowToWorkstationSession);
}

export async function revokeUserSessionInDb(
  userId: string,
  sessionId: string,
): Promise<WorkstationSession | null> {
  await ensureUserSessionsInitialized(userId);
  const db = getPool();
  const res = await db.query(
    `UPDATE workstation_sessions
     SET status = 'REVOKED'
     WHERE user_id = $1 AND id = $2 AND status = 'ACTIVE'
     RETURNING *`,
    [userId, sessionId],
  );
  return res.rows[0] ? mapRowToWorkstationSession(res.rows[0]) : null;
}

export async function revokeOtherUserSessionsInDb(
  userId: string,
  currentSessionId: string,
): Promise<number> {
  await ensureUserSessionsInitialized(userId);
  const db = getPool();
  const res = await db.query(
    `UPDATE workstation_sessions
     SET status = 'REVOKED'
     WHERE user_id = $1 AND status = 'ACTIVE' AND id <> $2 AND is_current = FALSE`,
    [userId, currentSessionId],
  );
  return res.rowCount ?? 0;
}

// ============================================================================
// 2. Forensic IAM Security Audit Stream (Milestone 4 / INV-09 Append-Only)
// ============================================================================

export async function listIamAuditEventsFromDb(
  filters?: {
    category?: string;
    severity?: string;
    stationId?: string;
    limit?: number;
  },
  client?: Queryable,
): Promise<IamAuditEvent[]> {
  const db = client ?? getPool();
  const conditions: string[] = [];
  const params: any[] = [];

  if (filters?.category && filters.category !== "ALL") {
    params.push(filters.category);
    conditions.push(`category = $${params.length}`);
  }
  if (filters?.severity && filters.severity !== "ALL") {
    params.push(filters.severity);
    conditions.push(`severity = $${params.length}`);
  }
  if (filters?.stationId && filters.stationId.trim().length > 0) {
    params.push(`%${filters.stationId.trim().toLowerCase()}%`);
    conditions.push(`LOWER(station_id) LIKE $${params.length}`);
  }

  const limit = filters?.limit ?? 50;
  params.push(limit);

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const res = await db.query(
    `SELECT * FROM iam_audit_events
     ${whereClause}
     ORDER BY timestamp DESC
     LIMIT $${params.length}`,
    params,
  );
  return res.rows.map(mapRowToIamAuditEvent);
}

export async function insertIamAuditEventInDb(
  event: IamAuditEvent,
  client?: Queryable,
): Promise<IamAuditEvent> {
  const db = client ?? getPool();
  const res = await db.query(
    `INSERT INTO iam_audit_events (
      id, timestamp, action, category, severity, station_id, ip_address,
      actor_user_id, actor_name, actor_email, actor_role, details, metadata
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    RETURNING *`,
    [
      event.id,
      event.timestamp,
      event.action,
      event.category,
      event.severity,
      event.stationId,
      event.ipAddress,
      event.actorUserId,
      event.actorName,
      event.actorEmail,
      event.actorRole,
      event.details,
      event.metadata ? JSON.stringify(event.metadata) : null,
    ],
  );
  return mapRowToIamAuditEvent(res.rows[0]);
}

// ============================================================================
// 3. FIDO2 / WebAuthn Hardware Passkeys (Milestone 5)
// ============================================================================

async function ensureUserPasskeysInitialized(userId: string): Promise<void> {
  await withTransaction(async (tx) => {
    await tx.query(
      `INSERT INTO user_workstation_profiles (user_id)
       VALUES ($1)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );

    const profileRes = await tx.query(
      `SELECT passkeys_initialized FROM user_workstation_profiles WHERE user_id = $1 FOR UPDATE`,
      [userId],
    );

    if (profileRes.rows[0]?.passkeys_initialized) {
      return;
    }

    const now = Date.now();
    const defaults = [
      {
        id: `passkey_${userId}_yubi`,
        name: "YubiKey 5 NFC (Vault Custody Key)",
        credentialId: "yubi_cred_0192e3008f3a9e2b1c4d",
        publicKey: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE9f2837bc90ef14ab",
        transports: ["usb", "nfc"],
        aaguid: "cbfe4eaf-3530-4966-86e1-118817da7793",
        createdAt: new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString(),
        lastUsedAt: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
      },
      {
        id: `passkey_${userId}_touchid`,
        name: "Apple TouchID (Atelier Main Terminal)",
        credentialId: "touchid_cred_0192e3009a12fe4c5b6a",
        publicKey: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE8a1456de10cb99fd",
        transports: ["internal"],
        aaguid: "adce0002-35bc-c60a-648b-0b25f1f05503",
        createdAt: new Date(now - 14 * 24 * 60 * 60 * 1000).toISOString(),
        lastUsedAt: new Date(now - 25 * 60 * 1000).toISOString(),
      },
    ];

    for (const pk of defaults) {
      await tx.query(
        `INSERT INTO webauthn_passkeys (
          id, user_id, name, credential_id, public_key, transports, aaguid, created_at, last_used_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (id) DO NOTHING`,
        [
          pk.id,
          userId,
          pk.name,
          pk.credentialId,
          pk.publicKey,
          JSON.stringify(pk.transports),
          pk.aaguid,
          pk.createdAt,
          pk.lastUsedAt,
        ],
      );
    }

    await tx.query(
      `UPDATE user_workstation_profiles
       SET passkeys_initialized = TRUE, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1`,
      [userId],
    );
  });
}

export async function listUserPasskeysFromDb(
  userId: string,
): Promise<PasskeyRecord[]> {
  await ensureUserPasskeysInitialized(userId);
  const db = getPool();
  const res = await db.query(
    `SELECT * FROM webauthn_passkeys WHERE user_id = $1 ORDER BY created_at ASC`,
    [userId],
  );
  return res.rows.map(mapRowToPasskey);
}

export async function insertUserPasskeyInDb(
  passkey: PasskeyRecord,
): Promise<PasskeyRecord> {
  await ensureUserPasskeysInitialized(passkey.userId);
  const db = getPool();
  const res = await db.query(
    `INSERT INTO webauthn_passkeys (
      id, user_id, name, credential_id, public_key, transports, aaguid,
      sign_count, attestation_format, created_at, last_used_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING *`,
    [
      passkey.id,
      passkey.userId,
      passkey.name,
      passkey.credentialId,
      passkey.publicKey,
      JSON.stringify(passkey.transports),
      passkey.aaguid,
      passkey.signCount ?? 0,
      passkey.attestationFormat ?? "none",
      passkey.createdAt,
      passkey.lastUsedAt,
    ],
  );
  return mapRowToPasskey(res.rows[0]);
}

export async function getUserPasskeyByCredentialIdFromDb(
  userId: string,
  credentialId: string,
): Promise<PasskeyRecord | null> {
  await ensureUserPasskeysInitialized(userId);
  const db = getPool();
  const res = await db.query(
    `SELECT * FROM webauthn_passkeys WHERE user_id = $1 AND credential_id = $2 LIMIT 1`,
    [userId, credentialId],
  );
  return res.rows[0] ? mapRowToPasskey(res.rows[0]) : null;
}

export async function touchUserPasskeyAssertionInDb(
  userId: string,
  passkeyId: string,
  nextSignCount: number,
): Promise<PasskeyRecord | null> {
  const db = getPool();
  const res = await db.query(
    `UPDATE webauthn_passkeys
     SET sign_count = $3,
         last_used_at = CURRENT_TIMESTAMP
     WHERE user_id = $1 AND id = $2
     RETURNING *`,
    [userId, passkeyId, nextSignCount],
  );
  return res.rows[0] ? mapRowToPasskey(res.rows[0]) : null;
}

export interface WebAuthnChallengeRecord {
  id: string;
  userId: string;
  challenge: string;
  ceremonyType: "REGISTRATION" | "AUTHENTICATION";
  rpId: string;
  origin: string;
  expiresAt: string;
  consumedAt: string | null;
}

export async function insertWebAuthnChallengeInDb(input: {
  id: string;
  userId: string;
  challenge: string;
  ceremonyType: "REGISTRATION" | "AUTHENTICATION";
  rpId: string;
  origin: string;
  expiresAt: string;
}): Promise<WebAuthnChallengeRecord> {
  const db = getPool();
  const res = await db.query(
    `INSERT INTO webauthn_challenges (
      id, user_id, challenge, ceremony_type, rp_id, origin, expires_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING *`,
    [
      input.id,
      input.userId,
      input.challenge,
      input.ceremonyType,
      input.rpId,
      input.origin,
      input.expiresAt,
    ],
  );
  const row = res.rows[0];
  return {
    id: row.id,
    userId: row.user_id,
    challenge: row.challenge,
    ceremonyType: row.ceremony_type,
    rpId: row.rp_id,
    origin: row.origin,
    expiresAt: toIsoString(row.expires_at),
    consumedAt: toIsoStringOrNull(row.consumed_at),
  };
}

export async function consumeWebAuthnChallengeInDb(params: {
  userId: string;
  challenge: string;
  ceremonyType: "REGISTRATION" | "AUTHENTICATION";
}): Promise<WebAuthnChallengeRecord | null> {
  const db = getPool();
  const res = await db.query(
    `UPDATE webauthn_challenges
     SET consumed_at = CURRENT_TIMESTAMP
     WHERE user_id = $1
       AND challenge = $2
       AND ceremony_type = $3
       AND consumed_at IS NULL
       AND expires_at > CURRENT_TIMESTAMP
     RETURNING *`,
    [params.userId, params.challenge, params.ceremonyType],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    challenge: row.challenge,
    ceremonyType: row.ceremony_type,
    rpId: row.rp_id,
    origin: row.origin,
    expiresAt: toIsoString(row.expires_at),
    consumedAt: toIsoStringOrNull(row.consumed_at),
  };
}

export async function deleteUserPasskeyInDb(
  userId: string,
  passkeyId: string,
): Promise<PasskeyRecord | null> {
  await ensureUserPasskeysInitialized(userId);
  const db = getPool();
  const res = await db.query(
    `DELETE FROM webauthn_passkeys WHERE user_id = $1 AND id = $2 RETURNING *`,
    [userId, passkeyId],
  );
  return res.rows[0] ? mapRowToPasskey(res.rows[0]) : null;
}

// ============================================================================
// 4. Workstation Simulated IP / Network Perimeter (Milestone 6)
// ============================================================================

export async function getUserSimulatedIpFromDb(
  userId: string,
  client?: Queryable,
): Promise<string | null> {
  const db = client ?? getPool();
  const res = await db.query(
    `SELECT simulated_ip FROM user_workstation_profiles WHERE user_id = $1 LIMIT 1`,
    [userId],
  );
  return res.rows[0]?.simulated_ip ?? null;
}

export async function setUserSimulatedIpInDb(
  userId: string,
  ipAddress: string,
  client?: Queryable,
): Promise<void> {
  const db = client ?? getPool();
  await db.query(
    `INSERT INTO user_workstation_profiles (user_id, simulated_ip, updated_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (user_id) DO UPDATE SET
       simulated_ip = EXCLUDED.simulated_ip,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, ipAddress],
  );
}

// ============================================================================
// 5. Break-Glass Emergency Bypass Sessions (Milestone 8)
// ============================================================================

export async function insertBreakGlassSessionInDb(
  session: BreakGlassSession,
): Promise<BreakGlassSession> {
  return withTransaction(async (tx) => {
    await tx.query(
      `UPDATE break_glass_sessions
       SET is_active = FALSE
       WHERE user_id = $1 AND is_active = TRUE`,
      [session.userId],
    );

    const res = await tx.query(
      `INSERT INTO break_glass_sessions (
        id, user_id, actor_name, actor_role, incident_ref, reason,
        duration_minutes, activated_at, expires_at, is_active, revoked_at, revoked_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      RETURNING *`,
      [
        session.id,
        session.userId,
        session.actorName,
        session.actorRole,
        session.incidentRef,
        session.reason,
        session.durationMinutes,
        session.activatedAt,
        session.expiresAt,
        session.isActive,
        session.revokedAt ?? null,
        session.revokedBy ?? null,
      ],
    );
    return mapRowToBreakGlassSession(res.rows[0]);
  });
}

export async function getLatestBreakGlassSessionFromDb(
  userId: string,
  client?: Queryable,
): Promise<BreakGlassSession | null> {
  const db = client ?? getPool();
  const res = await db.query(
    `SELECT * FROM break_glass_sessions
     WHERE user_id = $1
     ORDER BY activated_at DESC
     LIMIT 1`,
    [userId],
  );
  return res.rows[0] ? mapRowToBreakGlassSession(res.rows[0]) : null;
}

export async function markBreakGlassExpiredInDb(
  sessionId: string,
  client?: Queryable,
): Promise<void> {
  const db = client ?? getPool();
  await db.query(
    `UPDATE break_glass_sessions SET is_active = FALSE WHERE id = $1`,
    [sessionId],
  );
}

export async function revokeBreakGlassSessionInDb(
  userId: string,
  revokedBy: string,
  client?: Queryable,
): Promise<BreakGlassSession | null> {
  const db = client ?? getPool();
  const res = await db.query(
    `UPDATE break_glass_sessions
     SET is_active = FALSE,
         revoked_at = CURRENT_TIMESTAMP,
         revoked_by = $2
     WHERE id = (
       SELECT id FROM break_glass_sessions
       WHERE user_id = $1 AND is_active = TRUE
       ORDER BY activated_at DESC
       LIMIT 1
     )
     RETURNING *`,
    [userId, revokedBy],
  );
  return res.rows[0] ? mapRowToBreakGlassSession(res.rows[0]) : null;
}

// ============================================================================
// 6. Hardware Security Token Binding & AAL3 Devices (Milestone 10)
// ============================================================================

async function ensureOrgDevicesInitialized(
  organizationId: string,
  currentUserId: string,
): Promise<void> {
  await withTransaction(async (tx) => {
    await tx.query(
      `INSERT INTO organization_security_settings (organization_id)
       VALUES ($1)
       ON CONFLICT (organization_id) DO NOTHING`,
      [organizationId],
    );

    const settingsRes = await tx.query(
      `SELECT devices_initialized FROM organization_security_settings WHERE organization_id = $1 FOR UPDATE`,
      [organizationId],
    );

    if (settingsRes.rows[0]?.devices_initialized) {
      return;
    }

    const prefix =
      organizationId === "0192e300-0000-7000-8000-000000000001"
        ? ""
        : `${organizationId.slice(0, 8)}_`;
    const now = Date.now();
    const defaults: WorkstationDevice[] = [
      {
        id: `${prefix}dev_desk_01`,
        organizationId,
        stationCode: "STATION-DESK-01",
        deviceName: "Flagship Mumbai Atelier Terminal #01",
        deviceFingerprint: "fp_9f8a42b10c8973d4a6e5b2c1f0e9d8a7c6b5a493",
        trustTier: DeviceTrustTier.TIER_1_VAULT_TERMINAL,
        status: DeviceBindingStatus.ACTIVE_BOUND,
        enrolledByUserId: currentUserId,
        enrolledByUserName: "Rachel R. (Store Branch Manager)",
        enrolledAt: new Date(now - 45 * 24 * 60 * 60 * 1000).toISOString(),
        lastHeartbeatAt: new Date(now).toISOString(),
        ipAddress: "192.168.1.102 (Showroom LAN)",
        hardwareSecurityModule: "Apple T2 / Secure Enclave (SEP)",
        residentKeyEnforced: true,
      },
      {
        id: `${prefix}dev_pos_02`,
        organizationId,
        stationCode: "POS-TERMINAL-02",
        deviceName: "Showroom POS Counter Register #02",
        deviceFingerprint: "fp_8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b",
        trustTier: DeviceTrustTier.TIER_2_POS_REGISTER,
        status: DeviceBindingStatus.ACTIVE_BOUND,
        enrolledByUserId: currentUserId,
        enrolledByUserName: "Rachel R. (Store Branch Manager)",
        enrolledAt: new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString(),
        lastHeartbeatAt: new Date(now - 10 * 60 * 1000).toISOString(),
        ipAddress: "192.168.1.105 (Showroom LAN)",
        hardwareSecurityModule: "Intel PTT TPM 2.0 / FIPS 140-2",
        residentKeyEnforced: true,
      },
      {
        id: `${prefix}dev_salon_01`,
        organizationId,
        stationCode: "SALON-IPAD-01",
        deviceName: "Private VIP Salon Concierge Tablet",
        deviceFingerprint: "fp_7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b",
        trustTier: DeviceTrustTier.TIER_3_SALON_TABLET,
        status: DeviceBindingStatus.ACTIVE_BOUND,
        enrolledByUserId: currentUserId,
        enrolledByUserName: "Rachel R. (Store Branch Manager)",
        enrolledAt: new Date(now - 15 * 24 * 60 * 60 * 1000).toISOString(),
        lastHeartbeatAt: new Date(now - 35 * 60 * 1000).toISOString(),
        ipAddress: "192.168.1.120 (Showroom WLAN)",
        hardwareSecurityModule: "Apple Secure Enclave A16",
        residentKeyEnforced: true,
      },
    ];

    for (const d of defaults) {
      await tx.query(
        `INSERT INTO workstation_devices (
          id, organization_id, station_code, device_name, device_fingerprint,
          trust_tier, status, enrolled_by_user_id, enrolled_by_user_name,
          enrolled_at, last_heartbeat_at, ip_address, hardware_security_module, resident_key_enforced
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        ON CONFLICT (id) DO NOTHING`,
        [
          d.id,
          d.organizationId,
          d.stationCode,
          d.deviceName,
          d.deviceFingerprint,
          d.trustTier,
          d.status,
          d.enrolledByUserId,
          d.enrolledByUserName ?? "Rachel R. (Store Branch Manager)",
          d.enrolledAt,
          d.lastHeartbeatAt,
          d.ipAddress,
          d.hardwareSecurityModule ?? null,
          d.residentKeyEnforced,
        ],
      );
    }

    await tx.query(
      `UPDATE organization_security_settings
       SET devices_initialized = TRUE, updated_at = CURRENT_TIMESTAMP
       WHERE organization_id = $1`,
      [organizationId],
    );
  });
}

export async function listOrgDevicesFromDb(
  organizationId: string,
  currentUserId: string,
): Promise<WorkstationDevice[]> {
  await ensureOrgDevicesInitialized(organizationId, currentUserId);
  const db = getPool();
  const res = await db.query(
    `SELECT * FROM workstation_devices
     WHERE organization_id = $1
     ORDER BY enrolled_at DESC`,
    [organizationId],
  );
  return res.rows.map(mapRowToWorkstationDevice);
}

export async function findActiveOrgDeviceByStationCodeInDb(
  organizationId: string,
  stationCode: string,
  currentUserId: string,
): Promise<WorkstationDevice | null> {
  await ensureOrgDevicesInitialized(organizationId, currentUserId);
  const db = getPool();
  const res = await db.query(
    `SELECT * FROM workstation_devices
     WHERE organization_id = $1 AND UPPER(station_code) = UPPER($2) AND status = $3
     LIMIT 1`,
    [organizationId, stationCode.trim(), DeviceBindingStatus.ACTIVE_BOUND],
  );
  return res.rows[0] ? mapRowToWorkstationDevice(res.rows[0]) : null;
}

export async function insertOrgDeviceInDb(
  device: WorkstationDevice,
): Promise<WorkstationDevice> {
  await ensureOrgDevicesInitialized(device.organizationId, device.enrolledByUserId);
  const db = getPool();
  const res = await db.query(
    `INSERT INTO workstation_devices (
      id, organization_id, station_code, device_name, device_fingerprint,
      trust_tier, status, enrolled_by_user_id, enrolled_by_user_name,
      enrolled_at, last_heartbeat_at, ip_address, hardware_security_module, resident_key_enforced
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
    RETURNING *`,
    [
      device.id,
      device.organizationId,
      device.stationCode,
      device.deviceName,
      device.deviceFingerprint,
      device.trustTier,
      device.status,
      device.enrolledByUserId,
      device.enrolledByUserName ?? "Rachel R. (Store Branch Manager)",
      device.enrolledAt,
      device.lastHeartbeatAt,
      device.ipAddress,
      device.hardwareSecurityModule ?? null,
      device.residentKeyEnforced,
    ],
  );
  return mapRowToWorkstationDevice(res.rows[0]);
}

export async function revokeOrgDeviceInDb(
  organizationId: string,
  deviceId: string,
  currentUserId: string,
): Promise<WorkstationDevice | null> {
  await ensureOrgDevicesInitialized(organizationId, currentUserId);
  const db = getPool();
  const res = await db.query(
    `UPDATE workstation_devices
     SET status = $3
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, deviceId, DeviceBindingStatus.REVOKED],
  );
  return res.rows[0] ? mapRowToWorkstationDevice(res.rows[0]) : null;
}

export async function updateOrgDeviceTierInDb(
  organizationId: string,
  deviceId: string,
  trustTier: DeviceTrustTier,
  currentUserId: string,
): Promise<WorkstationDevice | null> {
  await ensureOrgDevicesInitialized(organizationId, currentUserId);
  const db = getPool();
  const res = await db.query(
    `UPDATE workstation_devices
     SET trust_tier = $3
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, deviceId, trustTier],
  );
  return res.rows[0] ? mapRowToWorkstationDevice(res.rows[0]) : null;
}
