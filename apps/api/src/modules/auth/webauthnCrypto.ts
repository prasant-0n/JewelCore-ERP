import crypto from "node:crypto";
import { UnauthorizedError, BadRequestError } from "@jewelcore/shared";

export type CborValue =
  | number
  | string
  | boolean
  | null
  | Uint8Array
  | CborValue[]
  | Map<CborValue, CborValue>;

interface CborDecodeResult {
  value: CborValue;
  offset: number;
}

function readUint(
  buf: Uint8Array,
  offset: number,
  byteCount: number,
): { value: number; offset: number } {
  if (offset + byteCount > buf.length) {
    throw new BadRequestError("Malformed CBOR payload (unexpected EOF)", "ERR_WEBAUTHN_CBOR");
  }
  let value = 0;
  for (let i = 0; i < byteCount; i++) {
    value = value * 256 + buf[offset + i]!;
  }
  return { value, offset: offset + byteCount };
}

function readCborLength(
  buf: Uint8Array,
  additional: number,
  offset: number,
): { length: number; offset: number } {
  if (additional < 24) {
    return { length: additional, offset };
  }
  if (additional === 24) {
    const r = readUint(buf, offset, 1);
    return { length: r.value, offset: r.offset };
  }
  if (additional === 25) {
    const r = readUint(buf, offset, 2);
    return { length: r.value, offset: r.offset };
  }
  if (additional === 26) {
    const r = readUint(buf, offset, 4);
    return { length: r.value, offset: r.offset };
  }
  throw new BadRequestError("Unsupported CBOR length encoding", "ERR_WEBAUTHN_CBOR");
}

function decodeCborItem(buf: Uint8Array, startOffset: number): CborDecodeResult {
  if (startOffset >= buf.length) {
    throw new BadRequestError("Empty CBOR buffer", "ERR_WEBAUTHN_CBOR");
  }
  const initialByte = buf[startOffset]!;
  const majorType = initialByte >> 5;
  const additional = initialByte & 0x1f;
  let offset = startOffset + 1;

  if (majorType === 0) {
    const { length, offset: next } = readCborLength(buf, additional, offset);
    return { value: length, offset: next };
  }
  if (majorType === 1) {
    const { length, offset: next } = readCborLength(buf, additional, offset);
    return { value: -1 - length, offset: next };
  }
  if (majorType === 2) {
    const { length, offset: next } = readCborLength(buf, additional, offset);
    if (next + length > buf.length) {
      throw new BadRequestError("Malformed CBOR byte string", "ERR_WEBAUTHN_CBOR");
    }
    return { value: buf.slice(next, next + length), offset: next + length };
  }
  if (majorType === 3) {
    const { length, offset: next } = readCborLength(buf, additional, offset);
    if (next + length > buf.length) {
      throw new BadRequestError("Malformed CBOR text string", "ERR_WEBAUTHN_CBOR");
    }
    const text = Buffer.from(buf.slice(next, next + length)).toString("utf8");
    return { value: text, offset: next + length };
  }
  if (majorType === 4) {
    const { length, offset: next } = readCborLength(buf, additional, offset);
    offset = next;
    const arr: CborValue[] = [];
    for (let i = 0; i < length; i++) {
      const item = decodeCborItem(buf, offset);
      arr.push(item.value);
      offset = item.offset;
    }
    return { value: arr, offset };
  }
  if (majorType === 5) {
    const { length, offset: next } = readCborLength(buf, additional, offset);
    offset = next;
    const map = new Map<CborValue, CborValue>();
    for (let i = 0; i < length; i++) {
      const key = decodeCborItem(buf, offset);
      const val = decodeCborItem(buf, key.offset);
      map.set(key.value, val.value);
      offset = val.offset;
    }
    return { value: map, offset };
  }
  if (majorType === 6) {
    const { offset: next } = readCborLength(buf, additional, offset);
    return decodeCborItem(buf, next);
  }
  if (majorType === 7) {
    if (additional === 20) return { value: false, offset };
    if (additional === 21) return { value: true, offset };
    if (additional === 22 || additional === 23) return { value: null, offset };
  }

  throw new BadRequestError(`Unsupported CBOR major type ${majorType}`, "ERR_WEBAUTHN_CBOR");
}

