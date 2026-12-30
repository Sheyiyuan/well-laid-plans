import {
  MAX_ATTACHMENT_BYTES,
  S3ConfigInputSchema,
  SafePathPrefixSchema,
  SlateError,
  STORAGE_DRIVERS,
  STORAGE_KEY_REGEX,
  WebDavConfigInputSchema,
  type AttachmentMimeType,
  type S3ConfigInput,
  type SanitizedStorageConfig,
  type StorageDriver,
  type TestStorageConfigInput,
  type UpdateStorageConfigInput,
} from "./types.js";

type ImageExtension = "png" | "jpg" | "webp" | "gif";
export type AttachmentBody = ReadableStream<Uint8Array> | Uint8Array;

export interface AttachmentStore {
  readonly driver: StorageDriver;
  put(key: string, data: Uint8Array, contentType: AttachmentMimeType): Promise<void>;
  get(key: string): Promise<AttachmentBody | null>;
  delete(key: string): Promise<void>;
  checkConnection(): Promise<void>;
}

export function assertValidStorageKey(key: string): void {
  if (!STORAGE_KEY_REGEX.test(key)) {
    throw new SlateError("Invalid attachment storage key", 400);
  }
}

export function sanitizeSafePathPrefix(raw?: string): string {
  const result = SafePathPrefixSchema.safeParse(raw ?? "");
  if (!result.success) throw new SlateError("Invalid storage path", 400);
  return result.data;
}

export function detectImageFormat(bytes: Uint8Array): {
  contentType: AttachmentMimeType;
  ext: ImageExtension;
} | null {
  const matches = (offset: number, signature: string) => {
    for (let i = 0; i < signature.length; i++) {
      if (bytes[offset + i] !== signature.charCodeAt(i)) return false;
    }
    return true;
  };
  if (matches(0, "\x89PNG\r\n\x1a\n")) return { contentType: "image/png", ext: "png" };
  if (matches(0, "\xff\xd8\xff")) return { contentType: "image/jpeg", ext: "jpg" };
  if (matches(0, "GIF87a") || matches(0, "GIF89a")) {
    return { contentType: "image/gif", ext: "gif" };
  }
  if (matches(0, "RIFF") && matches(8, "WEBP")) {
    return { contentType: "image/webp", ext: "webp" };
  }
  return null;
}

