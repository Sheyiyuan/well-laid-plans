import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Context } from "hono";
import { createClient, type InArgs } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp, parseAllowedOrigins } from "./app.js";
import { resolvePbkdf2Iterations } from "./core/auth.js";
import { storageVariables } from "./core/storage.js";
import { createLocalAttachmentStore } from "./node-storage.js";
import { ensureSchema, type SqlExecutor, type SqlStatement } from "./db/init.js";
import { schema, type SlateDb } from "./db/schema.js";

function prepareDatabaseUrl(rawUrl: string): string {
  if (rawUrl.startsWith("file:") && rawUrl !== "file::memory:") {
    const filePart = rawUrl.slice("file:".length).split("?")[0];
    if (filePart && filePart !== ":memory:") {
      const resolved = path.resolve(filePart);
      mkdirSync(path.dirname(resolved), { recursive: true });
    }
  }
  return rawUrl;
}

const databaseUrl = prepareDatabaseUrl(
  process.env.DATABASE_URL || "file:./data/well-laid-plans.db",
);
const client = createClient({ url: databaseUrl });
const db = drizzle(client, { schema }) as unknown as SlateDb;
const executor: SqlExecutor = {
  async execute(sql: string, args?: readonly unknown[]) {
    if (args && args.length > 0) {
      await client.execute({ sql, args: args as InArgs });
    } else {
      await client.execute(sql);
    }
  },
  async query<T = Record<string, unknown>>(
    sql: string,
    args?: readonly unknown[],
  ): Promise<T[]> {
    const res =
      args && args.length > 0
        ? await client.execute({ sql, args: args as InArgs })
        : await client.execute(sql);
    return res.rows as unknown as T[];
  },
  async batch(statements: readonly SqlStatement[]): Promise<void> {
    if (statements.length === 0) return;
    await client.batch(
      statements.map((s) => ({
        sql: s.sql,
        args: (s.args ?? []) as InArgs,
      })),
      "write",
    );
  },
};

const pbkdf2Iterations = resolvePbkdf2Iterations(process.env.WLP_PBKDF2_ITERATIONS);
const passwordPepper = process.env.WLP_PASSWORD_PEPPER;
const allowedOrigins = parseAllowedOrigins(process.env.WLP_ALLOWED_ORIGINS);
const trustProxy = process.env.WLP_TRUST_PROXY === "1";

let pragmasApplied = false;
async function ensureNodePragmas(): Promise<void> {
  if (pragmasApplied) return;
  await client.execute("PRAGMA foreign_keys = ON");
  await client.execute("PRAGMA journal_mode = WAL");
  await client.execute("PRAGMA busy_timeout = 5000");
  pragmasApplied = true;
}

const ensureReady = async () => {
  await ensureNodePragmas();
  await ensureSchema(executor, db, client, {
    username: process.env.WLP_USERNAME,
    password: process.env.WLP_PASSWORD,
    seedDemo: process.env.WLP_SEED_DEMO !== "0",
    pbkdf2Iterations,
    passwordPepper,
  });
};

const storageEnv = {
  ...storageVariables(process.env),
  localStore: createLocalAttachmentStore(process.env.WLP_UPLOAD_DIR || "./data/uploads"),
};

const app = createApp(() => ({
  storageEnv,
  db,
  executor,
  ensureReady,
  token: process.env.WLP_TOKEN,
  authDisabled: process.env.WLP_AUTH_DISABLED === "1",
  allowedOrigins,
  trustProxy,
  pbkdf2Iterations,
  passwordPepper,
  runtime: "node",
}));

const webDistDir = path.resolve("dist/web");
const indexHtmlPath = path.join(webDistDir, "index.html");
let cachedIndexHtml: string | null = null;
let cachedIndexHtmlMtimeMs = -1;

function getIndexHtml(): string | null {
  if (!existsSync(indexHtmlPath)) {
    cachedIndexHtml = null;
    cachedIndexHtmlMtimeMs = -1;
    return null;
  }
  const mtimeMs = statSync(indexHtmlPath).mtimeMs;
  if (cachedIndexHtml !== null && cachedIndexHtmlMtimeMs === mtimeMs) {
    return cachedIndexHtml;
  }
  cachedIndexHtml = readFileSync(indexHtmlPath, "utf-8");
  cachedIndexHtmlMtimeMs = mtimeMs;
  return cachedIndexHtml;
}

app.use("/assets/*", async (c, next) => {
  await next();
  if (c.res.ok) {
    c.header("Cache-Control", "public, max-age=31536000, immutable");
  }
});

app.use("/sw.js", async (c, next) => {
  await next();
  if (c.res.ok) {
    c.header("Cache-Control", "no-cache");
  }
});

app.use("/manifest.webmanifest", async (c, next) => {
  await next();
  if (c.res.ok) {
    c.header("Content-Type", "application/manifest+json; charset=utf-8");
    c.header("Cache-Control", "no-cache");
  }
});

const serveIndexHtml = (c: Context) => {
  const html = getIndexHtml();
  if (html !== null) {
    c.header("Cache-Control", "no-cache");
    return c.html(html);
  }
  return c.text(
    "Well-Laid Plans API is running. Build web frontend with pnpm build:web.",
    404,
  );
};

app.get("/", (c) => serveIndexHtml(c));
app.get("/index.html", (c) => serveIndexHtml(c));

app.use(
  "/*",
  serveStatic({
    root: "./dist/web",
  }),
);

app.get("*", (c) => {
  if (
    c.req.path.startsWith("/api/") ||
    c.req.path === "/api" ||
    c.req.path === "/mcp" ||
    c.req.path.startsWith("/mcp/") ||
    c.req.path.startsWith("/assets/") ||
    c.req.path === "/sw.js" ||
    c.req.path === "/manifest.webmanifest" ||
    /\.(?:js|css|png|svg|ico|webmanifest|map|txt|json|woff2?)$/i.test(c.req.path)
  ) {
    return c.json({ error: "Not Found" }, 404);
  }
  return serveIndexHtml(c);
});

async function main() {
  await ensureReady();
  const port = Number(process.env.PORT || 18609);
  const hostname = process.env.HOST || "0.0.0.0";
  serve({ fetch: app.fetch, port, hostname }, (info) => {
    console.log(
      `[well-laid-plans] listening on http://${info.address}:${info.port} (db: ${databaseUrl})`,
    );
  });
}

main().catch((err) => {
  console.error("[well-laid-plans] failed to start:", err);
  process.exit(1);
});
