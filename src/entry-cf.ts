import { drizzle } from "drizzle-orm/d1";
import { createApp, parseAllowedOrigins } from "./app.js";
import { resolvePbkdf2Iterations } from "./core/auth.js";
import { storageVariables, type StorageVariables } from "./core/storage.js";
import { ensureSchema, type SqlExecutor, type SqlStatement } from "./db/init.js";
import { schema, type SlateDb } from "./db/schema.js";

export interface CfEnv extends StorageVariables {
  ATTACHMENTS?: R2Bucket;
  DB: D1Database;
  ASSETS?: Fetcher;
  WLP_TOKEN?: string;
  WLP_USERNAME?: string;
  WLP_PASSWORD?: string;
  WLP_AUTH_DISABLED?: string;
  WLP_ALLOWED_ORIGINS?: string;
  WLP_TRUST_PROXY?: string;
  WLP_SEED_DEMO?: string;
  WLP_PBKDF2_ITERATIONS?: string;
  WLP_PASSWORD_PEPPER?: string;
}

let cfSchemaReady = false;

function createD1Executor(d1: D1Database): SqlExecutor {
  const prepare = (sql: string, args?: readonly unknown[]) => {
    const stmt = d1.prepare(sql);
    return args && args.length > 0 ? stmt.bind(...args) : stmt;
  };
  return {
    async execute(sql: string, args?: readonly unknown[]) {
      await prepare(sql, args).run();
    },
    async query<T = Record<string, unknown>>(
      sql: string,
      args?: readonly unknown[],
    ): Promise<T[]> {
      const res = await prepare(sql, args).all<T>();
      return res.results ?? [];
    },
    async batch(statements: readonly SqlStatement[]): Promise<void> {
      if (statements.length === 0) return;
      await d1.batch(statements.map((s) => prepare(s.sql, s.args)));
    },
  };
}

const app = createApp<CfEnv>((c) => {
  const db = drizzle(c.env.DB, { schema }) as unknown as SlateDb;
  const executor = createD1Executor(c.env.DB);
  const pbkdf2Iterations = resolvePbkdf2Iterations(c.env.WLP_PBKDF2_ITERATIONS);
  const passwordPepper = c.env.WLP_PASSWORD_PEPPER;
  return {
    db,
    executor,
    ensureReady: async () => {
      if (cfSchemaReady) return;
      await ensureSchema(executor, db, executor, {
        username: c.env.WLP_USERNAME,
        password: c.env.WLP_PASSWORD,
        seedDemo: c.env.WLP_SEED_DEMO !== "0",
        pbkdf2Iterations,
        passwordPepper,
      });
      cfSchemaReady = true;
    },
    token: c.env.WLP_TOKEN,
    authDisabled: c.env.WLP_AUTH_DISABLED === "1",
    allowedOrigins: parseAllowedOrigins(c.env.WLP_ALLOWED_ORIGINS),
    trustProxy: c.env.WLP_TRUST_PROXY !== "0",
    pbkdf2Iterations,
    passwordPepper,
    storageEnv: { ...storageVariables(c.env), r2Bucket: c.env.ATTACHMENTS },
    runtime: "cloudflare-workers",
  };
});

export default {
  async fetch(request: Request, env: CfEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    if (
      pathname === "/api" ||
      pathname.startsWith("/api/") ||
      pathname === "/mcp" ||
      pathname.startsWith("/mcp/")
    ) {
      return app.fetch(request, env, ctx);
    }

    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      const headers = new Headers(assetRes.headers);
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("X-Frame-Options", "DENY");
      headers.set("Referrer-Policy", "same-origin");
      if (assetRes.ok) {
        if (pathname === "/sw.js") {
          headers.set("Cache-Control", "no-cache");
        } else if (pathname === "/manifest.webmanifest") {
          headers.set("Content-Type", "application/manifest+json; charset=utf-8");
          headers.set("Cache-Control", "no-cache");
        }
      }
      return new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<CfEnv>;
