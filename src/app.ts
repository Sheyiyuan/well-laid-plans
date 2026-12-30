import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { SqlExecutor } from "./db/init.js";
import type { SlateDb } from "./db/schema.js";
import {
  AuthService,
  LoginRateLimiter,
  buildClearSessionCookie,
  buildSessionCookie,
  isHttpsRequest,
  type AuthResult,
} from "./core/auth.js";
import { parseCsvParam } from "./core/logic.js";
import { SlateError, SlateService } from "./core/service.js";
import { decodeAttachmentBase64, sanitizeFilename, type StorageRuntimeEnv } from "./core/storage.js";
import {
  BUCKETS,
  BatchGetTasksSchema,
  CreateNoteSchema,
  CreateProjectSchema,
  CreateTaskSchema,
  CreateViewSchema,
  ImportSnapshotSchema,
  MAX_ATTACHMENT_BYTES,
  MAX_BATCH_TASK_CODES,
  PRIORITIES,
  QUADRANTS,
  TASK_TYPES,
  URGENCIES,
  TestStorageConfigSchema,
  UpdateSettingsSchema,
  UpdateStorageConfigSchema,
  UpdateTaskSchema,
  type ArchivedMode,
  type TaskFilter,
} from "./core/types.js";
import { handleMcpPost, MCP_BODY_LIMIT_BYTES } from "./mcp.js";

export interface RuntimeContext {
  db: SlateDb;
  executor: SqlExecutor;
  ensureReady: () => Promise<void>;
  token?: string;
  authDisabled?: boolean;
  allowedOrigins?: string[];
  trustProxy?: boolean;
  pbkdf2Iterations?: number;
  passwordPepper?: string;
  storageEnv?: StorageRuntimeEnv;
  runtime: "cloudflare-workers" | "node";
}

export function parseAllowedOrigins(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export type AppEnv<E extends object> = {
  Bindings: E;
  Variables: {
    auth?: AuthResult;
  };
};

export type RuntimeResolver<E extends object> = (
  c: Context<AppEnv<E>>,
) => RuntimeContext;

const DEFAULT_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
const ATTACHMENT_BODY_LIMIT_BYTES = 12 * 1024 * 1024;
const IMPORT_BODY_LIMIT_BYTES = 16 * 1024 * 1024;
const MAX_TASK_LIST_LIMIT = 500;
const MUTATION_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

const SetupSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(6).max(256),
});

const LoginSchema = z.object({
  username: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(256),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(6).max(256),
});

const CreateApiKeySchema = z.object({
  name: z.string().trim().min(1).max(80),
});

const PUBLIC_API_PATHS = new Set([
  "/api/health",
  "/api/auth/status",
  "/api/auth/setup",
  "/api/auth/login",
]);

function parseBoolParam(value: string | undefined): boolean {
  if (!value) return false;
  const lower = value.trim().toLowerCase();
  return lower === "true" || lower === "1";
}

function formatTaskEtag(updatedAt: string): string {
  return `W/"${updatedAt}"`;
}

function parseIfMatchHeader(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "*") return undefined;
  if (!trimmed) {
    throw new SlateError("Invalid If-Match header", 400);
  }
  let value = trimmed;
  if (/^W\//i.test(value)) {
    value = value.slice(2).trim();
  }
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1);
  }
  const clean = value.trim();
  if (!clean) {
    throw new SlateError("Invalid If-Match header", 400);
  }
  return clean;
}

function parseStrictEnumCsv<T extends string>(
  paramName: string,
  value: string | undefined,
  allowed: readonly T[],
): T[] | undefined {
  if (value === undefined) return undefined;
  const items = parseCsvParam(value);
  if (!items) return undefined;
  const out: T[] = [];
  for (const item of items) {
    if (!(allowed as readonly string[]).includes(item)) {
      throw new SlateError(
        `Invalid ${paramName} value '${item}'. Allowed: ${allowed.join(", ")}`,
        400,
      );
    }
    out.push(item as T);
  }
  return out;
}