export function sanitizeFilename(raw: string | undefined, fallbackExt: string): string {
  const name = (raw ?? "").split(/[/\\]/).pop()!
    .replace(/["\x00-\x1f\x7f-\x9f]/g, "").trim().slice(0, 120)
    .replace(/[\ud800-\udfff]/gu, "");
  return name && name !== "." && name !== ".." ? name : `screenshot.${fallbackExt}`;
}

export function generateStorageKey(ext: ImageExtension, now = new Date()): string {
  const year = String(now.getUTCFullYear()).padStart(4, "0");
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}/${month}/${crypto.randomUUID().toLowerCase()}.${ext}`;
}

export function decodeAttachmentBase64(value: string, maxBytes = MAX_ATTACHMENT_BYTES): Uint8Array {
  if (value.length > 4 * Math.ceil(maxBytes / 3)) {
    throw new SlateError("Attachment exceeds the size limit", 413);
  }
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new SlateError("Invalid base64 image data", 400);
  }
  if (binary.length > maxBytes) throw new SlateError("Attachment exceeds the size limit", 413);
  const data = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i);
  return data;
}

export interface R2BucketLike {
  put(key: string, value: Uint8Array, options: { httpMetadata: { contentType: string } }): Promise<unknown>;
  get(key: string): Promise<{ body: AttachmentBody } | null>;
  delete(key: string): Promise<unknown>;
  list(options: { limit: number }): Promise<unknown>;
}

export class R2AttachmentStore implements AttachmentStore {
  readonly driver = "r2";

  constructor(private readonly bucket: R2BucketLike) {}

  async put(key: string, data: Uint8Array, contentType: AttachmentMimeType): Promise<void> {
    assertValidStorageKey(key);
    await this.bucket.put(key, data, { httpMetadata: { contentType } });
  }

  async get(key: string): Promise<AttachmentBody | null> {
    assertValidStorageKey(key);
    return (await this.bucket.get(key))?.body ?? null;
  }

  async delete(key: string): Promise<void> {
    assertValidStorageKey(key);
    await this.bucket.delete(key);
  }

  async checkConnection(): Promise<void> {
    await this.bucket.list({ limit: 1 });
  }
}

const encoder = new TextEncoder();

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
}

async function sha256(data: Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", data as BufferSource));
}

async function hmac(key: BufferSource, message: string): Promise<ArrayBuffer> {
  const signingKey = await crypto.subtle.importKey(
    "raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return crypto.subtle.sign("HMAC", signingKey, encoder.encode(message));
}

function encodeSegment(part: string): string {
  return encodeURIComponent(part).replace(/[!'()*]/g, (c) =>
    "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

function storageUrl(endpoint: string, ...paths: string[]): URL {
  const url = new URL(endpoint);
  const base = url.pathname.replace(/\/+$/, "").split("/").map(decodeURIComponent);
  const segments = paths.filter(Boolean).flatMap((s) => s.split("/"));
  url.pathname = [...base, ...segments].map(encodeSegment).join("/") || "/";
  return url;
}

async function requireStatus(res: Response, statuses?: number[]): Promise<void> {
  await res.body?.cancel();
  if (statuses ? !statuses.includes(res.status) : res.status >= 400) {
    throw new SlateError(`Storage request failed (HTTP ${res.status})`, 503);
  }
}

async function readObject(res: Response): Promise<AttachmentBody | null> {
  if (res.status === 200) return res.body ?? new Uint8Array();
  await requireStatus(res, [404]);
  return null;
}

type S3Config = NonNullable<UpdateStorageConfigInput["s3"]>;
type WebDavConfig = NonNullable<UpdateStorageConfigInput["webdav"]>;

export class S3AttachmentStore implements AttachmentStore {
  readonly driver = "s3";
  private readonly config: S3Config;

  constructor(config: S3ConfigInput) {
    this.config = S3ConfigInputSchema.parse(config);
    if (!this.config.secretAccessKey) throw new SlateError("S3 secret access key required", 400);
    if (!this.config.forcePathStyle && !/^[a-z0-9][a-z0-9.-]*$/i.test(this.config.bucket)) {
      throw new SlateError("Invalid virtual-hosted S3 bucket", 400);
    }
  }

  private async request(
    method: "GET" | "HEAD" | "PUT" | "DELETE",
    options: {
      key?: string;
      data?: Uint8Array;
      contentType?: AttachmentMimeType;
      query?: Record<string, string>;
    } = {},
  ): Promise<Response> {
    const { key, data, contentType, query = {} } = options;
    const { endpoint, bucket, prefix, forcePathStyle, region, accessKeyId, secretAccessKey } = this.config;
    const url = storageUrl(endpoint, forcePathStyle ? bucket : "", key ? prefix ?? "" : "", key ?? "");
    if (!forcePathStyle) url.hostname = `${bucket}.${url.hostname}`;
    const canonicalQuery = Object.entries(query)
      .map(([name, value]) => `${encodeSegment(name)}=${encodeSegment(value)}`)
      .sort().join("&");
    url.search = canonicalQuery;

    const timestamp = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const date = timestamp.slice(0, 8);
    const scope = `${date}/${region}/s3/aws4_request`;
    const digest = await sha256(data ?? new Uint8Array());
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
    const canonicalHeaders = `host:${url.host}\nx-amz-content-sha256:${digest}\nx-amz-date:${timestamp}\n`;
    const canonicalRequest = [
      method, url.pathname, canonicalQuery, canonicalHeaders, signedHeaders, digest,
    ].join("\n");
    const algorithm = "AWS4-HMAC-SHA256";
    const stringToSign = [
      algorithm, timestamp, scope, await sha256(encoder.encode(canonicalRequest)),
    ].join("\n");
    const dateKey = await hmac(encoder.encode(`AWS4${secretAccessKey}`), date);
    const regionKey = await hmac(dateKey, region);
    const serviceKey = await hmac(regionKey, "s3");
    const signingKey = await hmac(serviceKey, "aws4_request");
    const signature = hex(await hmac(signingKey, stringToSign));
    const headers = new Headers({
      "x-amz-date": timestamp,
      "x-amz-content-sha256": digest,
      Authorization: `${algorithm} Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    });
    if (contentType) headers.set("Content-Type", contentType);
    return fetch(url, { method, headers, body: data as BodyInit | undefined, redirect: "manual" });
  }

  async put(key: string, data: Uint8Array, contentType: AttachmentMimeType): Promise<void> {
    assertValidStorageKey(key);
    await requireStatus(await this.request("PUT", { key, data, contentType }), [200, 201, 204]);
  }

  async get(key: string): Promise<AttachmentBody | null> {
    assertValidStorageKey(key);
    return readObject(await this.request("GET", { key }));
  }

  async delete(key: string): Promise<void> {
    assertValidStorageKey(key);
    await requireStatus(await this.request("DELETE", { key }), [200, 204, 404]);
  }

  async checkConnection(): Promise<void> {
    const head = await this.request("HEAD");
    if (head.status === 200) return;
    const list = await this.request("GET", {
      query: { "list-type": "2", "max-keys": "1" },
    });
    await requireStatus(list, [200]);
  }
}

