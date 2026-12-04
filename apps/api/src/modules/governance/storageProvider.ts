import crypto from "node:crypto";
import { NotFoundError } from "@jewelcore/shared";

export interface ObjectStorageProvider {
  putObject(
    bucket: string,
    key: string,
    data: Buffer,
    contentType: string,
  ): Promise<void>;
  getObject(bucket: string, key: string): Promise<Buffer>;
  getPresignedUrl(
    bucket: string,
    key: string,
    expiresInSeconds?: number,
  ): Promise<string>;
  deleteObject(bucket: string, key: string): Promise<void>;
  hasObject(bucket: string, key: string): Promise<boolean>;
}

export interface S3StorageConfig {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  forcePathStyle?: boolean;
  publicEndpointUrl?: string;
  requestTimeoutMs?: number;
}

const EMPTY_PAYLOAD_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeS3UriPath(path: string): string {
  const normalized = path.startsWith("/") ? path.slice(1) : path;
  if (!normalized) return "/";
  return (
    "/" +
    normalized
      .split("/")
      .map((segment) => encodeRfc3986(segment))
      .join("/")
  );
}

function formatAmzTimestamps(date: Date): {
  amzDate: string;
  dateStamp: string;
} {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service = "s3",
): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, "aws4_request");
}

/**
 * High-performance In-Memory Object Storage Provider for local, dev, and CI integration.
 * Conforms to S3-compatible key-value semantics with HMAC-signed presigned URLs.
 */
export class InMemoryObjectStorageProvider implements ObjectStorageProvider {
  private readonly store = new Map<
    string,
    { data: Buffer; contentType: string }
  >();
  private readonly signingSecret =
    process.env.STORAGE_SIGNING_SECRET || "jewelcore-object-storage-secret";

  private getCompositeKey(bucket: string, key: string): string {
    return `${bucket}/${key}`;
  }

  async putObject(
    bucket: string,
    key: string,
    data: Buffer,
    contentType: string,
  ): Promise<void> {
    this.store.set(this.getCompositeKey(bucket, key), {
      data: Buffer.from(data),
      contentType,
    });
  }

  async getObject(bucket: string, key: string): Promise<Buffer> {
    const item = this.store.get(this.getCompositeKey(bucket, key));
    if (!item) {
      throw new NotFoundError(
        `Object '${key}' in bucket '${bucket}' not found in storage`,
        "ERR_OBJECT_NOT_FOUND",
      );
    }
    return Buffer.from(item.data);
  }

  async getPresignedUrl(
    bucket: string,
    key: string,
    expiresInSeconds = 3600,
  ): Promise<string> {
    const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
    const stringToSign = `${bucket}/${key}:${expiresAt}`;
    const signature = crypto
      .createHmac("sha256", this.signingSecret)
      .update(stringToSign)
      .digest("hex");

    const baseUrl =
      process.env.STORAGE_ENDPOINT_URL || "https://storage.jewelcore.local";
    return `${baseUrl}/${encodeURIComponent(bucket)}/${encodeURI(key)}?expires=${expiresAt}&signature=${signature}`;
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    this.store.delete(this.getCompositeKey(bucket, key));
  }

  async hasObject(bucket: string, key: string): Promise<boolean> {
    return this.store.has(this.getCompositeKey(bucket, key));
  }

  clear(): void {
    this.store.clear();
  }
}

/**
 * S3 / Cloudflare R2 / MinIO / Neon Object Storage provider using AWS Signature Version 4.
 * Implemented on Node.js native fetch + node:crypto with zero external SDK dependencies.
 */
export class S3CompatibleStorageProvider implements ObjectStorageProvider {
  private readonly endpointUrl: URL;
  private readonly publicEndpointUrl: URL;
  private readonly region: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly sessionToken?: string;
  private readonly forcePathStyle: boolean;
  private readonly requestTimeoutMs: number;

  constructor(config: S3StorageConfig) {
    this.endpointUrl = new URL(config.endpoint);
    this.publicEndpointUrl = new URL(
      config.publicEndpointUrl || config.endpoint,
    );
    this.region = config.region || "ap-south-1";
    this.accessKeyId = config.accessKeyId;
    this.secretAccessKey = config.secretAccessKey;
    this.sessionToken = config.sessionToken;
    this.forcePathStyle = config.forcePathStyle ?? true;
    this.requestTimeoutMs = config.requestTimeoutMs ?? 15000;
  }

