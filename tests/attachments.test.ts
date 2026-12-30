import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createClient, type InArgs } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp } from "../src/app.js";
import { SlateError, SlateService } from "../src/core/service.js";
import {
  R2AttachmentStore,
  S3AttachmentStore,
  WebDavAttachmentStore,
  assertValidStorageKey,
  detectImageFormat,
  generateStorageKey,
  resolveAttachmentStore,
  sanitizeFilename,
  sanitizeSafePathPrefix,
  type AttachmentStore,
  type R2BucketLike,
  type StorageRuntimeEnv,
} from "../src/core/storage.js";
import {
  CreateTaskSchema,
  ImportSnapshotSchema,
  MAX_ATTACHMENT_BYTES,
  MAX_IMPORT_ATTACHMENTS,
  STORAGE_KEY_REGEX,
  UpdateStorageConfigSchema,
  type ExportSnapshot,
  type SanitizedStorageConfig,
  type TaskBatchItem,
  type TaskBatchResult,
} from "../src/core/types.js";
import { ensureSchema, type SqlExecutor } from "../src/db/init.js";
import { schema, type SlateDb } from "../src/db/schema.js";
import { createLocalAttachmentStore } from "../src/node-storage.js";

type Upload = Awaited<ReturnType<SlateService["uploadTaskAttachment"]>>;
type StorageTest = Awaited<ReturnType<SlateService["testStorageConnection"]>>;
type ConfigResponse = { config: SanitizedStorageConfig };

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3]);
const contentBase64 = Buffer.from(png).toString("base64");
const bytes = (s: string) => new TextEncoder().encode(s);
const key = "2025/01/11111111-2222-3333-4444-555555555555.png";
const bearer = { Authorization: "Bearer test-token" };

class MemoryBucket implements R2BucketLike {
  objects = new Map<string, { data: Uint8Array; type: string }>();
  listLimit = 0;

  async put(key: string, data: Uint8Array, opts: { httpMetadata: { contentType: string } }) {
    this.objects.set(key, { data: data.slice(), type: opts.httpMetadata.contentType });
  }

  async get(key: string) {
    const object = this.objects.get(key);
    return object ? { body: new Response(object.data.slice()).body! } : null;
  }

  async delete(key: string) {
    this.objects.delete(key);
  }

  async list({ limit }: { limit: number }) {
    this.listLimit = limit;
    return { objects: [] };
  }
}

async function tempDir(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "wlp-attachments-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function setup(t: TestContext, storageEnv: StorageRuntimeEnv = {}) {
  const client = createClient({ url: "file::memory:" });
  t.after(() => client.close());
  const queries: string[] = [];
  const db = drizzle(client, {
    schema, logger: { logQuery: (sql) => queries.push(sql) },
  }) as unknown as SlateDb;
  const executor: SqlExecutor = {
    async execute(sql, args = []) {
      await client.execute({ sql, args: args as InArgs });
    },
    async query<T>(sql: string, args: readonly unknown[] = []) {
      return (await client.execute({ sql, args: args as InArgs })).rows as unknown as T[];
    },
    async batch(statements) {
      await client.batch(statements.map(({ sql, args = [] }) => ({ sql, args: args as InArgs })), "write");
    },
  };
  await ensureSchema(executor, db, client, { seedDemo: false });
  const service = new SlateService(db, executor, storageEnv);
  const task = await service.createTask(CreateTaskSchema.parse({ title: "Review screenshot" }));
  const path = `/api/tasks/${task.code}/attachments`;
  const app = createApp(() => ({
    db, executor, storageEnv, runtime: "node", token: "test-token",
    pbkdf2Iterations: 10_000, ensureReady: async () => {},
  }));

  const login = await app.request("/api/auth/setup", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "owner", password: "unit-test-password" }),
  });
  assert.equal(login.status, 200);
  const session = { Cookie: login.headers.get("Set-Cookie")!.split(";")[0] };
  async function request<T = unknown>(
    method: string, url: string, input?: unknown, status = 200,
    auth: Record<string, string> = session,
  ) {
    const res = await app.request(url, {
      method, headers: { "Content-Type": "application/json", ...auth },
      body: JSON.stringify(input),
    });
    const data = await res.json() as T;
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  }

  return { app, service, client, db, executor, task, path, request, session, queries };
}

function hasStatus(status: number) {
  return (error: unknown) => error instanceof SlateError && error.status === status;
}

async function rejectUnsafeKeys(store: AttachmentStore) {
  for (const unsafe of [
    "../private", "/etc/passwd", "../" + key, "/" + key, key.replace(".png", ".html"),
    key + "\x00", key + "\n", key.replace("/", "\\"), key.replace("2025", "%2e%2e"),
  ]) {
    assert.throws(() => assertValidStorageKey(unsafe), hasStatus(400));
    await assert.rejects(store.put(unsafe, png, "image/png"), hasStatus(400));
    await assert.rejects(store.get(unsafe), hasStatus(400));
    await assert.rejects(store.delete(unsafe), hasStatus(400));
  }
}