export class WebDavAttachmentStore implements AttachmentStore {
  readonly driver = "webdav";
  private readonly config: WebDavConfig;
  private readonly authorization?: string;

  constructor(config: WebDavConfig) {
    this.config = WebDavConfigInputSchema.parse(config);
    if (config.username || config.password) {
      const bytes = encoder.encode(`${config.username ?? ""}:${config.password ?? ""}`);
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      this.authorization = `Basic ${btoa(binary)}`;
    }
  }

  private request(method: string, path: string, body?: Uint8Array, contentType?: string) {
    const url = storageUrl(this.config.url, this.config.basePath ?? "", path);
    const headers = new Headers();
    if (this.authorization) headers.set("Authorization", this.authorization);
    if (contentType) headers.set("Content-Type", contentType);
    return fetch(url, { method, headers, body: body as BodyInit | undefined, redirect: "manual" });
  }

  async put(key: string, data: Uint8Array, contentType: AttachmentMimeType): Promise<void> {
    assertValidStorageKey(key);
    const [year, month] = key.split("/");
    for (const path of [year, `${year}/${month}`]) {
      await requireStatus(await this.request("MKCOL", path), [200, 201, 204, 301, 405, 409]);
    }
    await requireStatus(await this.request("PUT", key, data, contentType), [200, 201, 204]);
  }

  async get(key: string): Promise<AttachmentBody | null> {
    assertValidStorageKey(key);
    return readObject(await this.request("GET", key));
  }

  async delete(key: string): Promise<void> {
    assertValidStorageKey(key);
    await requireStatus(await this.request("DELETE", key), [200, 204, 404]);
  }

  async checkConnection(): Promise<void> {
    await requireStatus(await this.request("OPTIONS", ""));
  }
}

const STORAGE_VARIABLE_NAMES = [
  "WLP_STORAGE_DRIVER",
  "WLP_S3_ENDPOINT",
  "WLP_S3_BUCKET",
  "WLP_S3_REGION",
  "WLP_S3_ACCESS_KEY_ID",
  "WLP_S3_SECRET_ACCESS_KEY",
  "WLP_S3_PREFIX",
  "WLP_S3_FORCE_PATH_STYLE",
  "WLP_WEBDAV_URL",
  "WLP_WEBDAV_USERNAME",
  "WLP_WEBDAV_PASSWORD",
  "WLP_WEBDAV_BASE_PATH",
] as const;

export type StorageVariables = Partial<Record<(typeof STORAGE_VARIABLE_NAMES)[number], string>>;

export function storageVariables(env: StorageVariables | Record<string, string | undefined>): StorageVariables {
  const result: StorageVariables = {};
  for (const name of STORAGE_VARIABLE_NAMES) result[name] = env[name];
  return result;
}

export interface StorageRuntimeEnv extends StorageVariables {
  r2Bucket?: R2BucketLike;
  localStore?: AttachmentStore;
}

export interface StoredStorageConfig {
  driver: UpdateStorageConfigInput["driver"];
  s3?: Omit<S3Config, "clearSecret"> | null;
  webdav?: Omit<WebDavConfig, "clearPassword"> | null;
}

export function mergeStorageConfig(
  saved: StoredStorageConfig,
  input: TestStorageConfigInput,
): StoredStorageConfig {
  let { s3, webdav } = saved;
  if (input.s3 === null) {
    s3 = null;
  } else if (input.s3) {
    const { clearSecret, secretAccessKey, ...fields } = input.s3;
    s3 = {
      ...fields,
      secretAccessKey: clearSecret ? undefined : secretAccessKey ?? saved.s3?.secretAccessKey,
    };
  }
  if (input.webdav === null) {
    webdav = null;
  } else if (input.webdav) {
    const { clearPassword, password, ...fields } = input.webdav;
    webdav = {
      ...fields,
      password: clearPassword ? undefined : password ?? saved.webdav?.password,
    };
  }
  return { driver: input.driver ?? saved.driver, s3, webdav };
}