  private buildTarget(
    base: URL,
    bucket: string,
    key: string,
  ): {
    url: URL;
    canonicalUri: string;
    hostHeader: string;
  } {
    const targetUrl = new URL(base.toString());
    const basePrefix = targetUrl.pathname.replace(/\/+$/, "");

    let rawPath: string;
    if (this.forcePathStyle) {
      rawPath = `${basePrefix}/${bucket}/${key.replace(/^\/+/, "")}`;
    } else {
      targetUrl.hostname = `${bucket}.${targetUrl.hostname}`;
      rawPath = `${basePrefix}/${key.replace(/^\/+/, "")}`;
    }

    const canonicalUri = encodeS3UriPath(rawPath);
    targetUrl.pathname = canonicalUri;
    targetUrl.search = "";

    return {
      url: targetUrl,
      canonicalUri,
      hostHeader: targetUrl.host,
    };
  }

  private signHeaders(params: {
    method: string;
    canonicalUri: string;
    hostHeader: string;
    payloadHash: string;
    contentType?: string;
    now?: Date;
  }): Record<string, string> {
    const { amzDate, dateStamp } = formatAmzTimestamps(
      params.now ?? new Date(),
    );

    const headersToSign: Record<string, string> = {
      host: params.hostHeader,
      "x-amz-content-sha256": params.payloadHash,
      "x-amz-date": amzDate,
    };
    if (params.contentType) {
      headersToSign["content-type"] = params.contentType;
    }
    if (this.sessionToken) {
      headersToSign["x-amz-security-token"] = this.sessionToken;
    }

    const sortedKeys = Object.keys(headersToSign).sort();
    const canonicalHeaders = sortedKeys
      .map((k) => `${k}:${headersToSign[k]?.trim() ?? ""}\n`)
      .join("");
    const signedHeaders = sortedKeys.join(";");

    const canonicalRequest = [
      params.method.toUpperCase(),
      params.canonicalUri,
      "",
      canonicalHeaders,
      signedHeaders,
      params.payloadHash,
    ].join("\n");

    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");

    const signingKey = deriveSigningKey(
      this.secretAccessKey,
      dateStamp,
      this.region,
    );
    const signature = crypto
      .createHmac("sha256", signingKey)
      .update(stringToSign, "utf8")
      .digest("hex");

    const authorization = `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const requestHeaders: Record<string, string> = {
      "x-amz-content-sha256": params.payloadHash,
      "x-amz-date": amzDate,
      Authorization: authorization,
    };
    if (params.contentType) {
      requestHeaders["Content-Type"] = params.contentType;
    }
    if (this.sessionToken) {
      requestHeaders["x-amz-security-token"] = this.sessionToken;
    }

    return requestHeaders;
  }

  private async executeSignedRequest(params: {
    method: "PUT" | "GET" | "DELETE" | "HEAD";
    bucket: string;
    key: string;
    body?: Buffer;
    contentType?: string;
  }): Promise<globalThis.Response> {
    const target = this.buildTarget(this.endpointUrl, params.bucket, params.key);
    const payloadHash = params.body
      ? sha256Hex(params.body)
      : EMPTY_PAYLOAD_SHA256;

    const headers = this.signHeaders({
      method: params.method,
      canonicalUri: target.canonicalUri,
      hostHeader: target.hostHeader,
      payloadHash,
      contentType: params.contentType,
    });

    const response = await fetch(target.url.toString(), {
      method: params.method,
      headers,
      body: params.body ? new Uint8Array(params.body) : undefined,
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });

    return response;
  }

  async putObject(
    bucket: string,
    key: string,
    data: Buffer,
    contentType: string,
  ): Promise<void> {
    const res = await this.executeSignedRequest({
      method: "PUT",
      bucket,
      key,
      body: Buffer.from(data),
      contentType,
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `S3 putObject failed (${res.status} ${res.statusText}) for '${bucket}/${key}': ${detail.slice(0, 300)}`,
      );
    }
  }

  async getObject(bucket: string, key: string): Promise<Buffer> {
    const res = await this.executeSignedRequest({
      method: "GET",
      bucket,
      key,
    });

    if (res.status === 404) {
      throw new NotFoundError(
        `Object '${key}' in bucket '${bucket}' not found in storage`,
        "ERR_OBJECT_NOT_FOUND",
      );
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `S3 getObject failed (${res.status} ${res.statusText}) for '${bucket}/${key}': ${detail.slice(0, 300)}`,
      );
    }

    const arrayBuf = await res.arrayBuffer();
    return Buffer.from(arrayBuf);
  }

  async getPresignedUrl(
    bucket: string,
    key: string,
    expiresInSeconds = 3600,
    now: Date = new Date(),
  ): Promise<string> {
    const target = this.buildTarget(this.publicEndpointUrl, bucket, key);
    const { amzDate, dateStamp } = formatAmzTimestamps(now);
    const clampedExpiry = Math.max(
      1,
      Math.min(604800, Math.floor(expiresInSeconds)),
    );
    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;

    const queryPairs: Array<[string, string]> = [
      ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
      ["X-Amz-Credential", `${this.accessKeyId}/${credentialScope}`],
      ["X-Amz-Date", amzDate],
      ["X-Amz-Expires", String(clampedExpiry)],
      ["X-Amz-SignedHeaders", "host"],
    ];

    if (this.sessionToken) {
      queryPairs.push(["X-Amz-Security-Token", this.sessionToken]);
    }

    queryPairs.sort((a, b) => a[0].localeCompare(b[0]));

    const canonicalQueryString = queryPairs
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join("&");

    const canonicalHeaders = `host:${target.hostHeader}\n`;
    const canonicalRequest = [
      "GET",
      target.canonicalUri,
      canonicalQueryString,
      canonicalHeaders,
      "host",
      "UNSIGNED-PAYLOAD",
    ].join("\n");

    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");

    const signingKey = deriveSigningKey(
      this.secretAccessKey,
      dateStamp,
      this.region,
    );
    const signature = crypto
      .createHmac("sha256", signingKey)
      .update(stringToSign, "utf8")
      .digest("hex");

    return `${target.url.origin}${target.canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    const res = await this.executeSignedRequest({
      method: "DELETE",
      bucket,
      key,
    });

    if (!res.ok && res.status !== 404) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `S3 deleteObject failed (${res.status} ${res.statusText}) for '${bucket}/${key}': ${detail.slice(0, 300)}`,
      );
    }
  }

  async hasObject(bucket: string, key: string): Promise<boolean> {
    const res = await this.executeSignedRequest({
      method: "HEAD",
      bucket,
      key,
    });

    if (res.status === 404) {
      return false;
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `S3 hasObject failed (${res.status} ${res.statusText}) for '${bucket}/${key}': ${detail.slice(0, 300)}`,
      );
    }

    return true;
  }
}