function parseStrictArchivedMode(value: string | undefined): ArchivedMode {
  if (!value) {
    return "exclude";
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed === "exclude") {
    return "exclude";
  }
  if (trimmed === "only") {
    return "only";
  }
  if (trimmed === "include" || trimmed === "all") {
    return "include";
  }
  throw new SlateError(
    `Invalid archived value '${trimmed}'. Allowed: exclude, only, include`,
    400,
  );
}

function parseStrictUpdatedSince(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!Number.isFinite(Date.parse(trimmed))) {
    throw new SlateError(
      `Invalid updatedSince timestamp '${trimmed}'. Expected an ISO-8601 date string.`,
      400,
    );
  }
  return trimmed;
}

function parseOptionalIntParam(
  paramName: string,
  raw: string | undefined,
  min: number,
  max?: number,
): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) {
    throw new SlateError(
      `Invalid ${paramName} value '${trimmed}'. Expected an integer.`,
      400,
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || (max !== undefined && parsed > max)) {
    const range = max !== undefined ? `${min}..${max}` : `>= ${min}`;
    throw new SlateError(
      `Invalid ${paramName} value '${trimmed}'. Expected an integer in range ${range}.`,
      400,
    );
  }
  return parsed;
}

function parseMultiCsvParam(values: string[] | undefined): string[] | undefined {
  if (!values || values.length === 0) return undefined;
  const out = values.flatMap((value) => parseCsvParam(value) ?? []);
  return out.length > 0 ? out : undefined;
}

function parseTagQuery(c: Context): string[] | undefined {
  const combined = [
    ...(c.req.queries("tag") ?? []),
    ...(c.req.queries("tags") ?? []),
  ];
  const tags = parseMultiCsvParam(combined);
  return tags && [...new Set(tags)];
}

function parseCodeQuery(c: Context): string[] | undefined {
  const codes = c.req.queries("codes");
  const code = c.req.queries("code");
  if (!codes || !code) return parseMultiCsvParam(codes ?? code);

  // Keep the original request order when the two aliases are interleaved.
  const values: string[] = [];
  new URL(c.req.url).searchParams.forEach((value, key) => {
    if (key === "codes" || key === "code") values.push(value);
  });
  return parseMultiCsvParam(values);
}

function parseTaskFilterFromQuery(c: Context): TaskFilter {
  return {
    codes: parseCodeQuery(c),
    projectId: parseCsvParam(c.req.query("projectId")),
    bucket: parseStrictEnumCsv("bucket", c.req.query("bucket"), BUCKETS),
    tags: parseTagQuery(c),
    type: parseStrictEnumCsv("type", c.req.query("type"), TASK_TYPES),
    quadrant: parseStrictEnumCsv("quadrant", c.req.query("quadrant"), QUADRANTS),
    priority: parseStrictEnumCsv("priority", c.req.query("priority"), PRIORITIES),
    urgency: parseStrictEnumCsv("urgency", c.req.query("urgency"), URGENCIES),
    epic: parseCsvParam(c.req.query("epic")),
    unblockedOnly: parseBoolParam(c.req.query("unblockedOnly")),
    archived: parseStrictArchivedMode(c.req.query("archived")),
    updatedSince: parseStrictUpdatedSince(c.req.query("updatedSince")),
    q: c.req.query("q") || undefined,
  };
}

function extractClientIp(c: Context, trustProxy: boolean): string | null {
  if (trustProxy) {
    const cfIp = c.req.header("cf-connecting-ip")?.trim();
    if (cfIp) return cfIp;
    const forwardedFor = c.req.header("x-forwarded-for");
    if (forwardedFor) {
      const first = forwardedFor.split(",")[0]?.trim();
      if (first) return first;
    }
    const realIp = c.req.header("x-real-ip")?.trim();
    if (realIp) return realIp;
  }
  const envObj = c.env as
    | { incoming?: { socket?: { remoteAddress?: string } } }
    | undefined;
  const socketIp = envObj?.incoming?.socket?.remoteAddress?.trim();
  return socketIp || null;
}

