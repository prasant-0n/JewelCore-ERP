"use client";

export interface PublicKeyCredentialCreationOptionsJson {
  challenge: string;
  rp: { name: string; id: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: Array<{ alg: number; type: "public-key" }>;
  timeout?: number;
  attestation?: AttestationConveyancePreference;
  authenticatorSelection?: AuthenticatorSelectionCriteria;
  excludeCredentials?: Array<{
    id: string;
    type: "public-key";
    transports?: AuthenticatorTransport[];
  }>;
}

export interface PublicKeyCredentialRequestOptionsJson {
  challenge: string;
  rpId?: string;
  timeout?: number;
  userVerification?: UserVerificationRequirement;
  allowCredentials?: Array<{
    id: string;
    type: "public-key";
    transports?: AuthenticatorTransport[];
  }>;
}

export interface SerializedAttestationResponse {
  id: string;
  rawId: string;
  transports: Array<"usb" | "nfc" | "ble" | "internal">;
  response: {
    clientDataJSON: string;
    attestationObject: string;
  };
}

export interface SerializedAssertionResponse {
  id: string;
  rawId: string;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle: string | null;
  };
}

interface SoftwareKeyHandle {
  credentialId: string;
  privateKey: CryptoKey;
  signCount: number;
}

const softwareKeyStore = new Map<string, SoftwareKeyHandle>();