function configuredStorage(env: StorageRuntimeEnv, saved: StoredStorageConfig) {
  const mode = env.WLP_STORAGE_DRIVER?.trim().toLowerCase();
  const explicit = Boolean(mode && mode !== "auto");
  const envS3 = env.WLP_S3_ENDPOINT ? S3ConfigInputSchema.safeParse({
    endpoint: env.WLP_S3_ENDPOINT,
    bucket: env.WLP_S3_BUCKET,
    region: env.WLP_S3_REGION || "auto",
    accessKeyId: env.WLP_S3_ACCESS_KEY_ID,
    secretAccessKey: env.WLP_S3_SECRET_ACCESS_KEY,
    prefix: env.WLP_S3_PREFIX,
    forcePathStyle: !/^(false|0)$/i.test(env.WLP_S3_FORCE_PATH_STYLE ?? ""),
  }) : null;
  const envDav = env.WLP_WEBDAV_URL ? WebDavConfigInputSchema.safeParse({
    url: env.WLP_WEBDAV_URL,
    username: env.WLP_WEBDAV_USERNAME,
    password: env.WLP_WEBDAV_PASSWORD,
    basePath: env.WLP_WEBDAV_BASE_PATH,
  }) : null;
  const managedByEnv = explicit || !!envS3 || !!envDav;
  // Fail closed for "none" and invalid explicit server settings.
  const selected = explicit ? STORAGE_DRIVERS.find((d) => d === mode)
    : envS3 ? "s3" : envDav ? "webdav" : saved.driver;
  return {
    managedByEnv,
    selected,
    s3: envS3 ? envS3.data : saved.s3,
    webdav: envDav ? envDav.data : saved.webdav,
  };
}

function storeForDriver(
  driver: StorageDriver,
  env: StorageRuntimeEnv,
  config: ReturnType<typeof configuredStorage>,
): AttachmentStore | null {
  if (!config.selected) return null;
  switch (driver) {
    case "r2":
      return env.r2Bucket ? new R2AttachmentStore(env.r2Bucket) : null;
    case "local":
      return env.localStore ?? null;
    case "s3":
      return config.s3?.secretAccessKey ? new S3AttachmentStore(config.s3) : null;
    case "webdav":
      return config.webdav ? new WebDavAttachmentStore(config.webdav) : null;
  }
}

export function resolveStoreForDriver(
  driver: StorageDriver,
  env: StorageRuntimeEnv = {},
  saved: StoredStorageConfig = { driver: "auto" },
): AttachmentStore | null {
  return storeForDriver(driver, env, configuredStorage(env, saved));
}

export function resolveAttachmentStore(
  env: StorageRuntimeEnv = {},
  saved: StoredStorageConfig = { driver: "auto" },
): { store: AttachmentStore | null; config: SanitizedStorageConfig } {
  const configured = configuredStorage(env, saved);
  const { selected, managedByEnv, s3, webdav } = configured;
  const availableBuiltins: StorageDriver[] = [];
  if (env.r2Bucket) availableBuiltins.push("r2");
  if (env.localStore) availableBuiltins.push("local");
  let store = selected && selected !== "auto" ? storeForDriver(selected, env, configured) : null;
  // A saved configuration can outlive its binding when moving between runtimes.
  // An explicit server override, including "none", always takes precedence.
  if (!store && !managedByEnv && availableBuiltins.length) {
    store = storeForDriver(availableBuiltins[0], env, configured);
  }
  return {
    store,
    config: {
      driver: selected ?? "auto",
      effectiveDriver: store?.driver ?? null,
      enabled: store !== null,
      managedByEnv,
      availableBuiltins,
      maxBytes: MAX_ATTACHMENT_BYTES,
      s3: s3 ? {
        endpoint: s3.endpoint,
        region: s3.region,
        bucket: s3.bucket,
        accessKeyId: s3.accessKeyId,
        hasSecretAccessKey: !!s3.secretAccessKey,
        prefix: s3.prefix ?? "",
        forcePathStyle: s3.forcePathStyle,
      } : null,
      webdav: webdav ? {
        url: webdav.url,
        username: webdav.username ?? "",
        hasPassword: !!webdav.password,
        basePath: webdav.basePath ?? "",
      } : null,
    },
  };
}