test("magic bytes decide the type, extension and acceptance independently of filename", async (t) => {
  const bucket = new MemoryBucket();
  const { service, task, request, path } = await setup(t, { r2Bucket: bucket });
  for (const [data, ext, contentType] of [
    [png, "png", "image/png"],
    [new Uint8Array([255, 216, 255]), "jpg", "image/jpeg"],
    [bytes("GIF87a"), "gif", "image/gif"],
    [bytes("GIF89a"), "gif", "image/gif"],
    [bytes("RIFFxxxxWEBP"), "webp", "image/webp"],
  ] as const) {
    assert.deepEqual(detectImageFormat(data), { contentType, ext });
    const { attachment } = await service.uploadTaskAttachment(task.code, { data, filename: "other.txt" });
    assert.equal(attachment.contentType, contentType);
    const latest = [...bucket.objects.keys()].at(-1)!;
    assert.ok(latest.endsWith("." + ext));
    assert.equal(bucket.objects.get(latest)?.type, contentType);
  }
  for (const data of [
    bytes("<svg/>"), bytes("<html>"), bytes("RIFFxxxxWEB"), bytes("GIF88a"),
    new Uint8Array([1, 2, 3]), png.slice(0, 7), new Uint8Array(),
  ]) {
    assert.equal(detectImageFormat(data), null);
    await request("POST", path, { filename: "safe.png", contentBase64: Buffer.from(data).toString("base64") }, 400);
  }
  await request("POST", path, { contentBase64: "bad###" }, 400);
  await request("POST", "/api/tasks/missing/attachments", { contentBase64 }, 404);
  await assert.rejects(service.uploadTaskAttachment(task.code, {
    data: new Uint8Array(MAX_ATTACHMENT_BYTES + 1),
  }), hasStatus(413));
  assert.equal(bucket.objects.size, 5);
});

test("path components, filenames, UTC keys and storage URLs are validated", () => {
  assert.equal(sanitizeSafePathPrefix(" /one/two/ "), "one/two");
  assert.equal(sanitizeSafePathPrefix(undefined), "");
  for (const raw of ["a..b", "a\\b", "a//b", "x?y", "x#y", "x\0y", "x\ny", "x/./y"]) {
    assert.throws(() => sanitizeSafePathPrefix(raw), hasStatus(400));
    assert.equal(UpdateStorageConfigSchema.safeParse({
      driver: "webdav", webdav: { url: "https://example.org", basePath: raw },
    }).success, false);
  }
  for (const url of ["file:///etc/passwd", "not a URL", "https://user:pass@example.org"]) {
    assert.equal(UpdateStorageConfigSchema.safeParse({ driver: "webdav", webdav: { url } }).success, false);
  }
  assert.equal(sanitizeFilename('..\\dir/ a"\rb\nc\0.png  ', "jpg"), "abc.png");
  assert.equal(sanitizeFilename(' \n" ', "webp"), "screenshot.webp");
  assert.equal(sanitizeFilename("a".repeat(150), "jpg").length, 120);
  const generated = generateStorageKey("jpg", new Date("2025-02-01T01:00:00+08:00"));
  assert.match(generated, STORAGE_KEY_REGEX);
  assert.ok(generated.startsWith("2025/01/") && generated.endsWith(".jpg"));
});

test("local storage isolates filenames, checks every key and supports idempotent deletes", async (t) => {
  const dir = await tempDir(t);
  const localStore = createLocalAttachmentStore(join(dir, "images"));
  await localStore.checkConnection();
  await rejectUnsafeKeys(localStore);
  const { service, task } = await setup(t, { localStore });
  const { attachment } = await service.uploadTaskAttachment(task.code, {
    data: png, filename: "../../etc/passwd.png",
  });
  assert.equal(attachment.filename, "passwd.png");
  const stored = (await service.exportSnapshot()).attachments![0];
  assert.match(stored.storageKey, STORAGE_KEY_REGEX);
  assert.deepEqual(new Uint8Array(await readFile(join(dir, "images", stored.storageKey))), png);
  assert.deepEqual(new Uint8Array(await localStore.get(stored.storageKey) as Uint8Array), png);
  await localStore.delete(stored.storageKey);
  await localStore.delete(stored.storageKey);
  assert.equal(await localStore.get(stored.storageKey), null);
});