export function decodeBase64Url(input: string): Buffer {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const normalized = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  return Buffer.from(normalized, "base64");
}

export function encodeBase64Url(buf: Uint8Array): string {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function formatAaguid(bytes: Uint8Array): string {
  const hex = Buffer.from(bytes).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function coseMapToSpkiPem(coseMap: Map<CborValue, CborValue>): string {
  const kty = coseMap.get(1);
  if (kty === 2) {
    // EC2 P-256 (ES256, crv = 1)
    const crv = coseMap.get(-1);
    const x = coseMap.get(-2);
    const y = coseMap.get(-3);
    if (crv !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array)) {
      throw new BadRequestError(
        "Unsupported EC2 curve or missing coordinates in COSE public key",
        "ERR_WEBAUTHN_COSE_KEY",
      );
    }
    const keyObj = crypto.createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: encodeBase64Url(x),
        y: encodeBase64Url(y),
      },
      format: "jwk",
    });
    return keyObj.export({ type: "spki", format: "pem" }).toString();
  }

  if (kty === 3) {
    // RSA (RS256)
    const n = coseMap.get(-1);
    const e = coseMap.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array)) {
      throw new BadRequestError(
        "Missing RSA modulus/exponent in COSE public key",
        "ERR_WEBAUTHN_COSE_KEY",
      );
    }
    const keyObj = crypto.createPublicKey({
      key: {
        kty: "RSA",
        n: encodeBase64Url(n),
        e: encodeBase64Url(e),
      },
      format: "jwk",
    });
    return keyObj.export({ type: "spki", format: "pem" }).toString();
  }

  throw new BadRequestError(
    `Unsupported COSE public key type (${String(kty)})`,
    "ERR_WEBAUTHN_COSE_KEY",
  );
}

export interface ParsedClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
  rawBytes: Buffer;
}

export function parseClientDataJSON(clientDataB64Url: string): ParsedClientData {
  const rawBytes = decodeBase64Url(clientDataB64Url);
  try {
    const parsed = JSON.parse(rawBytes.toString("utf8"));
    if (
      !parsed ||
      typeof parsed.type !== "string" ||
      typeof parsed.challenge !== "string" ||
      typeof parsed.origin !== "string"
    ) {
      throw new Error("Missing clientDataJSON fields");
    }
    return {
      type: parsed.type,
      challenge: parsed.challenge,
      origin: parsed.origin,
      crossOrigin: Boolean(parsed.crossOrigin),
      rawBytes,
    };
  } catch {
    throw new BadRequestError("Invalid WebAuthn clientDataJSON payload", "ERR_WEBAUTHN_CLIENT_DATA");
  }
}

export interface ParsedAuthData {
  rpIdHash: Buffer;
  flags: number;
  userPresent: boolean;
  userVerified: boolean;
  attestedCredentialDataIncluded: boolean;
  signCount: number;
  aaguid?: string;
  credentialId?: string;
  publicKeyPem?: string;
  rawBytes: Buffer;
}

