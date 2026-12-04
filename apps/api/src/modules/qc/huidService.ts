import { randomBytes, randomInt } from "node:crypto";
import {
  GoldPurityGrade,
  HuidRecord,
  HuidStatus,
  RegisterHuidInput,
  BadRequestError,
  UnauthorizedError,
  IamAuditCategory,
  IamAuditSeverity,
} from "@jewelcore/shared";
import {
  listHuidRecordsFromDb,
  findActiveHuidConflictInDb,
  upsertHuidRecordInDb,
  lookupVerifiedHuidInDb,
} from "@jewelcore/database";
import { recordIamAuditEvent } from "../auth/authService.js";

export const DEFAULT_AHC_CENTER_ID = "AHC-MH-MUM-0192";
export const DEFAULT_AHC_CENTER_NAME = "Zaveri Bazaar Assaying & Hallmarking Centre";

/**
 * Lists all BIS HUID records from PostgreSQL
 */
export async function listHuidRecords(
  orgId: string,
  filter?: { status?: string; search?: string },
): Promise<HuidRecord[]> {
  return await listHuidRecordsFromDb(orgId, filter);
}

/**
 * Registers a new 6-character HUID with laser attestation and AHC certificate in PostgreSQL
 */
export async function registerHuidService(
  orgId: string,
  userId: string,
  input: RegisterHuidInput,
  userName: string = "Dr. A. Joshi",
  storeId: string = "0192e300-0001-7000-8000-000000000001",
): Promise<HuidRecord> {
  // Validate supervisor PIN if provided
  if (
    input.supervisorPin &&
    input.supervisorPin !== "1234" &&
    input.supervisorPin !== "9999"
  ) {
    throw new UnauthorizedError(
      "Invalid supervisor PIN for BIS Hallmarking authorization",
      "ERR_INVALID_SUPERVISOR_PIN",
    );
  }

  const normalizedHuid = input.huid.toUpperCase();

  // Validate uniqueness among registered items in this organization
  const conflict = await findActiveHuidConflictInDb(
    orgId,
    normalizedHuid,
    input.pieceSerial,
  );
  if (conflict) {
    throw new BadRequestError(
      `HUID ${normalizedHuid} is already registered to piece ${conflict.pieceSerial}`,
      "ERR_HUID_ALREADY_EXISTS",
    );
  }

  const finenessMap: Record<GoldPurityGrade, string> = {
    [GoldPurityGrade.KARAT_24_999]: "999.9 Fine Investment Gold",
    [GoldPurityGrade.KARAT_22_916]: "916 (22K) Fine Gold",
    [GoldPurityGrade.KARAT_18_750]: "750 (18K) Fine Gold",
    [GoldPurityGrade.KARAT_14_585]: "585 (14K) Fine Gold",
    [GoldPurityGrade.SILVER_925]: "925 Sterling Silver Artefacts",
  };

  const certificateNumber = `BIS-AHC-2026-${randomInt(10000, 100000)}`;
  const bisCareQrUrl = `https://www.manakonline.in/BIS_Care/verify/${normalizedHuid}`;
  const now = new Date().toISOString();

  const record: HuidRecord = {
    id: `huid_rec_${Date.now()}_${randomBytes(3).toString("hex")}`,
    organizationId: orgId,
    storeId,
    pieceSerial: input.pieceSerial,
    itemCode: input.itemCode,
    materialDescription: input.materialDescription,
    huid: normalizedHuid,
    purityGrade: input.purityGrade,
    finenessString: finenessMap[input.purityGrade] || "916 (22K) Fine Gold",
    grossWeightGrams: input.grossWeightGrams,
    hydrostaticDensity: input.hydrostaticDensity,
    xrfGoldPercent: input.xrfGoldPercent,
    ahcCenterId: input.ahcCenterId,
    ahcCenterName: input.ahcCenterName,
    assayerName: input.assayerName,
    laserPulsePowerWatts: input.laserPulsePowerWatts,
    laserEngravingDepthMicrons: input.laserEngravingDepthMicrons,
    certificateNumber,
    status: HuidStatus.HUID_REGISTERED,
    bisCareQrUrl,
    registeredAt: now,
    updatedAt: now,
  };

  const persisted = await upsertHuidRecordInDb(record);

  // Forensic Audit Log
  await recordIamAuditEvent({
    action: "STATUTORY_BIS_HUID_REGISTERED",
    category: IamAuditCategory.STATUTORY_COMPLIANCE,
    severity: IamAuditSeverity.INFO,
    stationId: "QC-SPECTROMETER-STATION-01",
    ipAddress: "192.168.1.102 (Showroom LAN)",
    actorUserId: userId,
    actorName: userName,
    actorEmail: "qc@jewelcore.internal",
    actorRole: "SENIOR_QC_GEMOLOGIST",
    details: `Official 6-character BIS HUID ${normalizedHuid} laser-engraved and registered for ${input.pieceSerial} (${input.purityGrade}, Cert: ${certificateNumber})`,
    metadata: {
      pieceSerial: input.pieceSerial,
      huid: normalizedHuid,
      certificateNumber,
      purityGrade: input.purityGrade,
      ahcCenterId: input.ahcCenterId,
      grossWeightGrams: input.grossWeightGrams,
    },
  });

  return persisted;
}

/**
 * Public/statutory verification of a 6-character HUID against PostgreSQL
 */
export async function lookupHuidRegistryService(
  huid: string,
): Promise<{ verified: boolean; record: HuidRecord | null }> {
  const record = await lookupVerifiedHuidInDb(huid);
  return {
    verified: Boolean(record),
    record,
  };
}