test("local storage rejects symlinks at both directory levels, file symlinks and non-files", async (t) => {
  const dir = await tempDir(t);
  const outside = join(dir, "outside");
  await mkdir(outside);
  const target = join(outside, "protected");
  await writeFile(target, "original");
  for (const level of [0, 1, 2, 3]) {
    const root = join(dir, String(level));
    const store = createLocalAttachmentStore(root);
    const parts = key.split("/");
    await mkdir(join(root, ...parts.slice(0, Math.min(level, 2))), { recursive: true });
    if (level === 3) {
      await mkdir(join(root, key));
    } else {
      await symlink(level === 2 ? target : outside, join(root, ...parts.slice(0, level + 1)),
        level === 2 ? "file" : "dir");
    }
    await assert.rejects(store.get(key), /Unsafe attachment/);
    await assert.rejects(store.put(key, png, "image/png"), /Unsafe attachment/);
    await assert.rejects(store.delete(key), /Unsafe attachment/);
    assert.equal(await readFile(target, "utf8"), "original");
  }
});

test("R2 uses HTTP metadata, list limit one, stream reads and key validation", async () => {
  const bucket = new MemoryBucket();
  const store = new R2AttachmentStore(bucket);
  await rejectUnsafeKeys(store);
  await store.checkConnection();
  assert.equal(bucket.listLimit, 1);
  await store.put(key, png, "image/png");
  assert.equal(bucket.objects.get(key)?.type, "image/png");
  assert.deepEqual(new Uint8Array(await new Response(await store.get(key) as BodyInit).arrayBuffer()), png);
  await store.delete(key);
  assert.equal(await store.get(key), null);
});

interface StorageRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

async function mockServer(t: TestContext, options: { head?: number; options?: number } = {}) {
  const requests: StorageRequest[] = [];
  const objects = new Map<string, Buffer>();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const method = req.method!;
    const path = req.url!;
    requests.push({ method, path, headers: req.headers, body });
    switch (method) {
      case "HEAD":
        res.writeHead(options.head ?? 200).end();
        break;
      case "OPTIONS":
        res.writeHead(options.options ?? 200).end("private response");
        break;
      case "MKCOL":
        res.writeHead(path.endsWith("2025") ? 405 : 201).end();
        break;
      case "PUT":
        objects.set(path, body);
        res.writeHead(200).end();
        break;
      case "GET":
        if (path.includes("?list-type=")) res.writeHead(200).end("<ListBucketResult/>");
        else res.writeHead(objects.has(path) ? 200 : 404).end(objects.get(path));
        break;
      case "DELETE":
        res.writeHead(objects.delete(path) ? 204 : 404).end();
        break;
      default:
        res.writeHead(405).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { url: `http://127.0.0.1:${address.port}`, requests };
}

async function exerciseRemote(store: AttachmentStore) {
  await rejectUnsafeKeys(store);
  await store.checkConnection();
  await store.put(key, png, "image/png");
  const body = await store.get(key);
  assert.deepEqual(new Uint8Array(await new Response(body as BodyInit).arrayBuffer()), png);
  await store.delete(key);
  assert.equal(await store.get(key), null);
  await store.delete(key);
}

const s3Fields = {
  region: "test-region", accessKeyId: "example-access", bucket: "examples",
  forcePathStyle: true, prefix: "/screenshots/a b!/",
};

function verifySignature({ path, headers, body, method }: StorageRequest) {
  const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
  const timestamp = String(headers["x-amz-date"]);
  assert.match(timestamp, /^\d{8}T\d{6}Z$/);
  const date = timestamp.slice(0, 8);
  const scope = `${date}/test-region/s3/aws4_request`;
  const digest = hash(body);
  assert.equal(headers["x-amz-content-sha256"], digest);
  const [uri, query = ""] = path.split("?");
  const signed = "host;x-amz-content-sha256;x-amz-date";
  const canonical = [
    method, uri, query, `host:${headers.host}`, `x-amz-content-sha256:${digest}`,
    `x-amz-date:${timestamp}`, "", signed, digest,
  ].join("\n");
  let signingKey = Buffer.from("AWS4test-secret");
  for (const field of scope.split("/")) {
    signingKey = createHmac("sha256", signingKey).update(field).digest();
  }
  const input = ["AWS4-HMAC-SHA256", timestamp, scope, hash(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey).update(input).digest("hex");
  assert.equal(headers.authorization,
    `AWS4-HMAC-SHA256 Credential=example-access/${scope}, SignedHeaders=${signed}, Signature=${signature}`);
}

test("S3 signs actual payloads and encoded paths on every operation and handles missing objects", async (t) => {
  const { url, requests } = await mockServer(t);
  await exerciseRemote(new S3AttachmentStore({
    ...s3Fields, endpoint: url + "/s3", secretAccessKey: "test-secret",
  }));
  assert.deepEqual(requests.map((r) => r.method), ["HEAD", "PUT", "GET", "DELETE", "GET", "DELETE"]);
  assert.equal(requests[0].path, "/s3/examples");
  assert.equal(requests[1].headers["content-type"], "image/png");
  for (const request of requests.slice(1)) {
    assert.equal(request.path, `/s3/examples/screenshots/a%20b%21/${key}`);
  }
  requests.forEach(verifySignature);
});

test("S3 retries a failed HEAD with a signed, sorted list query", async (t) => {
  const { url, requests } = await mockServer(t, { head: 405 });
  const store = new S3AttachmentStore({ ...s3Fields, endpoint: url, secretAccessKey: "test-secret" });
  await store.checkConnection();
  assert.deepEqual(requests.map((r) => r.path), ["/examples", "/examples?list-type=2&max-keys=1"]);
  requests.forEach(verifySignature);
});

test("virtual-hosted S3 uses the bucket in the host and preserves the endpoint path", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    calls.push(url.href);
    assert.match(new Headers(init.headers).get("Authorization")!, /^AWS4-HMAC-SHA256 /);
    return new Response(null, { status: 204 });
  });
  const store = new S3AttachmentStore({
    ...s3Fields, endpoint: "https://storage.example.org:8443/api/", secretAccessKey: "test-secret",
    forcePathStyle: false, prefix: "",
  });
  await store.delete(key);
  assert.deepEqual(calls, [`https://examples.storage.example.org:8443/api/${key}`]);
});