export function resolveS3ConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): S3StorageConfig | null {
  const endpoint = env.STORAGE_ENDPOINT || env.STORAGE_ENDPOINT_URL;
  const accessKeyId = env.STORAGE_ACCESS_KEY_ID || env.AWS_ACCESS_KEY_ID;
  const secretAccessKey =
    env.STORAGE_SECRET_ACCESS_KEY || env.AWS_SECRET_ACCESS_KEY;

  if (!endpoint || !accessKeyId || !secretAccessKey) {
    return null;
  }

  return {
    endpoint,
    publicEndpointUrl:
      env.STORAGE_PUBLIC_ENDPOINT_URL || env.STORAGE_ENDPOINT_URL || endpoint,
    region: env.STORAGE_REGION || env.AWS_REGION || "ap-south-1",
    accessKeyId,
    secretAccessKey,
    sessionToken: env.AWS_SESSION_TOKEN,
    forcePathStyle: env.STORAGE_FORCE_PATH_STYLE !== "false",
    requestTimeoutMs: env.STORAGE_TIMEOUT_MS
      ? Number(env.STORAGE_TIMEOUT_MS)
      : 15000,
  };
}

export function createConfiguredStorageProvider(
  env: NodeJS.ProcessEnv = process.env,
): ObjectStorageProvider {
  const mode = (env.STORAGE_PROVIDER || "").toLowerCase();
  const s3Config = resolveS3ConfigFromEnv(env);

  if (mode === "memory") {
    return new InMemoryObjectStorageProvider();
  }

  if (mode === "s3") {
    if (!s3Config) {
      throw new Error(
        "STORAGE_PROVIDER=s3 requires STORAGE_ENDPOINT and AWS/STORAGE access key credentials",
      );
    }
    return new S3CompatibleStorageProvider(s3Config);
  }

  // Auto-select S3 in non-test environments when full credentials & endpoint are configured
  if (env.NODE_ENV !== "test" && s3Config) {
    return new S3CompatibleStorageProvider(s3Config);
  }

  return new InMemoryObjectStorageProvider();
}

let activeProvider: ObjectStorageProvider = createConfiguredStorageProvider();

export function getStorageProvider(): ObjectStorageProvider {
  return activeProvider;
}

export function setStorageProvider(provider: ObjectStorageProvider): void {
  activeProvider = provider;
}

export function resetStorageProvider(
  env: NodeJS.ProcessEnv = process.env,
): ObjectStorageProvider {
  activeProvider = createConfiguredStorageProvider(env);
  return activeProvider;
}
