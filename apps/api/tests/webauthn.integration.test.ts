import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
  runAllMigrations,
  closePool,
  query,
  createOrganization,
  createUser,
} from "@jewelcore/database";
import { signAccessToken } from "../src/modules/auth/authUtils.js";
import { encodeBase64Url } from "../src/modules/auth/webauthnCrypto.js";

function cborUint(majorType: number, value: number): Buffer {
  const mt = majorType << 5;
  if (value < 24) return Buffer.from([mt | value]);
  if (value < 256) return Buffer.from([mt | 24, value]);
  const b = Buffer.alloc(3);
  b[0] = mt | 25;
  b.writeUInt16BE(value, 1);
  return b;
}

function cborInt(value: number): Buffer {
  return value >= 0 ? cborUint(0, value) : cborUint(1, -1 - value);
}

function cborBytes(buf: Uint8Array): Buffer {
  return Buffer.concat([cborUint(2, buf.length), Buffer.from(buf)]);
}

function cborText(str: string): Buffer {
  const b = Buffer.from(str, "utf8");
  return Buffer.concat([cborUint(3, b.length), b]);
}

function cborMap(entries: Array<[Buffer, Buffer]>): Buffer {
  return Buffer.concat([
    cborUint(5, entries.length),
    ...entries.flatMap(([k, v]) => [k, v]),
  ]);
}

function buildAttestationObject(params: {
  rpId: string;
  credentialId: Buffer;
  publicKeyPem: string;
  signCount?: number;
}): Buffer {
  const keyObj = crypto.createPublicKey(params.publicKeyPem);
  const jwk = keyObj.export({ format: "jwk" }) as { x: string; y: string };
  const xBytes = Buffer.from(jwk.x, "base64url");
  const yBytes = Buffer.from(jwk.y, "base64url");

  // COSE EC2 P-256 map: {1: 2, 3: -7, -1: 1, -2: x, -3: y}
  const coseKey = cborMap([
    [cborInt(1), cborInt(2)],
    [cborInt(3), cborInt(-7)],
    [cborInt(-1), cborInt(1)],
    [cborInt(-2), cborBytes(xBytes)],
    [cborInt(-3), cborBytes(yBytes)],
  ]);

  const rpIdHash = crypto.createHash("sha256").update(params.rpId, "utf8").digest();
  const flags = Buffer.from([0x45]); // UP (0x01) | UV (0x04) | AT (0x40)
  const signCountBuf = Buffer.alloc(4);
  signCountBuf.writeUInt32BE(params.signCount ?? 0, 0);
  const aaguid = Buffer.from("cbfe4eaf3530496686e1118817da7793", "hex");
  const credIdLenBuf = Buffer.alloc(2);
  credIdLenBuf.writeUInt16BE(params.credentialId.length, 0);

  const authData = Buffer.concat([
    rpIdHash,
    flags,
    signCountBuf,
    aaguid,
    credIdLenBuf,
    params.credentialId,
    coseKey,
  ]);

  return cborMap([
    [cborText("fmt"), cborText("none")],
    [cborText("attStmt"), cborMap([])],
    [cborText("authData"), cborBytes(authData)],
  ]);
}

function buildAssertionResponse(params: {
  rpId: string;
  origin: string;
  challenge: string;
  privateKeyPem: string;
  signCount: number;
}) {
  const clientDataJSON = Buffer.from(
    JSON.stringify({
      type: "webauthn.get",
      challenge: params.challenge,
      origin: params.origin,
      crossOrigin: false,
    }),
    "utf8",
  );

  const rpIdHash = crypto.createHash("sha256").update(params.rpId, "utf8").digest();
  const flags = Buffer.from([0x05]); // UP | UV
  const signCountBuf = Buffer.alloc(4);
  signCountBuf.writeUInt32BE(params.signCount, 0);
  const authenticatorData = Buffer.concat([rpIdHash, flags, signCountBuf]);

  const clientDataHash = crypto.createHash("sha256").update(clientDataJSON).digest();
  const signedData = Buffer.concat([authenticatorData, clientDataHash]);
  const signature = crypto.sign("sha256", signedData, crypto.createPrivateKey(params.privateKeyPem));

  return {
    clientDataJSON: encodeBase64Url(clientDataJSON),
    authenticatorData: encodeBase64Url(authenticatorData),
    signature: encodeBase64Url(signature),
    userHandle: null,
  };
}

