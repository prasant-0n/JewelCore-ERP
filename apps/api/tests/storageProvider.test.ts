import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NotFoundError } from "@jewelcore/shared";
import {
  S3CompatibleStorageProvider,
  InMemoryObjectStorageProvider,
  createConfiguredStorageProvider,
} from "../src/modules/governance/storageProvider.js";

describe("S3CompatibleStorageProvider (Phase B Object Storage)", () => {
  const objects = new Map<string, { body: Buffer; contentType: string }>();
  const capturedRequests: Array<{
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
  }> = [];

  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = req.url ?? "/";
      const pathKey = url.split("?")[0] ?? "/";
      capturedRequests.push({
        method: req.method ?? "GET",
        url,
        headers: req.headers,
      });

      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks);

        if (req.method === "PUT") {
          objects.set(pathKey, {
            body,
            contentType: String(req.headers["content-type"] ?? "application/octet-stream"),
          });
          res.writeHead(200, { ETag: `"${crypto.createHash("md5").update(body).digest("hex")}"` });
          res.end();
          return;
        }

        if (req.method === "HEAD") {
          const item = objects.get(pathKey);
          if (!item) {
            res.writeHead(404);
            res.end();
            return;
          }
          res.writeHead(200, {
            "Content-Type": item.contentType,
            "Content-Length": String(item.body.length),
          });
          res.end();
          return;
        }

        if (req.method === "GET") {
          const item = objects.get(pathKey);
          if (!item) {
            res.writeHead(404);
            res.end("NoSuchKey");
            return;
          }
          res.writeHead(200, {
            "Content-Type": item.contentType,
            "Content-Length": String(item.body.length),
          });
          res.end(item.body);
          return;
        }

        if (req.method === "DELETE") {
          objects.delete(pathKey);
          res.writeHead(204);
          res.end();
          return;
        }

        res.writeHead(405);
        res.end();
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("uploads, checks existence, downloads with SigV4 headers, and deletes objects", async () => {
    const provider = new S3CompatibleStorageProvider({
      endpoint: baseUrl,
      region: "ap-south-1",
      accessKeyId: "AKIA_TEST_KEY",
      secretAccessKey: "secret-key-for-testing-sigv4",
      forcePathStyle: true,
    });

    const payload = Buffer.from("%PDF-1.4\nJewelCore BIS Assay Certificate\n%%EOF");
    const bucket = "jewelcore-vault";
    const key = "org-01/assays/cert 2026.pdf";

    await provider.putObject(bucket, key, payload, "application/pdf");

    const putReq = capturedRequests.find((r) => r.method === "PUT");
    expect(putReq).toBeDefined();
    expect(putReq?.url).toBe("/jewelcore-vault/org-01/assays/cert%202026.pdf");
    expect(String(putReq?.headers.authorization)).toContain("AWS4-HMAC-SHA256");
    expect(String(putReq?.headers.authorization)).toContain(
      "Credential=AKIA_TEST_KEY/",
    );
    expect(putReq?.headers["x-amz-content-sha256"]).toBe(
      crypto.createHash("sha256").update(payload).digest("hex"),
    );

    expect(await provider.hasObject(bucket, key)).toBe(true);
    const downloaded = await provider.getObject(bucket, key);
    expect(downloaded.equals(payload)).toBe(true);

    const presigned = await provider.getPresignedUrl(bucket, key, 900);
    const parsedUrl = new URL(presigned);
    expect(parsedUrl.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(parsedUrl.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(parsedUrl.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(parsedUrl.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);

    // Fetching the presigned URL hits the uploaded object cleanly
    const fetched = await fetch(presigned);
    expect(fetched.status).toBe(200);
    const fetchedBuf = Buffer.from(await fetched.arrayBuffer());
    expect(fetchedBuf.equals(payload)).toBe(true);

    await provider.deleteObject(bucket, key);
    expect(await provider.hasObject(bucket, key)).toBe(false);

    await expect(provider.getObject(bucket, key)).rejects.toThrowError(NotFoundError);
  });

  it("supports virtual-hosted-style presigned URLs for standard AWS S3", async () => {
    const provider = new S3CompatibleStorageProvider({
      endpoint: "https://s3.ap-south-1.amazonaws.com",
      region: "ap-south-1",
      accessKeyId: "AKIA_VIRTUAL",
      secretAccessKey: "secret-virtual-key",
      forcePathStyle: false,
    });

    const url = await provider.getPresignedUrl(
      "jewelcore-prod-bucket",
      "kyc/pan-01.pdf",
      300,
      new Date("2026-12-04T12:00:00.000Z"),
    );

    const parsed = new URL(url);
    expect(parsed.origin).toBe("https://jewelcore-prod-bucket.s3.ap-south-1.amazonaws.com");
    expect(parsed.pathname).toBe("/kyc/pan-01.pdf");
    expect(parsed.searchParams.get("X-Amz-Date")).toBe("20261204T120000Z");
    expect(parsed.searchParams.get("X-Amz-Credential")).toBe(
      "AKIA_VIRTUAL/20261204/ap-south-1/s3/aws4_request",
    );
  });

  it("auto-selects InMemory vs S3 provider from environment configuration", () => {
    expect(createConfiguredStorageProvider({ NODE_ENV: "test" })).toBeInstanceOf(
      InMemoryObjectStorageProvider,
    );

    expect(
      createConfiguredStorageProvider({
        NODE_ENV: "production",
        STORAGE_ENDPOINT: "https://s3.ap-south-1.amazonaws.com",
        AWS_ACCESS_KEY_ID: "AKIA_TEST",
        AWS_SECRET_ACCESS_KEY: "secret",
      }),
    ).toBeInstanceOf(S3CompatibleStorageProvider);

    expect(() =>
      createConfiguredStorageProvider({
        NODE_ENV: "production",
        STORAGE_PROVIDER: "s3",
      }),
    ).toThrow(/STORAGE_PROVIDER=s3 requires/);
  });
});