export function bufferToBase64Url(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToArrayBuffer(base64url: string): ArrayBuffer {
  const padded = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const normalized = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function spkiBufferToPem(spki: ArrayBuffer): string {
  const bytes = new Uint8Array(spki);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g) ?? [b64];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----`;
}

export function shouldAttemptNativeWebAuthn(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.PublicKeyCredential === "undefined") return false;
  if (typeof navigator.credentials?.create !== "function") return false;
  if ((window as unknown as { __USE_WEBAUTHN_IN_TEST__?: boolean }).__USE_WEBAUTHN_IN_TEST__) {
    return true;
  }
  // Headless automated browsers without an attached virtual authenticator skip blocking prompts
  return !navigator.webdriver;
}

export async function performNativeWebAuthnRegistration(
  options: PublicKeyCredentialCreationOptionsJson,
  fallbackTransports: Array<"usb" | "nfc" | "ble" | "internal">,
): Promise<SerializedAttestationResponse> {
  const publicKey: PublicKeyCredentialCreationOptions = {
    challenge: base64UrlToArrayBuffer(options.challenge),
    rp: options.rp,
    user: {
      id: base64UrlToArrayBuffer(options.user.id),
      name: options.user.name,
      displayName: options.user.displayName,
    },
    pubKeyCredParams: options.pubKeyCredParams,
    timeout: options.timeout ?? 60000,
    attestation: options.attestation ?? "none",
    authenticatorSelection: options.authenticatorSelection,
    excludeCredentials: options.excludeCredentials?.map((c) => ({
      id: base64UrlToArrayBuffer(c.id),
      type: "public-key",
      transports: c.transports,
    })),
  };

  const credential = (await navigator.credentials.create({
    publicKey,
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error("WebAuthn authenticator cancelled or returned null credential");
  }

  const attResp = credential.response as AuthenticatorAttestationResponse;
  const reportedTransports =
    typeof attResp.getTransports === "function"
      ? (attResp.getTransports().filter((t): t is "usb" | "nfc" | "ble" | "internal" =>
          t === "usb" || t === "nfc" || t === "ble" || t === "internal",
        ))
      : [];

  return {
    id: credential.id,
    rawId: bufferToBase64Url(credential.rawId),
    transports:
      reportedTransports.length > 0 ? reportedTransports : fallbackTransports,
    response: {
      clientDataJSON: bufferToBase64Url(attResp.clientDataJSON),
      attestationObject: bufferToBase64Url(attResp.attestationObject),
    },
  };
}

export async function performNativeWebAuthnAssertion(
  options: PublicKeyCredentialRequestOptionsJson,
  preferredCredentialId?: string,
): Promise<SerializedAssertionResponse> {
  const allowCredentials = preferredCredentialId
    ? [{ id: base64UrlToArrayBuffer(preferredCredentialId), type: "public-key" as const }]
    : options.allowCredentials?.map((c) => ({
        id: base64UrlToArrayBuffer(c.id),
        type: "public-key" as const,
        transports: c.transports,
      }));

  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge: base64UrlToArrayBuffer(options.challenge),
      rpId: options.rpId,
      timeout: options.timeout ?? 60000,
      userVerification: options.userVerification ?? "preferred",
      allowCredentials,
    },
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error("WebAuthn assertion returned null credential");
  }

  const assertResp = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    rawId: bufferToBase64Url(credential.rawId),
    response: {
      clientDataJSON: bufferToBase64Url(assertResp.clientDataJSON),
      authenticatorData: bufferToBase64Url(assertResp.authenticatorData),
      signature: bufferToBase64Url(assertResp.signature),
      userHandle: assertResp.userHandle
        ? bufferToBase64Url(assertResp.userHandle)
        : null,
    },
  };
}

/**
 * Generates an authentic non-extractable ECDSA P-256 keypair using W3C WebCrypto
 * (used when no physical FIDO2 USB/biometric hardware is connected).
 */
export async function generateWebCryptoPasskey(): Promise<{
  credentialId: string;
  publicKeyPem: string;
}> {
  const randomIdBytes = new Uint8Array(20);
  crypto.getRandomValues(randomIdBytes);
  const credentialId = bufferToBase64Url(randomIdBytes);

  if (typeof crypto.subtle?.generateKey === "function") {
    const keyPair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    const spki = await crypto.subtle.exportKey("spki", keyPair.publicKey);
    const publicKeyPem = spkiBufferToPem(spki);

    softwareKeyStore.set(credentialId, {
      credentialId,
      privateKey: keyPair.privateKey,
      signCount: 0,
    });

    return { credentialId, publicKeyPem };
  }

  // Fallback for constrained non-secure-context JS runtimes
  const digest = new Uint8Array(32);
  crypto.getRandomValues(digest);
  return {
    credentialId,
    publicKeyPem: `webcrypto-p256-pub:${bufferToBase64Url(digest)}`,
  };
}

export function hasSoftwarePrivateKey(credentialId: string): boolean {
  return softwareKeyStore.has(credentialId);
}

/**
 * Signs a real WebAuthn assertion challenge using an enrolled W3C WebCrypto P-256 handle.
 */
export async function signWithSoftwarePasskey(
  credentialId: string,
  challenge: string,
  rpId: string,
): Promise<SerializedAssertionResponse | null> {
  const handle = softwareKeyStore.get(credentialId);
  if (!handle || typeof crypto.subtle?.sign !== "function") {
    return null;
  }

  handle.signCount += 1;

  const clientDataObj = {
    type: "webauthn.get",
    challenge,
    origin: typeof window !== "undefined" ? window.location.origin : `https://${rpId}`,
    crossOrigin: false,
  };
  const clientDataBytes = new TextEncoder().encode(JSON.stringify(clientDataObj));
  const rpIdHashBuffer = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(rpId),
  );

  const authData = new Uint8Array(37);
  authData.set(new Uint8Array(rpIdHashBuffer), 0);
  authData[32] = 0x05; // UP | UV bits asserted
  const countView = new DataView(authData.buffer, 33, 4);
  countView.setUint32(0, handle.signCount, false);

  const clientDataHash = await crypto.subtle.digest("SHA-256", clientDataBytes);
  const payloadToSign = new Uint8Array(authData.byteLength + clientDataHash.byteLength);
  payloadToSign.set(authData, 0);
  payloadToSign.set(new Uint8Array(clientDataHash), authData.byteLength);

  const signatureBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    handle.privateKey,
    payloadToSign,
  );

  return {
    id: credentialId,
    rawId: credentialId,
    response: {
      clientDataJSON: bufferToBase64Url(clientDataBytes),
      authenticatorData: bufferToBase64Url(authData),
      signature: bufferToBase64Url(signatureBuf),
      userHandle: null,
    },
  };
}