describe("Real FIDO2 / WebAuthn Attestation & Assertion API (Phase B)", () => {
  const app = createApp();
  let orgId: string;
  let userId: string;
  let token: string;

  async function cleanFixtures() {
    await query(
      "DELETE FROM webauthn_challenges WHERE user_id IN (SELECT id FROM users WHERE email = 'webauthn_phaseb@jewelcore.local');",
    );
    await query(
      "DELETE FROM webauthn_passkeys WHERE user_id IN (SELECT id FROM users WHERE email = 'webauthn_phaseb@jewelcore.local');",
    );
    await query(
      "DELETE FROM user_workstation_profiles WHERE user_id IN (SELECT id FROM users WHERE email = 'webauthn_phaseb@jewelcore.local');",
    );
    await query("DELETE FROM users WHERE email = 'webauthn_phaseb@jewelcore.local';");
    await query("DELETE FROM organizations WHERE code = 'ORG_WEBAUTHN_TEST';");
  }

  beforeAll(async () => {
    await runAllMigrations();
    await cleanFixtures();

    const org = await createOrganization({
      code: "ORG_WEBAUTHN_TEST",
      name: "WebAuthn Crypto Vault Org",
    });
    orgId = org.id;

    const user = await createUser({
      organizationId: orgId,
      email: "webauthn_phaseb@jewelcore.local",
      passwordHash: "$argon2id$v=19$fake",
      firstName: "Asha",
      lastName: "Vault",
      isActive: true,
    });
    userId = user.id;

    token = await signAccessToken({
      userId,
      orgId,
      email: user.email,
    });
  });

  afterAll(async () => {
    try {
      await cleanFixtures();
    } finally {
      await closePool();
    }
  });

  it("completes full WebAuthn registration attestation, single-use replay rejection, cryptographic assertion, and clone detection", async () => {
    const origin = "http://127.0.0.1:3000";
    const rpId = "127.0.0.1";

    // 1. Request registration challenge options
    const regOptRes = await request(app)
      .post("/api/v1/auth/passkeys/register/options")
      .set("Authorization", `Bearer ${token}`)
      .set("Origin", origin)
      .send({});

    expect(regOptRes.status).toBe(200);
    expect(regOptRes.body.data.challenge).toBeDefined();
    expect(regOptRes.body.data.rp.id).toBe(rpId);

    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
      namedCurve: "P-256",
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const credentialIdBytes = crypto.randomBytes(32);
    const credentialId = encodeBase64Url(credentialIdBytes);

    const regClientData = encodeBase64Url(
      Buffer.from(
        JSON.stringify({
          type: "webauthn.create",
          challenge: regOptRes.body.data.challenge,
          origin,
          crossOrigin: false,
        }),
        "utf8",
      ),
    );
    const attestationObject = encodeBase64Url(
      buildAttestationObject({
        rpId,
        credentialId: credentialIdBytes,
        publicKeyPem: publicKey,
        signCount: 0,
      }),
    );

    // 2. Verify attestation and persist SPKI public key
    const verifyRegRes = await request(app)
      .post("/api/v1/auth/passkeys/register/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "YubiKey 5 FIPS Vault Token",
        id: credentialId,
        rawId: credentialId,
        transports: ["usb", "nfc"],
        response: {
          clientDataJSON: regClientData,
          attestationObject,
        },
      });

    expect(verifyRegRes.status).toBe(201);
    expect(verifyRegRes.body.data.credentialId).toBe(credentialId);
    expect(verifyRegRes.body.data.publicKey).toContain("-----BEGIN PUBLIC KEY-----");
    expect(verifyRegRes.body.data.aaguid).toBe("cbfe4eaf-3530-4966-86e1-118817da7793");

    // 3. Single-use registration challenge cannot be replayed
    const replayRegRes = await request(app)
      .post("/api/v1/auth/passkeys/register/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "Replay Attack Key",
        id: credentialId,
        rawId: credentialId,
        transports: ["usb"],
        response: {
          clientDataJSON: regClientData,
          attestationObject,
        },
      });

    expect(replayRegRes.status).toBe(401);
    expect(replayRegRes.body.code).toBe("ERR_WEBAUTHN_CHALLENGE_EXPIRED");

    // 4. Request assertion options and verify genuine ECDSA signature (signCount = 1)
    const assertOptRes = await request(app)
      .post("/api/v1/auth/passkeys/assert/options")
      .set("Authorization", `Bearer ${token}`)
      .set("Origin", origin)
      .send({});

    expect(assertOptRes.status).toBe(200);
    expect(assertOptRes.body.data.allowCredentials.some((c: any) => c.id === credentialId)).toBe(true);

    const assertion = buildAssertionResponse({
      rpId,
      origin,
      challenge: assertOptRes.body.data.challenge,
      privateKeyPem: privateKey,
      signCount: 1,
    });

    const verifyAssertRes = await request(app)
      .post("/api/v1/auth/passkeys/assert/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({
        id: credentialId,
        rawId: credentialId,
        response: assertion,
      });

    expect(verifyAssertRes.status).toBe(200);
    expect(verifyAssertRes.body.data.verified).toBe(true);
    expect(verifyAssertRes.body.data.newSignCount).toBe(1);
    expect(verifyAssertRes.body.data.passkey.signCount).toBe(1);

    // 5. Regressive signCount (clone attack: signCount = 1 <= stored 1) must be rejected
    const cloneOptRes = await request(app)
      .post("/api/v1/auth/passkeys/assert/options")
      .set("Authorization", `Bearer ${token}`)
      .set("Origin", origin)
      .send({});

    const cloneAssertion = buildAssertionResponse({
      rpId,
      origin,
      challenge: cloneOptRes.body.data.challenge,
      privateKeyPem: privateKey,
      signCount: 1,
    });

    const cloneRes = await request(app)
      .post("/api/v1/auth/passkeys/assert/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({
        id: credentialId,
        rawId: credentialId,
        response: cloneAssertion,
      });

    expect(cloneRes.status).toBe(401);
    expect(cloneRes.body.code).toBe("ERR_WEBAUTHN_CLONE_DETECTED");

    // 6. Invalid cryptographic signature (wrong key) with higher signCount must be rejected
    const { privateKey: attackerPriv } = crypto.generateKeyPairSync("ec", {
      namedCurve: "P-256",
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });

    const badSigOptRes = await request(app)
      .post("/api/v1/auth/passkeys/assert/options")
      .set("Authorization", `Bearer ${token}`)
      .set("Origin", origin)
      .send({});

    const badSigAssertion = buildAssertionResponse({
      rpId,
      origin,
      challenge: badSigOptRes.body.data.challenge,
      privateKeyPem: attackerPriv,
      signCount: 5,
    });

    const badSigRes = await request(app)
      .post("/api/v1/auth/passkeys/assert/verify")
      .set("Authorization", `Bearer ${token}`)
      .send({
        id: credentialId,
        rawId: credentialId,
        response: badSigAssertion,
      });

    expect(badSigRes.status).toBe(401);
    expect(badSigRes.body.code).toBe("ERR_WEBAUTHN_SIGNATURE_INVALID");
  });
});