export function parseAuthenticatorData(
  authDataBytes: Buffer,
  expectAttestedCredential: boolean,
): ParsedAuthData {
  if (authDataBytes.length < 37) {
    throw new BadRequestError("AuthenticatorData too short", "ERR_WEBAUTHN_AUTHDATA");
  }

  const rpIdHash = authDataBytes.subarray(0, 32);
  const flags = authDataBytes[32]!;
  const userPresent = (flags & 0x01) !== 0;
  const userVerified = (flags & 0x04) !== 0;
  const attestedCredentialDataIncluded = (flags & 0x40) !== 0;
  const signCount = authDataBytes.readUInt32BE(33);

  let aaguid: string | undefined;
  let credentialId: string | undefined;
  let publicKeyPem: string | undefined;

  if (attestedCredentialDataIncluded) {
    if (authDataBytes.length < 55) {
      throw new BadRequestError("Truncated attested credential data", "ERR_WEBAUTHN_AUTHDATA");
    }
    const aaguidBytes = authDataBytes.subarray(37, 53);
    aaguid = formatAaguid(aaguidBytes);
    const credIdLen = authDataBytes.readUInt16BE(53);
    const credIdEnd = 55 + credIdLen;
    if (authDataBytes.length <= credIdEnd) {
      throw new BadRequestError("Truncated credentialId or publicKey", "ERR_WEBAUTHN_AUTHDATA");
    }
    credentialId = encodeBase64Url(authDataBytes.subarray(55, credIdEnd));
    const coseResult = decodeCborItem(authDataBytes, credIdEnd);
    if (!(coseResult.value instanceof Map)) {
      throw new BadRequestError("Credential publicKey is not a CBOR map", "ERR_WEBAUTHN_COSE_KEY");
    }
    publicKeyPem = coseMapToSpkiPem(coseResult.value);
  } else if (expectAttestedCredential) {
    throw new BadRequestError(
      "Registration attestation missing attestedCredentialData flag",
      "ERR_WEBAUTHN_ATTESTATION",
    );
  }

  return {
    rpIdHash,
    flags,
    userPresent,
    userVerified,
    attestedCredentialDataIncluded,
    signCount,
    aaguid,
    credentialId,
    publicKeyPem,
    rawBytes: authDataBytes,
  };
}

function assertOriginAndRpIdMatch(params: {
  actualOrigin: string;
  expectedOrigin: string;
  rpIdHash: Buffer;
  expectedRpId: string;
}): void {
  let actualHost: string;
  let expectedHost: string;
  try {
    actualHost = new URL(params.actualOrigin).hostname;
    expectedHost = new URL(params.expectedOrigin).hostname;
  } catch {
    throw new UnauthorizedError(
      `Malformed WebAuthn origin '${params.actualOrigin}'`,
      "ERR_WEBAUTHN_ORIGIN_MISMATCH",
    );
  }
  if (actualHost !== expectedHost && params.actualOrigin !== params.expectedOrigin) {
    throw new UnauthorizedError(
      `WebAuthn origin mismatch: expected '${params.expectedOrigin}', received '${params.actualOrigin}'`,
      "ERR_WEBAUTHN_ORIGIN_MISMATCH",
    );
  }

  const expectedRpIdHash = crypto
    .createHash("sha256")
    .update(params.expectedRpId, "utf8")
    .digest();

  if (!crypto.timingSafeEqual(params.rpIdHash, expectedRpIdHash)) {
    throw new UnauthorizedError(
      "WebAuthn RP ID hash mismatch",
      "ERR_WEBAUTHN_RPID_MISMATCH",
    );
  }
}

export function verifyWebAuthnRegistrationPayload(params: {
  clientDataJSON: string;
  attestationObject: string;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
}): {
  credentialId: string;
  publicKeyPem: string;
  aaguid: string;
  signCount: number;
  fmt: string;
} {
  const clientData = parseClientDataJSON(params.clientDataJSON);
  if (clientData.type !== "webauthn.create") {
    throw new UnauthorizedError(
      `Invalid WebAuthn ceremony type '${clientData.type}'`,
      "ERR_WEBAUTHN_TYPE_MISMATCH",
    );
  }
  if (clientData.challenge !== params.expectedChallenge) {
    throw new UnauthorizedError(
      "WebAuthn registration challenge mismatch",
      "ERR_WEBAUTHN_CHALLENGE_MISMATCH",
    );
  }

  const attBuf = decodeBase64Url(params.attestationObject);
  const decoded = decodeCborItem(attBuf, 0);
  if (!(decoded.value instanceof Map)) {
    throw new BadRequestError("Malformed WebAuthn attestationObject", "ERR_WEBAUTHN_ATTESTATION");
  }

  const fmtVal = decoded.value.get("fmt");
  const authDataVal = decoded.value.get("authData");
  if (!(authDataVal instanceof Uint8Array)) {
    throw new BadRequestError("AttestationObject missing authData", "ERR_WEBAUTHN_ATTESTATION");
  }

  const authData = parseAuthenticatorData(Buffer.from(authDataVal), true);
  if (!authData.userPresent) {
    throw new UnauthorizedError(
      "Authenticator User Presence (UP) bit was not asserted",
      "ERR_WEBAUTHN_UP_REQUIRED",
    );
  }

  assertOriginAndRpIdMatch({
    actualOrigin: clientData.origin,
    expectedOrigin: params.expectedOrigin,
    rpIdHash: authData.rpIdHash,
    expectedRpId: params.expectedRpId,
  });

  if (!authData.credentialId || !authData.publicKeyPem) {
    throw new BadRequestError(
      "Failed to extract attested credential ID or public key",
      "ERR_WEBAUTHN_ATTESTATION",
    );
  }

  return {
    credentialId: authData.credentialId,
    publicKeyPem: authData.publicKeyPem,
    aaguid: authData.aaguid ?? "00000000-0000-0000-0000-000000000000",
    signCount: authData.signCount,
    fmt: typeof fmtVal === "string" ? fmtVal : "none",
  };
}