test("WebDAV uses UTF-8 Basic auth, creates parents in order and streams the stored image", async (t) => {
  const { url, requests } = await mockServer(t);
  await exerciseRemote(new WebDavAttachmentStore({
    url: url + "/dav/", username: "测试", password: "päss", basePath: "/shared files/",
  }));
  const base = "/dav/shared%20files";
  assert.deepEqual(requests.map((r) => r.method),
    ["OPTIONS", "MKCOL", "MKCOL", "PUT", "GET", "DELETE", "GET", "DELETE"]);
  assert.deepEqual(requests.slice(0, 4).map((r) => r.path),
    [base, base + "/2025", base + "/2025/01", base + "/" + key]);
  assert.equal(requests[3].headers["content-type"], "image/png");
  for (const { headers } of requests) {
    assert.equal(headers.authorization, "Basic " + Buffer.from("测试:päss").toString("base64"));
  }
});

test("storage priority, explicit disable, environment secrets and managed config conflict", async (t) => {
  const env: StorageRuntimeEnv = {
    localStore: createLocalAttachmentStore(await tempDir(t)),
    r2Bucket: new MemoryBucket(),
  };
  assert.equal(resolveAttachmentStore({}).store, null);
  assert.equal(resolveAttachmentStore(env).store?.driver, "r2");
  assert.equal(resolveAttachmentStore(env, { driver: "local" }).store?.driver, "local");
  const { request, path } = await setup(t, env);
  const url = "/api/storage/config";
  env.WLP_STORAGE_DRIVER = "none";
  assert.deepEqual(await request("GET", "/api/storage/status", undefined, 200, bearer),
    { enabled: false, driver: null, maxBytes: MAX_ATTACHMENT_BYTES });
  assert.equal((await request<ConfigResponse>("GET", url)).config.managedByEnv, true);
  await request("PATCH", url, { driver: "local" }, 409);
  const disabled = await request<{ error: string }>("POST", path, { contentBase64 }, 503);
  assert.match(disabled.error, /not configured/);
  env.WLP_STORAGE_DRIVER = "auto";
  env.WLP_WEBDAV_URL = "https://dav.example.org/";
  env.WLP_WEBDAV_PASSWORD = "hidden-password";
  assert.equal((await request<ConfigResponse>("GET", url)).config.effectiveDriver, "webdav");
  Object.assign(env, {
    WLP_S3_ENDPOINT: "https://s3.example.org/", WLP_S3_BUCKET: "images",
    WLP_S3_ACCESS_KEY_ID: "example", WLP_S3_SECRET_ACCESS_KEY: "hidden-key",
  });
  const { config } = await request<ConfigResponse>("GET", url);
  assert.equal(config.managedByEnv, true);
  assert.equal(config.effectiveDriver, "s3");
  assert.equal(config.s3?.hasSecretAccessKey, true);
  assert.doesNotMatch(JSON.stringify(config), /hidden-/);
  await request("PATCH", url, { driver: "r2" }, 409);
});