function requireSession<E extends object>(c: Context<AppEnv<E>>): AuthResult {
  const auth = c.get("auth");
  if (!auth?.authenticated) {
    throw new SlateError("Unauthorized", 401);
  }
  if (!auth.authDisabled && auth.authMethod !== "session") {
    throw new SlateError("Session authentication required", 403);
  }
  return auth;
}

function createStrictCors<E extends object>(
  resolveRuntime: RuntimeResolver<E>,
  opts: { allowMethods: readonly string[]; allowHeaders: readonly string[] },
): MiddlewareHandler<AppEnv<E>> {
  const methodsHeader = opts.allowMethods.join(", ");
  const headersHeader = opts.allowHeaders.join(", ");

  return async (c, next) => {
    const origin = c.req.header("Origin")?.trim() ?? "";
    const rt = resolveRuntime(c);
    const allowed =
      origin.length > 0 && Boolean(rt.allowedOrigins?.includes(origin));

    if (c.req.method === "OPTIONS") {
      const headers = new Headers();
      headers.append("Vary", "Origin");
      if (allowed) {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Access-Control-Allow-Credentials", "true");
        headers.set("Access-Control-Allow-Methods", methodsHeader);
        headers.set("Access-Control-Allow-Headers", headersHeader);
        headers.set("Access-Control-Max-Age", "600");
      }
      return new Response(null, { status: 204, headers });
    }

    await next();

    c.header("Vary", "Origin", { append: true });
    if (allowed) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Credentials", "true");
    }
  };
}

async function readJsonBody(c: Context, allowEmpty = false): Promise<unknown> {
  try {
    if (allowEmpty) {
      const raw = await c.req.text();
      return raw.trim() ? JSON.parse(raw) : {};
    }
    return await c.req.json();
  } catch {
    throw new SlateError("Invalid JSON body", 400);
  }
}

function resolveRequestOrigins(c: Context, trustProxy: boolean): Set<string> {
  const origins = new Set<string>();
  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(c.req.url);
    origins.add(parsedUrl.origin);
  } catch {
    // ignore malformed URL
  }
  if (trustProxy) {
    const fwdHost =
      c.req.header("x-forwarded-host")?.split(",")[0]?.trim() ||
      c.req.header("host")?.split(",")[0]?.trim() ||
      parsedUrl?.host;
    const fwdProto =
      c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() ||
      parsedUrl?.protocol.replace(/:$/, "").toLowerCase();
    if (fwdHost && (fwdProto === "http" || fwdProto === "https")) {
      try {
        origins.add(new URL(`${fwdProto}://${fwdHost}`).origin);
      } catch {
        // ignore malformed forwarded host
      }
    }
  }
  return origins;
}

function mediaType(c: Context): string {
  return (c.req.header("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
}

function isAttachmentUpload(c: Context): boolean {
  return c.req.method === "POST" && /^\/api\/tasks\/[^/]+\/attachments$/.test(c.req.path);
}

const UploadFields = z.object({
  filename: z.string().optional(),
  note: z.string().optional(),
});
const JsonAttachment = UploadFields.extend({ contentBase64: z.string() });

async function readAttachment(c: Context) {
  if (mediaType(c) === "application/json") {
    const { contentBase64, ...fields } = JsonAttachment.parse(await readJsonBody(c));
    return { ...fields, data: decodeAttachmentBase64(contentBase64) };
  }
  if (mediaType(c) !== "multipart/form-data") {
    throw new SlateError("Expected multipart/form-data or application/json", 415);
  }
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    throw new SlateError("Invalid multipart body", 400);
  }
  const file = form.get("file");
  if (!file || typeof file === "string") {
    throw new SlateError("Image file required", 400);
  }
  if (file.size > MAX_ATTACHMENT_BYTES) throw new SlateError("Attachment exceeds the size limit", 413);
  const fields = UploadFields.parse({
    filename: form.get("filename") ?? file.name,
    note: form.get("note") ?? undefined,
  });
  return { ...fields, data: new Uint8Array(await file.arrayBuffer()) };
}

function attachmentDisposition(filename: string, download: boolean): string {
  const name = sanitizeFilename(filename, "png");
  const ascii = name.replace(/[^\x20-\x7e]/g, "_");
  const disposition = `${download ? "attachment" : "inline"}; filename="${ascii}"`;
  if (ascii === name) return disposition;
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) =>
    "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `${disposition}; filename*=UTF-8''${encoded}`;
}