export function verifyWebAuthnAssertionPayload(params: {
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
  publicKeyPem: string;
  storedSignCount: number;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
}): {
  newSignCount: number;
  userVerified: boolean;
} {
  const clientData = parseClientDataJSON(params.clientDataJSON);
  if (clientData.type !== "webauthn.get") {
    throw new UnauthorizedError(
      `Invalid WebAuthn assertion type '${clientData.type}'`,
      "ERR_WEBAUTHN_TYPE_MISMATCH",
    );
  }
  if (clientData.challenge !== params.expectedChallenge) {
    throw new UnauthorizedError(
      "WebAuthn assertion challenge mismatch",
      "ERR_WEBAUTHN_CHALLENGE_MISMATCH",
    );
  }

  const authDataBytes = decodeBase64Url(params.authenticatorData);
  const authData = parseAuthenticatorData(authDataBytes, false);

  if (!authData.userPresent) {
    throw new UnauthorizedError(
      "Authenticator User Presence (UP) bit was not asserted",
      "ERR_WEBAUTHN_UP_REQUIRED",
    );
  }

  assertOriginAndRpIdMatch({
    actualOrigin: clientData.origin,
    expectedOrigin: params.expectedOrigin,
    rpIdHash: authData.rpIdHash,
    expectedRpId: params.expectedRpId,
  });

  // Anti-cloning monotonic counter check per W3C WebAuthn §7.2 step 21
  if (
    (params.storedSignCount > 0 || authData.signCount > 0) &&
    authData.signCount <= params.storedSignCount
  ) {
    throw new UnauthorizedError(
      `Authenticator signCount regression (${authData.signCount} <= ${params.storedSignCount}): potential cloned key detected`,
      "ERR_WEBAUTHN_CLONE_DETECTED",
    );
  }

  const clientDataHash = crypto
    .createHash("sha256")
    .update(clientData.rawBytes)
    .digest();
  const signedBytes = Buffer.concat([authDataBytes, clientDataHash]);
  const signatureBytes = decodeBase64Url(params.signature);

  let keyObj: crypto.KeyObject;
  try {
    keyObj = crypto.createPublicKey(params.publicKeyPem);
  } catch {
    throw new UnauthorizedError(
      "Stored passkey does not contain a verifiable SPKI public key",
      "ERR_WEBAUTHN_INVALID_PUBLIC_KEY",
    );
  }

  let verified = false;
  if (keyObj.asymmetricKeyType === "ec") {
    verified = crypto.verify("sha256", signedBytes, keyObj, signatureBytes);
    if (!verified && signatureBytes.length === 64) {
      verified = crypto.verify(
        "sha256",
        signedBytes,
        { key: keyObj, dsaEncoding: "ieee-p1363" },
        signatureBytes,
      );
    }
  } else {
    verified = crypto.verify("sha256", signedBytes, keyObj, signatureBytes);
  }

  if (!verified) {
    throw new UnauthorizedError(
      "WebAuthn cryptographic signature verification failed",
      "ERR_WEBAUTHN_SIGNATURE_INVALID",
    );
  }

  return {
    newSignCount: authData.signCount,
    userVerified: authData.userVerified,
  };
}