test("storage config persists masked credentials, merges omitted secrets and tests without saving", async (t) => {
  const { url, requests } = await mockServer(t);
  const { request, app, session, service, db, executor } = await setup(t);
  const configPath = "/api/storage/config";
  const s3 = { ...s3Fields, endpoint: url };
  const webdav = { url: url + "/dav", username: "a" };
  await request<ConfigResponse>("PATCH", configPath, { driver: "s3", s3 }, 400);
  await request<ConfigResponse>("PATCH", configPath, { driver: "webdav" }, 400);
  const patch = await request<ConfigResponse>("PATCH", configPath, {
    driver: "s3", s3: { ...s3, secretAccessKey: "test-secret" },
    webdav: { ...webdav, password: "saved-password" },
  });
  assert.equal(patch.config.s3?.hasSecretAccessKey, true);
  assert.equal(patch.config.webdav?.hasPassword, true);
  assert.doesNotMatch(JSON.stringify(patch), /test-secret|saved-password/);
  const response = await app.request(configPath, { headers: session });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), patch);
  assert.deepEqual(await new SlateService(db, executor).getStorageConfig(), patch.config);
  await request<ConfigResponse>("PATCH", configPath, { driver: "s3", s3: { ...s3, prefix: "new" } });
  assert.equal((await request<StorageTest>("POST", "/api/storage/test")).ok, true);
  assert.equal((await request<StorageTest>("POST", "/api/storage/test", { driver: "s3", s3 })).ok, true);
  requests.forEach(verifySignature);
  await request<ConfigResponse>("PATCH", configPath, { driver: "webdav", webdav: { ...webdav, basePath: "images" } });
  const testResult = await request<StorageTest>("POST", "/api/storage/test", { driver: "webdav", webdav });
  assert.equal(testResult.ok, true);
  assert.equal(requests.at(-1)?.headers.authorization, "Basic " + btoa("a:saved-password"));
  assert.equal((await service.getStorageConfig()).webdav?.basePath, "images");
  assert.doesNotMatch(JSON.stringify(await request("GET", "/api/export")), /test-secret|saved-password|storageConfig/);
  const cleared = await request<ConfigResponse>("PATCH", configPath, {
    driver: "auto", s3: { ...s3, clearSecret: true }, webdav: { ...webdav, clearPassword: true },
  });
  assert.equal(cleared.config.s3?.hasSecretAccessKey, false);
  assert.equal(cleared.config.webdav?.hasPassword, false);
  const reset = await request<ConfigResponse>("PATCH", configPath, { driver: "auto", s3: null, webdav: null });
  assert.equal(reset.config.s3, null);
  assert.equal(reset.config.webdav, null);
});