function enforceSessionCsrf<E extends object>(
  c: Context<AppEnv<E>>,
  rt: RuntimeContext,
  auth: AuthResult,
): void {
  if (auth.authDisabled || auth.authMethod !== "session") {
    return;
  }
  if (!MUTATION_METHODS.has(c.req.method.toUpperCase())) {
    return;
  }

  const origin = c.req.header("Origin")?.trim() ?? "";
  const allowedOrigins = rt.allowedOrigins ?? [];
  const sameOrigins = resolveRequestOrigins(c, Boolean(rt.trustProxy));
  const isExplicitlyAllowedOrigin =
    origin.length > 0 && allowedOrigins.includes(origin);

  if (origin.length > 0 && !sameOrigins.has(origin) && !isExplicitlyAllowedOrigin) {
    throw new SlateError("Cross-origin request blocked", 403);
  }

  const secFetchSite = c.req.header("Sec-Fetch-Site")?.trim().toLowerCase() ?? "";
  if (
    secFetchSite &&
    secFetchSite !== "same-origin" &&
    secFetchSite !== "none" &&
    !isExplicitlyAllowedOrigin
  ) {
    throw new SlateError("Cross-site request blocked", 403);
  }

  const contentType = mediaType(c);
  const contentLengthRaw = c.req.header("Content-Length")?.trim() ?? "";
  const contentLength = contentLengthRaw ? Number.parseInt(contentLengthRaw, 10) : 0;
  const hasTransferEncoding = Boolean(c.req.header("Transfer-Encoding")?.trim());
  const hasBody =
    (Number.isFinite(contentLength) && contentLength > 0) || hasTransferEncoding;

  const multipartUpload = isAttachmentUpload(c) && contentType === "multipart/form-data";
  if (
    (hasBody || c.req.raw.body || c.req.header("Content-Type")) &&
    contentType !== "application/json" &&
    !multipartUpload
  ) {
    throw new SlateError(
      "Content-Type must be application/json for session mutations",
      415,
    );
  }
}

function isSensitiveNoStorePath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/auth/") ||
    pathname === "/api/keys" ||
    pathname.startsWith("/api/keys/") ||
    pathname === "/api/storage/config" ||
    pathname === "/api/export"
  );
}