test("failed WebDAV connection tests hide passwords and server responses", async (t) => {
  const { url } = await mockServer(t, { options: 401 });
  const { request } = await setup(t);
  const result = await request<StorageTest>("POST", "/api/storage/test", {
    webdav: { url, username: "u", password: "local-secret" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.driver, "webdav");
  assert.doesNotMatch(JSON.stringify(result), /local-secret|private response/);
});

test("storage administration and attachment deletion require sessions, uploads permit API keys", async (t) => {
  const { app, request, path, session } = await setup(t, { r2Bucket: new MemoryBucket() });
  const { key: apiKey } = await request<{ key: string }>("POST", "/api/keys", { name: "uploader" }, 201);
  assert.equal((await app.request(path)).status, 401);
  for (const auth of [bearer, { Authorization: `Bearer ${apiKey}` }]) {
    await request("GET", "/api/storage/config", undefined, 403, auth);
    await request("PATCH", "/api/storage/config", { driver: "auto" }, 403, auth);
    await request<StorageTest>("POST", "/api/storage/test", {}, 403, auth);
    const status = await request("GET", "/api/storage/status", undefined, 200, auth);
    assert.deepEqual(status, { enabled: true, driver: "r2", maxBytes: MAX_ATTACHMENT_BYTES });
    const { attachment, note } = await request<Upload>("POST", path, { contentBase64 }, 201, auth);
    assert.equal(note, null);
    assert.equal(attachment.filename, "screenshot.png");
    assert.equal((await app.request(attachment.url)).status, 401);
    await request("DELETE", attachment.url, undefined, 403, auth);
    assert.equal((await app.request(attachment.url, { headers: auth })).status, 200);
    await request("DELETE", attachment.url);
  }
  await request("GET", "/api/storage/config", undefined, 401, { ...session, Authorization: "Bearer bad" });
});

function formUpload(filename: string, data = png) {
  const body = new FormData();
  body.append("file", new Blob([data], { type: "text/html" }), "untrusted.html");
  body.append("filename", filename);
  body.append("note", "  Evidence  ");
  return body;
}

test("multipart is scoped to uploads, retains CSRF checks and enforces transport and image limits", async (t) => {
  const { app, path, session, task } = await setup(t, { r2Bucket: new MemoryBucket() });
  const blocked: Record<string, string>[] = [
    { Origin: "https://untrusted.example.org" }, { "Sec-Fetch-Site": "cross-site" },
  ];
  for (const headers of blocked) {
    const res = await app.request(path, {
      method: "POST", headers: { ...session, ...headers }, body: formUpload("file.png"),
    });
    assert.equal(res.status, 403);
  }
  for (const url of [`/api/tasks/${task.code}/notes`, "/api/storage/test", "/api/import", "/mcp"]) {
    const res = await app.request(url, { method: "POST", headers: session, body: formUpload("other") });
    assert.equal(res.status, 415);
  }
  const send = (body: FormData | string) => app.request(path, { method: "POST", headers: session, body });
  assert.equal((await send("wrong type")).status, 415);
  assert.equal((await send(new FormData())).status, 400);
  const large = new Uint8Array(MAX_ATTACHMENT_BYTES + 1);
  large.set(png);
  const ok = await send(formUpload("big.png", large.subarray(0, MAX_ATTACHMENT_BYTES)));
  assert.equal(ok.status, 201);
  assert.equal((await send(formUpload("too-big.png", large))).status, 413);
  const oversized = await send("x".repeat(12 * 1024 * 1024 + 1));
  assert.equal(oversized.status, 413);
});

test("multipart notes, binary response headers, task batch loading, ETags and deletion", async (t) => {
  const bucket = new MemoryBucket();
  const { app, service, task, path, request, session, queries } = await setup(t, { r2Bucket: bucket });
  const other = await service.createTask(CreateTaskSchema.parse({ title: "Second task" }));
  const before = await service.getWorkspaceProbe();
  const upload = await app.request(path, {
    method: "POST",
    headers: { ...session, Origin: "http://localhost", "Sec-Fetch-Site": "same-origin" },
    body: formUpload('../../etc/ev"idence.png'),
  });
  assert.equal(upload.status, 201);
  const { attachment, taskUpdatedAt, note } = await upload.json() as Upload;
  assert.ok(note);
  assert.ok(taskUpdatedAt > task.updatedAt);
  assert.equal(attachment.createdAt, taskUpdatedAt);
  assert.equal(note.createdAt, taskUpdatedAt);
  assert.equal(upload.headers.get("ETag"), `W/"${taskUpdatedAt}"`);
  assert.equal(attachment.contentType, "image/png");
  assert.equal(attachment.filename, "evidence.png");
  assert.equal(attachment.url, `/api/attachments/${attachment.id}`);
  assert.equal(attachment.sizeBytes, png.length);
  assert.equal(attachment.storageDriver, "r2");
  assert.equal("storageKey" in attachment, false);
  assert.equal(note.content, `Evidence\n\n![evidence.png](${attachment.url})`);
  const current = await service.getWorkspaceProbe();
  assert.notEqual(current.revision, before.revision);
  assert.deepEqual((await request<Pick<TaskBatchItem, "attachments">>("GET", path)).attachments, [attachment]);
  const detail = await request<TaskBatchItem>("GET", `/api/tasks/${task.code}`);
  assert.deepEqual(detail.attachments, [attachment]);
  assert.deepEqual(detail.notes, [note]);
  assert.equal(detail.task.updatedAt, taskUpdatedAt);
  queries.length = 0;
  const batch = await request<TaskBatchResult>("POST", "/api/tasks/batch", { codes: [other.code, task.code.toLowerCase()] });
  assert.deepEqual(batch.items[0].attachments, []);
  assert.deepEqual(batch.items[1], detail);
  assert.equal(queries.filter((q) => q.includes('from "task_attachments"')).length, 1);
  for (const download of [false, true]) {
    const res = await app.request(attachment.url + (download ? "?download=1" : ""), { headers: bearer });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Content-Type"), "image/png");
    assert.equal(res.headers.get("Content-Disposition"),
      `${download ? "attachment" : "inline"}; filename="evidence.png"`);
    assert.equal(res.headers.get("Cache-Control"), "private, max-age=31536000, immutable");
    assert.equal(res.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), png);
  }
  await request("DELETE", attachment.url);
  assert.equal(bucket.objects.size, 0);
  assert.ok((await service.getTask(task.code))!.task.updatedAt > taskUpdatedAt);
  assert.notEqual((await service.getWorkspaceProbe()).revision, current.revision);
  await request("GET", attachment.url, undefined, 404);
  await request("DELETE", attachment.url, undefined, 404);
  const nonAscii = await request<Upload>("POST", path, { filename: "测试.png", contentBase64 }, 201);
  const image = await app.request(nonAscii.attachment.url, { headers: session });
  assert.match(image.headers.get("Content-Disposition")!, /filename\*=UTF-8''%E6%B5%8B%E8%AF%95\.png/);
});

test("upload rolls back metadata, task and note on SQL failure and cleans the object", async (t) => {
  const bucket = new MemoryBucket();
  const { client, task, service } = await setup(t, { r2Bucket: bucket });
  await client.execute(`CREATE TRIGGER reject_note BEFORE INSERT ON task_notes
    BEGIN SELECT RAISE(ABORT, 'note rejected'); END`);
  await assert.rejects(service.uploadTaskAttachment(task.code, { data: png, note: "test" }), /note rejected/);
  assert.equal(bucket.objects.size, 0);
  assert.deepEqual(await service.getTask(task.code), { task, notes: [], attachments: [] });
});

test("attachment writes advance the task clock even across concurrent uploads and a future version", async (t) => {
  const { service, client, task } = await setup(t, { r2Bucket: new MemoryBucket() });
  const future = "2099-12-31T23:59:59.999Z";
  await client.execute({ sql: "UPDATE tasks SET updated_at = ?", args: [future] });
  const uploads = await Promise.all(["one", "two"].map((note) =>
    service.uploadTaskAttachment(task.code, { data: png, note })));
  const versions = uploads.map((u) => u.taskUpdatedAt).sort();
  assert.deepEqual(versions, ["2100-01-01T00:00:00.000Z", "2100-01-01T00:00:00.001Z"]);
  for (const result of uploads) {
    assert.equal(result.note?.createdAt, result.taskUpdatedAt);
    assert.equal(result.attachment.createdAt, result.taskUpdatedAt);
  }
  assert.equal((await service.getTask(task.code))!.task.updatedAt, versions[1]);
});

test("driver changes preserve reads and task/project cascades clean each recorded store", async (t) => {
  const bucket = new MemoryBucket();
  const localStore = createLocalAttachmentStore(await tempDir(t));
  const { service, task, client } = await setup(t, { r2Bucket: bucket, localStore });
  const second = await service.createTask(CreateTaskSchema.parse({ title: "Keep until project deletion" }));
  const { attachment } = await service.uploadTaskAttachment(task.code, { data: png });
  await service.uploadTaskAttachment(second.code, { data: png });
  await service.updateStorageConfig({ driver: "local" });
  await service.uploadTaskAttachment(second.code, { data: png });
  const localKey = (await service.exportSnapshot()).attachments!.find((a) => a.storageDriver === "local")!.storageKey;
  assert.ok(await localStore.get(localKey));
  assert.ok(await service.getAttachmentContent(attachment.id));
  await assert.rejects(service.deleteTask(task.code), hasStatus(409));
  assert.equal(bucket.objects.size, 2);
  await service.archiveTask(task.code);
  await client.execute(`CREATE TRIGGER reject_task BEFORE DELETE ON tasks
    BEGIN SELECT RAISE(ABORT, 'delete rejected'); END`);
  await assert.rejects(service.deleteTask(task.code), /delete rejected/);
  assert.equal(bucket.objects.size, 2);
  assert.equal((await service.listTaskAttachments(task.code)).length, 1);
  await client.execute("DROP TRIGGER reject_task");
  await service.deleteTask(task.code);
  assert.equal(bucket.objects.size, 1);
  assert.equal(await service.getAttachmentContent(attachment.id), null);
  await service.deleteProject(task.projectId);
  assert.equal(bucket.objects.size, 0);
  assert.equal(await localStore.get(localKey), null);
  assert.deepEqual((await service.exportSnapshot()).attachments, []);
});

test("import preflight rejects traversal, duplicate IDs or keys, invalid metadata and orphan references", async (t) => {
  const { service, task, request } = await setup(t, { r2Bucket: new MemoryBucket() });
  await service.uploadTaskAttachment(task.code, { data: png });
  const snapshot = await request<ExportSnapshot>("GET", "/api/export");
  const [item] = snapshot.attachments!;
  assert.match(item.storageKey, STORAGE_KEY_REGEX);
  assert.equal("url" in item, false);
  for (const attachments of [
    [{ ...item, storageKey: "../../../../etc/passwd" }],
    [{ ...item, sizeBytes: -1 }], [{ ...item, sizeBytes: 1.1 }],
    [{ ...item, contentType: "text/html" }], [{ ...item, storageDriver: "ftp" }],
    [{ ...item, taskCode: "missing" }], [item, { ...item, storageKey: key }],
    [item, { ...item, id: "duplicate-key" }],
  ]) {
    await request("POST", "/api/import", { ...snapshot, mode: "replace", attachments }, 400);
  }
  await request("POST", "/api/import", {
    mode: "merge", attachments: [{ ...item, id: "other" }],
  }, 409);
  assert.equal(ImportSnapshotSchema.shape.attachments.safeParse(
    new Array(MAX_IMPORT_ATTACHMENTS + 1).fill(item),
  ).success, false);
  assert.deepEqual((await service.exportSnapshot()).attachments, [item]);
  const { counts } = await request<{ counts: Record<string, number> }>("POST", "/api/import", { ...snapshot, mode: "replace" });
  assert.deepEqual(counts, { projects: 1, tasks: 1, attachments: 1, notes: 0, views: 0 });
  await request("POST", "/api/import", { attachments: [{ ...item, filename: "edited.png" }] });
  assert.equal((await service.listTaskAttachments(task.code))[0].filename, "edited.png");
  const before = await service.getWorkspaceProbe();
  await request("POST", "/api/import", { ...snapshot, mode: "replace", attachments: undefined });
  assert.deepEqual(await service.listTaskAttachments(task.code), []);
  assert.notEqual((await service.getWorkspaceProbe()).revision, before.revision);
});

test("MCP append_note accepts inline images and get_task returns them singly and in batches", async (t) => {
  const { request, task, service } = await setup(t, { r2Bucket: new MemoryBucket() });
  type RpcResponse = {
    result: {
      tools: { name: string; inputSchema: { properties: { image: { description: string } } } }[];
      content: { text: string }[];
      isError?: boolean;
    };
  };
  const rpc = (method: string, params = {}) => request<RpcResponse>("POST", "/mcp", {
    jsonrpc: "2.0", id: 1, method, params,
  }, 200, bearer);
  const { tools } = (await rpc("tools/list")).result;
  assert.equal(tools.length, 9);
  const image = tools.find((tool) => tool.name === "append_note")!.inputSchema.properties.image;
  assert.match(image.description, /wlp task attach/);
  const call = async (name: string, args: object, expectError = false) => {
    const { result } = await rpc("tools/call", { name, arguments: args });
    assert.equal(!!result.isError, expectError);
    return JSON.parse(result.content[0].text);
  };
  const { code } = task;
  const args = { code, content: "See screenshot", image: { filename: "example.png", contentBase64 } };
  const uploaded = await call("append_note", args);
  assert.equal(uploaded.note.content, `See screenshot\n\n![example.png](${uploaded.attachment.url})`);
  assert.equal(uploaded.taskUpdatedAt, uploaded.note.createdAt);
  const single = await call("get_task", { code });
  assert.deepEqual(single.attachments, [uploaded.attachment]);
  assert.deepEqual((await call("get_task", { codes: [code] })).items, [single]);
  await call("append_note", { ...args, image: { contentBase64: "@@@" } }, true);
  await call("append_note", { ...args, image: { contentBase64: btoa("<svg/>") } }, true);
  assert.equal((await service.getTask(code))!.notes.length, 1);
});

test("MCP accepts exactly 1.5 MiB plus JSON framing and refuses larger images and oversized plain calls", async (t) => {
  const { request, task, service } = await setup(t, { r2Bucket: new MemoryBucket() });
  const buffer = Buffer.alloc(1.5 * 1024 * 1024 + 1);
  buffer.set(png);
  const call = (args: object, status = 200) => request<{ result: { isError?: boolean } }>(
    "POST", "/mcp", {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "append_note", arguments: { code: task.code, content: "note", ...args } },
    }, status, bearer,
  );
  const ok = await call({ image: { contentBase64: buffer.subarray(0, -1).toString("base64") } });
  assert.equal(ok.result.isError, undefined);
  const oversized = await call({ image: { contentBase64: buffer.toString("base64") } });
  assert.equal(oversized.result.isError, true);
  await call({ content: "x".repeat(2 * 1024 * 1024) }, 413);
  assert.equal((await service.getTask(task.code))!.attachments.length, 1);
});

test("saved drivers fall back after a runtime change, explicit tests check only the requested driver", async (t) => {
  const bucket = new MemoryBucket();
  const { service } = await setup(t, { r2Bucket: bucket });
  const config = await service.updateStorageConfig({ driver: "local" });
  assert.equal(config.driver, "local");
  assert.equal(config.effectiveDriver, "r2");
  assert.equal((await service.testStorageConnection({ driver: "local" })).ok, false);
  assert.equal(bucket.listLimit, 0);
  assert.equal((await service.testStorageConnection()).ok, true);
  assert.equal(bucket.listLimit, 1);
});

test("a concurrent unarchive protects the task, dependency, attachment and note in the delete batch", async (t) => {
  const bucket = new MemoryBucket();
  const { service, task, executor, db } = await setup(t, { r2Bucket: bucket });
  const child = await service.createTask(CreateTaskSchema.parse({ title: "Child", dependsOn: [task.code] }));
  await service.uploadTaskAttachment(task.code, { data: png, note: "keep" });
  await service.archiveTask(task.code);
  const racing = new SlateService(db, {
    ...executor,
    async batch(statements) {
      await service.archiveTask(task.code, false);
      await executor.batch(statements);
    },
  }, { r2Bucket: bucket });
  await assert.rejects(racing.deleteTask(task.code), hasStatus(409));
  const retained = await service.getTask(task.code);
  assert.equal(retained?.task.archivedAt, null);
  assert.equal(retained?.notes.length, 1);
  assert.equal(retained?.attachments.length, 1);
  assert.deepEqual((await service.getTask(child.code))!.task.dependsOn, [task.code]);
  assert.equal(bucket.objects.size, 1);
});

test("failed remote cleanup does not undo committed deletion or skip remaining objects", async (t) => {
  const bucket = new MemoryBucket();
  const { service, task } = await setup(t, { r2Bucket: bucket });
  await service.uploadTaskAttachment(task.code, { data: png });
  await service.uploadTaskAttachment(task.code, { data: png });
  const failedKey = [...bucket.objects.keys()][0];
  bucket.delete = async (key) => {
    if (key === failedKey) throw new Error("offline");
    bucket.objects.delete(key);
  };
  await service.deleteProject(task.projectId);
  assert.deepEqual([...bucket.objects.keys()], [failedKey]);
  assert.deepEqual((await service.exportSnapshot()).attachments, []);
});