export function createApp<E extends object = Record<string, unknown>>(
  resolveRuntime: RuntimeResolver<E>,
): Hono<AppEnv<E>> {
  const app = new Hono<AppEnv<E>>();
  const loginUserRateLimiter = new LoginRateLimiter(5, 15 * 60 * 1000);
  const loginIpRateLimiter = new LoginRateLimiter(20, 15 * 60 * 1000);
  const passwordUserRateLimiter = new LoginRateLimiter(5, 15 * 60 * 1000);
  const passwordIpRateLimiter = new LoginRateLimiter(20, 15 * 60 * 1000);

  const applySecurityHeaders = (c: Context<AppEnv<E>>) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "same-origin");
    if (isSensitiveNoStorePath(c.req.path)) {
      c.header("Cache-Control", "no-store");
    }
  };

  app.use("*", async (c, next) => {
    await next();
    applySecurityHeaders(c);
  });

  app.use(
    "/api/*",
    createStrictCors(resolveRuntime, {
      allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "If-Match"],
    }),
  );

  app.use(
    "/mcp",
    createStrictCors(resolveRuntime, {
      allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
      ],
    }),
  );

  const limitBody = (maxSize: number) => bodyLimit({
    maxSize,
    onError: (c) => c.json({ error: "Request body too large" }, 413),
  });
  const apiBodyLimit = limitBody(DEFAULT_BODY_LIMIT_BYTES);
  const attachmentBodyLimit = limitBody(ATTACHMENT_BODY_LIMIT_BYTES);
  const importBodyLimit = limitBody(IMPORT_BODY_LIMIT_BYTES);

  app.use("/api/*", async (c, next) => {
    if (c.req.path === "/api/import") return importBodyLimit(c, next);
    if (isAttachmentUpload(c)) return attachmentBodyLimit(c, next);
    return apiBodyLimit(c, next);
  });
  app.use("/mcp", limitBody(MCP_BODY_LIMIT_BYTES));

  app.onError((err, c) => {
    applySecurityHeaders(c);
    if (err instanceof SlateError) {
      return c.json(
        {
          error: err.message,
          ...(err.code ? { code: err.code } : {}),
          ...(err.details ?? {}),
        },
        err.status as 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 500 | 503,
      );
    }
    if (err instanceof z.ZodError) {
      return c.json(
        {
          error: "Validation failed",
          issues: err.issues,
        },
        400,
      );
    }
    console.error("[well-laid-plans] unhandled error:", err);
    return c.json({ error: "Internal Server Error" }, 500);
  });

  const getService = (c: Context<AppEnv<E>>) => {
    const rt = resolveRuntime(c);
    return new SlateService(rt.db, rt.executor, rt.storageEnv);
  };

  const getAuthService = (c: Context<AppEnv<E>>) => {
    const rt = resolveRuntime(c);
    return new AuthService(rt.db, {
      iterations: rt.pbkdf2Iterations,
      pepper: rt.passwordPepper,
    });
  };

  // Public routes
  app.get("/api/health", async (c) => {
    const rt = resolveRuntime(c);
    try {
      await rt.executor.query("SELECT 1");
    } catch (err) {
      console.error("[well-laid-plans] health check DB probe failed:", err);
      return c.json(
        { ok: false, runtime: rt.runtime, error: "Database unavailable" },
        503,
      );
    }
    return c.json({ ok: true, runtime: rt.runtime });
  });

  app.get("/api/auth/status", async (c) => {
    const rt = resolveRuntime(c);
    await rt.ensureReady();
    const authService = getAuthService(c);
    const authDisabled = Boolean(rt.authDisabled);
    const hasUsers = await authService.hasUsers();
    const result = await authService.authenticate(
      c.req.header("Authorization"),
      c.req.header("Cookie"),
      { envToken: rt.token, authDisabled },
    );

    return c.json({
      setupRequired: !authDisabled && !hasUsers,
      authenticated: result.authenticated,
      authDisabled,
      ...(result.username ? { username: result.username } : {}),
      ...(result.authMethod ? { authMethod: result.authMethod } : {}),
    });
  });

  app.post("/api/auth/setup", async (c) => {
    const rt = resolveRuntime(c);
    await rt.ensureReady();
    const body = SetupSchema.parse(await readJsonBody(c));
    const authService = getAuthService(c);
    const { username, sessionToken } = await authService.setupInitialUser(
      body.username,
      body.password,
    );
    c.header(
      "Set-Cookie",
      buildSessionCookie(
        sessionToken,
        isHttpsRequest(c.req.raw, Boolean(rt.trustProxy)),
      ),
    );
    return c.json({ ok: true, username });
  });

  app.post("/api/auth/login", async (c) => {
    const rt = resolveRuntime(c);
    await rt.ensureReady();
    const body = LoginSchema.parse(await readJsonBody(c));
    const trustProxy = Boolean(rt.trustProxy);
    const normalizedUser = body.username.trim().toLowerCase();
    const clientIp = extractClientIp(c, trustProxy) ?? "unknown";
    const ipKey = `ip:${clientIp}`;
    const ipUserKey = `ipuser:${clientIp}:${normalizedUser}`;

    if (
      loginUserRateLimiter.isBlocked([ipUserKey]) ||
      loginIpRateLimiter.isBlocked([ipKey])
    ) {
      c.header("Retry-After", "900");
      return c.json(
        { error: "Too many failed login attempts. Please try again later." },
        429,
      );
    }

    const authService = getAuthService(c);
    try {
      const { username, sessionToken } = await authService.login(
        body.username,
        body.password,
      );
      loginUserRateLimiter.clear(ipUserKey);
      c.header(
        "Set-Cookie",
        buildSessionCookie(sessionToken, isHttpsRequest(c.req.raw, trustProxy)),
      );
      return c.json({ ok: true, username });
    } catch (err) {
      if (err instanceof SlateError && err.status === 401) {
        loginUserRateLimiter.recordFailure([ipUserKey]);
        loginIpRateLimiter.recordFailure([ipKey]);
      }
      throw err;
    }
  });

  // Auth + CSRF middleware for all protected /api/* routes
  app.use("/api/*", async (c, next) => {
    if (PUBLIC_API_PATHS.has(c.req.path)) {
      return next();
    }
    const rt = resolveRuntime(c);
    await rt.ensureReady();
    const authService = getAuthService(c);
    const result = await authService.authenticate(
      c.req.header("Authorization"),
      c.req.header("Cookie"),
      { envToken: rt.token, authDisabled: Boolean(rt.authDisabled) },
    );
    if (!result.authenticated) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    enforceSessionCsrf(c, rt, result);
    c.set("auth", result);
    return next();
  });

  // Auth + CSRF middleware for /mcp
  app.use("/mcp", async (c, next) => {
    const rt = resolveRuntime(c);
    await rt.ensureReady();
    const authService = getAuthService(c);
    const result = await authService.authenticate(
      c.req.header("Authorization"),
      c.req.header("Cookie"),
      { envToken: rt.token, authDisabled: Boolean(rt.authDisabled) },
    );
    if (!result.authenticated) {
      c.header("WWW-Authenticate", "Bearer");
      return c.json({ error: "Unauthorized" }, 401);
    }
    enforceSessionCsrf(c, rt, result);
    c.set("auth", result);
    return next();
  });

  // Protected Auth & API Key routes
  app.post("/api/auth/logout", async (c) => {
    const rt = resolveRuntime(c);
    await getAuthService(c).logoutByCookie(c.req.header("Cookie"));
    c.header(
      "Set-Cookie",
      buildClearSessionCookie(isHttpsRequest(c.req.raw, Boolean(rt.trustProxy))),
    );
    return c.json({ ok: true });
  });

  app.post("/api/auth/password", async (c) => {
    const rt = resolveRuntime(c);
    const auth = requireSession(c);
    const body = ChangePasswordSchema.parse(await readJsonBody(c));
    if (!auth.userId) {
      throw new SlateError("Password change requires a logged-in user session", 403);
    }
    const clientIp = extractClientIp(c, Boolean(rt.trustProxy)) ?? "unknown";
    const ipKey = `pwd:ip:${clientIp}`;
    const userKey = `pwd:ipuser:${clientIp}:${auth.userId}`;
    if (
      passwordUserRateLimiter.isBlocked([userKey]) ||
      passwordIpRateLimiter.isBlocked([ipKey])
    ) {
      c.header("Retry-After", "900");
      return c.json(
        { error: "Too many failed password attempts. Please try again later." },
        429,
      );
    }
    try {
      await getAuthService(c).changePassword(
        auth.userId,
        body.currentPassword,
        body.newPassword,
        auth.sessionTokenHash,
      );
      passwordUserRateLimiter.clear(userKey);
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof SlateError && err.status === 400) {
        passwordUserRateLimiter.recordFailure([userKey]);
        passwordIpRateLimiter.recordFailure([ipKey]);
      }
      throw err;
    }
  });

  app.get("/api/keys", async (c) => {
    requireSession(c);
    const keys = await getAuthService(c).listApiKeys();
    return c.json({ keys });
  });

  app.post("/api/keys", async (c) => {
    requireSession(c);
    const body = CreateApiKeySchema.parse(await readJsonBody(c));
    const created = await getAuthService(c).createApiKey(body.name);
    return c.json(created, 201);
  });

  app.delete("/api/keys/:id", async (c) => {
    requireSession(c);
    await getAuthService(c).deleteApiKey(c.req.param("id"));
    return c.json({ ok: true });
  });

  // Projects
  app.get("/api/projects", async (c) => {
    const projects = await getService(c).listProjects();
    return c.json({ projects });
  });

  app.post("/api/projects", async (c) => {
    const body = CreateProjectSchema.parse(await readJsonBody(c));
    const project = await getService(c).createProject(body);
    return c.json({ project }, 201);
  });

  app.delete("/api/projects/:id", async (c) => {
    requireSession(c);
    await getService(c).deleteProject(c.req.param("id"));
    return c.json({ ok: true });
  });

  // Tasks
  app.get("/api/tasks", async (c) => {
    const filter = parseTaskFilterFromQuery(c);
    const includeDetail = parseBoolParam(c.req.query("includeDetail"));
    const includeNotes = parseBoolParam(c.req.query("includeNotes")) || includeDetail;
    const compact = includeDetail ? false : parseBoolParam(c.req.query("compact"));
    const limit = parseOptionalIntParam(
      "limit",
      c.req.query("limit"),
      1,
      MAX_TASK_LIST_LIMIT,
    );
    const offset = parseOptionalIntParam("offset", c.req.query("offset"), 0);
    const result = await getService(c).listTasks(filter, { compact, includeNotes, limit, offset });
    return c.json(result);
  });

  app.get("/api/tasks/batch", async (c) => {
    const codes = parseCodeQuery(c);
    if (!codes?.length || codes.length > MAX_BATCH_TASK_CODES) {
      throw new SlateError(`Provide between 1 and ${MAX_BATCH_TASK_CODES} task codes`, 400);
    }
    return c.json(await getService(c).getTasksBatch(codes));
  });

  app.post("/api/tasks/batch", async (c) => {
    const body = BatchGetTasksSchema.parse(await readJsonBody(c));
    return c.json(await getService(c).getTasksBatch(body.codes));
  });

  app.get("/api/tasks/:code", async (c) => {
    const found = await getService(c).getTask(c.req.param("code"));
    if (!found) {
      throw new SlateError(`Task '${c.req.param("code")}' not found`, 404);
    }
    c.header("ETag", formatTaskEtag(found.task.updatedAt));
    return c.json(found);
  });

  app.post("/api/tasks", async (c) => {
    const body = CreateTaskSchema.parse(await readJsonBody(c));
    const task = await getService(c).createTask(body);
    return c.json({ task }, 201);
  });

  app.patch("/api/tasks/:code", async (c) => {
    const body = UpdateTaskSchema.parse(await readJsonBody(c));
    const ifMatch = parseIfMatchHeader(c.req.header("If-Match"));
    if (
      ifMatch !== undefined &&
      body.expectedUpdatedAt !== undefined &&
      ifMatch !== body.expectedUpdatedAt
    ) {
      throw new SlateError(
        "If-Match header does not match body.expectedUpdatedAt",
        400,
      );
    }
    const expectedUpdatedAt = body.expectedUpdatedAt ?? ifMatch;
    const result = await getService(c).updateTaskWithNote(c.req.param("code"), {
      ...body,
      expectedUpdatedAt,
    });
    c.header("ETag", formatTaskEtag(result.task.updatedAt));
    if (result.note) return c.json({ task: result.task, note: result.note });
    return c.json({ task: result.task });
  });

  app.delete("/api/tasks/:code", async (c) => {
    requireSession(c);
    await getService(c).deleteTask(c.req.param("code"));
    return c.json({ ok: true });
  });

  // Attachment storage
  app.get("/api/storage/status", async (c) => c.json(await getService(c).getStorageStatus()));

  app.get("/api/storage/config", async (c) => {
    requireSession(c);
    return c.json({ config: await getService(c).getStorageConfig() });
  });

  app.patch("/api/storage/config", async (c) => {
    requireSession(c);
    const body = UpdateStorageConfigSchema.parse(await readJsonBody(c));
    return c.json({ config: await getService(c).updateStorageConfig(body) });
  });

  app.post("/api/storage/test", async (c) => {
    requireSession(c);
    const body = TestStorageConfigSchema.parse(await readJsonBody(c, true));
    return c.json(await getService(c).testStorageConnection(body));
  });

  app.get("/api/tasks/:code/attachments", async (c) => {
    const attachments = await getService(c).listTaskAttachments(c.req.param("code"));
    return c.json({ attachments });
  });

  app.post("/api/tasks/:code/attachments", async (c) => {
    const data = await readAttachment(c);
    const result = await getService(c).uploadTaskAttachment(c.req.param("code"), data);
    c.header("ETag", formatTaskEtag(result.taskUpdatedAt));
    return c.json(result, 201);
  });

  app.get("/api/attachments/:id", async (c) => {
    const result = await getService(c).getAttachmentContent(c.req.param("id"));
    if (!result) throw new SlateError("Attachment not found", 404);
    const { attachment, body } = result;
    return new Response(body as BodyInit, {
      headers: {
        "Content-Type": attachment.contentType,
        "Content-Disposition": attachmentDisposition(attachment.filename, c.req.query("download") === "1"),
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  });

  app.delete("/api/attachments/:id", async (c) => {
    requireSession(c);
    await getService(c).deleteAttachment(c.req.param("id"));
    return c.json({ ok: true });
  });

  // Task notes
  app.post("/api/tasks/:code/notes", async (c) => {
    const body = CreateNoteSchema.parse(await readJsonBody(c));
    const note = await getService(c).addNote(c.req.param("code"), body.content);
    c.header("ETag", formatTaskEtag(note.createdAt));
    return c.json({ note, taskUpdatedAt: note.createdAt }, 201);
  });

  app.delete("/api/tasks/:code/notes/:noteId", async (c) => {
    requireSession(c);
    await getService(c).deleteNote(c.req.param("code"), c.req.param("noteId"));
    return c.json({ ok: true });
  });

  // Digest (supports ?probe=1 for lightweight workspace change detection)
  app.get("/api/digest", async (c) => {
    if (parseBoolParam(c.req.query("probe"))) {
      const probe = await getService(c).getWorkspaceProbe();
      return c.json({ probe });
    }
    const filter: TaskFilter = {
      projectId: parseCsvParam(c.req.query("projectId")),
      tags: parseTagQuery(c),
      type: parseStrictEnumCsv("type", c.req.query("type"), TASK_TYPES),
      epic: parseCsvParam(c.req.query("epic")),
      q: c.req.query("q") || undefined,
    };
    const digest = await getService(c).getDigest(filter);
    return c.json({ digest });
  });

  // Saved Views
  app.get("/api/views", async (c) => {
    const views = await getService(c).listViews();
    return c.json({ views });
  });

  app.post("/api/views", async (c) => {
    const body = CreateViewSchema.parse(await readJsonBody(c));
    const view = await getService(c).createView(body);
    return c.json({ view }, 201);
  });

  app.delete("/api/views/:id", async (c) => {
    requireSession(c);
    await getService(c).deleteView(c.req.param("id"));
    return c.json({ ok: true });
  });

  // Settings
  app.get("/api/settings", async (c) => {
    const settings = await getService(c).getSettings();
    return c.json({ settings });
  });

  app.patch("/api/settings", async (c) => {
    requireSession(c);
    const body = UpdateSettingsSchema.parse(await readJsonBody(c));
    const settings = await getService(c).updateSettings(body);
    return c.json({ settings });
  });

  // Export / Import
  app.get("/api/export", async (c) => {
    requireSession(c);
    const snapshot = await getService(c).exportSnapshot();
    return c.json(snapshot);
  });

  app.post("/api/import", async (c) => {
    requireSession(c);
    const body = ImportSnapshotSchema.parse(await readJsonBody(c));
    const counts = await getService(c).importSnapshot(body);
    return c.json({ ok: true, counts });
  });

  // Streamable HTTP MCP
  app.post("/mcp", async (c) => {
    return handleMcpPost(c.req.raw, getService(c));
  });

  app.get("/mcp", (c) => {
    c.header("Allow", "POST, DELETE, OPTIONS");
    return c.json(
      { error: "Method Not Allowed. Send JSON-RPC 2.0 requests via POST /mcp." },
      405,
    );
  });

  app.delete("/mcp", () => {
    return new Response(null, { status: 204 });
  });

  return app;
}
