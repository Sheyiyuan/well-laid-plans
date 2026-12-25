import assert from "node:assert/strict";
import test from "node:test";
import { createClient, type Client, type InArgs } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp, parseAllowedOrigins } from "../src/app.js";
import { LoginRateLimiter } from "../src/core/auth.js";
import { SlateError, SlateService } from "../src/core/service.js";
import { CreateProjectSchema, CreateTaskSchema } from "../src/core/types.js";
import { ensureSchema, type SqlExecutor, type SqlStatement } from "../src/db/init.js";
import { schema, type SlateDb } from "../src/db/schema.js";

interface TestEnv {
  client: Client;
  db: SlateDb;
  executor: SqlExecutor;
  service: SlateService;
  close: () => void;
}

function createLibsqlExecutor(client: Client): SqlExecutor {
  return {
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
}

async function createTestEnv(): Promise<TestEnv> {
  const client = createClient({ url: "file::memory:" });
  await client.execute("PRAGMA foreign_keys = ON");
  const db = drizzle(client, { schema }) as unknown as SlateDb;
  const executor = createLibsqlExecutor(client);
  await ensureSchema(executor, db, client, {
    seedDemo: false,
    pbkdf2Iterations: 10_000,
  });
  const service = new SlateService(db, executor);
  return {
    client,
    db,
    executor,
    service,
    close: () => client.close(),
  };
}

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie");
  assert.ok(setCookie, "Expected Set-Cookie header");
  return setCookie.split(";")[0];
}

test("P0-1: DELETE /api/tasks/:code, notes, and views enforce session-only auth", async () => {
  const env = await createTestEnv();
  try {
    const app = createApp(() => ({
      db: env.db,
      executor: env.executor,
      ensureReady: async () => {},
      token: "env-token-123",
      authDisabled: false,
      trustProxy: true,
      pbkdf2Iterations: 10_000,
      runtime: "node",
    }));

    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "owner", password: "password123" }),
    });
    assert.equal(setupRes.status, 200);
    const sessionCookie = extractSessionCookie(setupRes);

    const keyRes = await app.request("/api/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: sessionCookie },
      body: JSON.stringify({ name: "agent-key" }),
    });
    assert.equal(keyRes.status, 201);
    const { key: apiKey } = (await keyRes.json()) as { key: string };

    const proj = await env.service.createProject(
      CreateProjectSchema.parse({ id: "sec-del", name: "SecDel", prefix: "SD" }),
    );
    const task = await env.service.createTask(
      CreateTaskSchema.parse({ projectId: proj.id, title: "Archived item" }),
    );
    const note = await env.service.addNote(task.code, "progress log");
    await env.service.archiveTask(task.code, true);
    const view = await env.service.createView({
      name: "My View",
      icon: "layers",
      filters: {},
      layout: "table",
    });

    for (const bearer of [apiKey, "env-token-123"]) {
      const headers = { Authorization: `Bearer ${bearer}` };
      for (const path of [
        `/api/tasks/${task.code}`,
        `/api/tasks/${task.code}/notes/${note.id}`,
        `/api/views/${view.id}`,
      ]) {
        const res = await app.request(path, { method: "DELETE", headers });
        assert.equal(res.status, 403, `Expected 403 for ${path} with bearer`);
        const body = (await res.json()) as { error: string };
        assert.equal(body.error, "Session authentication required");
      }
    }

    // Human browser session succeeds
    const delNote = await app.request(`/api/tasks/${task.code}/notes/${note.id}`, {
      method: "DELETE",
      headers: { Cookie: sessionCookie },
    });
    assert.equal(delNote.status, 200);

    const delView = await app.request(`/api/views/${view.id}`, {
      method: "DELETE",
      headers: { Cookie: sessionCookie },
    });
    assert.equal(delView.status, 200);

    const delTask = await app.request(`/api/tasks/${task.code}`, {
      method: "DELETE",
      headers: { Cookie: sessionCookie },
    });
    assert.equal(delTask.status, 200);
  } finally {
    env.close();
  }
});

test("P0-2: Project prefix auto-disambiguation, explicit 409 conflict, and legacy DB migration", async () => {
  const env = await createTestEnv();
  try {
    // Multiple non-ASCII projects without explicit prefix auto-disambiguate cleanly
    const p1 = await env.service.createProject(
      CreateProjectSchema.parse({ name: "中文项目一" }),
    );
    const p2 = await env.service.createProject(
      CreateProjectSchema.parse({ name: "中文项目二" }),
    );
    const p3 = await env.service.createProject(
      CreateProjectSchema.parse({ name: "中文项目三" }),
    );
    assert.equal(p1.prefix, "PRJ");
    assert.equal(p2.prefix, "PRJ2");
    assert.equal(p3.prefix, "PRJ3");

    const t1 = await env.service.createTask(
      CreateTaskSchema.parse({ projectId: p1.id, title: "Task 1" }),
    );
    const t2 = await env.service.createTask(
      CreateTaskSchema.parse({ projectId: p2.id, title: "Task 2" }),
    );
    const t3 = await env.service.createTask(
      CreateTaskSchema.parse({ projectId: p3.id, title: "Task 3" }),
    );
    assert.equal(t1.code, "PRJ-001");
    assert.equal(t2.code, "PRJ2-001");
    assert.equal(t3.code, "PRJ3-001");

    // Explicit colliding prefix returns 409 Conflict
    await assert.rejects(
      () =>
        env.service.createProject(
          CreateProjectSchema.parse({ name: "Duplicate Prefix", prefix: "prj" }),
        ),
      (err: unknown) => err instanceof SlateError && err.status === 409,
    );
  } finally {
    env.close();
  }

  // Legacy DB without idx_projects_prefix containing duplicate prefixes upgrades safely
  const legacyClient = createClient({ url: "file::memory:" });
  try {
    await legacyClient.execute(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        prefix TEXT NOT NULL,
        color TEXT NOT NULL,
        next_seq INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      )
    `);
    await legacyClient.execute({
      sql: "INSERT INTO projects (id, name, prefix, color, next_seq, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      args: ["p1", "一", "PRJ", "#2563eb", 1, "2026-01-01T00:00:00Z"],
    });
    await legacyClient.execute({
      sql: "INSERT INTO projects (id, name, prefix, color, next_seq, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      args: ["p2", "二", "PRJ", "#2563eb", 1, "2026-01-02T00:00:00Z"],
    });
    await legacyClient.execute({
      sql: "INSERT INTO projects (id, name, prefix, color, next_seq, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      args: ["p3", "三", "PRJ2", "#2563eb", 1, "2026-01-03T00:00:00Z"],
    });

    const legacyDb = drizzle(legacyClient, { schema }) as unknown as SlateDb;
    const legacyExec = createLibsqlExecutor(legacyClient);
    await ensureSchema(legacyExec, legacyDb, legacyClient, { seedDemo: false });

    const rows = await legacyExec.query<{ id: string; prefix: string }>(
      "SELECT id, prefix FROM projects ORDER BY id ASC",
    );
    assert.deepEqual(
      rows.map((r) => [r.id, r.prefix]),
      [
        ["p1", "PRJ"],
        ["p2", "PRJ3"],
        ["p3", "PRJ2"],
      ],
    );
  } finally {
    legacyClient.close();
  }
});

test("P0-4: Case-insensitive dependency resolution for done and cancelled archived tasks", async () => {
  const env = await createTestEnv();
  try {
    const proj = await env.service.createProject(
      CreateProjectSchema.parse({ id: "dep", name: "Dep", prefix: "DEP" }),
    );
    const doneTask = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: proj.id,
        title: "Done dep",
        bucket: "done",
      }),
    );
    const cancelledTask = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: proj.id,
        title: "Cancelled dep",
        bucket: "ready",
      }),
    );
    await env.service.archiveTask(cancelledTask.code, true);

    const child = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: proj.id,
        title: "Child task",
        dependsOn: [doneTask.code.toLowerCase(), cancelledTask.code.toLowerCase()],
      }),
    );
    assert.equal(child.isBlocked, false);
    assert.deepEqual(child.cancelledDeps, [cancelledTask.code.toLowerCase()]);

    const fetched = await env.service.getTask(child.code.toLowerCase());
    assert.ok(fetched);
    assert.equal(fetched.task.isBlocked, false);
    assert.deepEqual(fetched.task.cancelledDeps, [cancelledTask.code.toLowerCase()]);
  } finally {
    env.close();
  }
});

test("Security hardening: CSRF, Bearer fail-closed, rate-limit DoS prevention, body limits, health probe, and security headers", async () => {
  const env = await createTestEnv();
  try {
    const allowedOrigins = parseAllowedOrigins("https://trusted.example.com");
    let dbHealthy = true;
    const flakyExecutor: SqlExecutor = {
      execute: (s, a) => env.executor.execute(s, a),
      batch: (stmts) => env.executor.batch(stmts),
      async query<T = Record<string, unknown>>(s: string, a?: readonly unknown[]) {
        if (!dbHealthy && s.trim().toUpperCase() === "SELECT 1") {
          throw new Error("DB offline");
        }
        return env.executor.query<T>(s, a);
      },
    };

    const app = createApp(() => ({
      db: env.db,
      executor: flakyExecutor,
      ensureReady: async () => {},
      token: "valid-env-token",
      authDisabled: false,
      allowedOrigins,
      trustProxy: true,
      pbkdf2Iterations: 10_000,
      runtime: "node",
    }));

    // Health check + security headers
    const healthOk = await app.request("/api/health");
    assert.equal(healthOk.status, 200);
    assert.equal(healthOk.headers.get("x-content-type-options"), "nosniff");
    assert.equal(healthOk.headers.get("x-frame-options"), "DENY");
    assert.equal(healthOk.headers.get("referrer-policy"), "same-origin");

    dbHealthy = false;
    const healthFail = await app.request("/api/health");
    assert.equal(healthFail.status, 503);
    dbHealthy = true;

    // Setup admin
    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "password123" }),
    });
    assert.equal(setupRes.status, 200);
    assert.equal(setupRes.headers.get("cache-control"), "no-store");
    const sessionCookie = extractSessionCookie(setupRes);

    // Invalid Bearer fails closed even when a valid session cookie is attached
    const invalidBearerRes = await app.request("/api/projects", {
      headers: {
        Authorization: "Bearer invalid-key-xyz",
        Cookie: sessionCookie,
      },
    });
    assert.equal(invalidBearerRes.status, 401);

    const emptyBearerRes = await app.request("/api/projects", {
      headers: {
        Authorization: "Bearer ",
        Cookie: sessionCookie,
      },
    });
    assert.equal(emptyBearerRes.status, 401);

    // Malformed non-Bearer Authorization header also fails closed (never falls back to session cookie)
    const malformedAuthRes = await app.request("/api/projects", {
      headers: {
        Authorization: "Basic dXNlcjpwYXNz",
        Cookie: sessionCookie,
      },
    });
    assert.equal(malformedAuthRes.status, 401);

    // CSRF behind standard reverse proxy (Host + X-Forwarded-Proto: https, NO X-Forwarded-Host)
    const proxyOk = await app.request("/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie,
        Host: "plans.example.com",
        "X-Forwarded-Proto": "https",
        Origin: "https://plans.example.com",
      },
      body: JSON.stringify({ name: "Proxy OK", prefix: "PRX" }),
    });
    assert.equal(proxyOk.status, 201);

    const proxyEvilOrigin = await app.request("/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie,
        Host: "plans.example.com",
        "X-Forwarded-Proto": "https",
        Origin: "https://evil.example.com",
      },
      body: JSON.stringify({ name: "Proxy Evil", prefix: "PEV" }),
    });
    assert.equal(proxyEvilOrigin.status, 403);

    // CSRF: cross-origin session mutation blocked
    const evilOriginRes = await app.request("http://localhost:18609/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie,
        Origin: "https://evil.example.com",
      },
      body: JSON.stringify({ name: "Evil" }),
    });
    assert.equal(evilOriginRes.status, 403);

    // CSRF: same-site sibling subdomain (Sec-Fetch-Site: same-site) blocked
    const sameSiteRes = await app.request("http://localhost:18609/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie,
        "Sec-Fetch-Site": "same-site",
      },
      body: JSON.stringify({ name: "Subdomain" }),
    });
    assert.equal(sameSiteRes.status, 403);

    // CSRF: non-JSON Content-Type on session mutation blocked
    const textPlainRes = await app.request("http://localhost:18609/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Cookie: sessionCookie,
        Origin: "http://localhost:18609",
      },
      body: JSON.stringify({ name: "Plain" }),
    });
    assert.equal(textPlainRes.status, 415);

    // CSRF: same-origin JSON mutation succeeds
    const sameOriginOk = await app.request("http://localhost:18609/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie,
        Origin: "http://localhost:18609",
        "Sec-Fetch-Site": "same-origin",
      },
      body: JSON.stringify({ name: "Legit", prefix: "LEG" }),
    });
    assert.equal(sameOriginOk.status, 201);

    // CSRF: explicitly allowed origin succeeds
    const trustedOriginOk = await app.request("http://localhost:18609/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie,
        Origin: "https://trusted.example.com",
        "Sec-Fetch-Site": "cross-site",
      },
      body: JSON.stringify({ name: "Trusted", prefix: "TRU" }),
    });
    assert.equal(trustedOriginOk.status, 201);

    // Oversized password rejected with 400 (DoS protection)
    const hugePasswordRes = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "a".repeat(300) }),
    });
    assert.equal(hugePasswordRes.status, 400);

    // Body limit: >2MB rejected on /api/tasks with 413 AND includes CORS headers for allowed origin
    const hugeBody = JSON.stringify({
      title: "Too big",
      detailMd: "x".repeat(2 * 1024 * 1024 + 1024),
    });
    const hugeBodyRes = await app.request("/api/tasks", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer valid-env-token",
        Origin: "https://trusted.example.com",
      },
      body: hugeBody,
    });
    assert.equal(hugeBodyRes.status, 413);
    assert.equal(
      hugeBodyRes.headers.get("access-control-allow-origin"),
      "https://trusted.example.com",
    );
    assert.equal(hugeBodyRes.headers.get("access-control-allow-credentials"), "true");

    // Rate limiting: per-(ip, user) clears on success while IP-wide threshold (20) prevents username spraying
    for (let i = 0; i < 4; i += 1) {
      const fail = await app.request("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.42",
        },
        body: JSON.stringify({ username: "admin", password: "wrong" }),
      });
      assert.equal(fail.status, 401);
    }
    const clearLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "198.51.100.42",
      },
      body: JSON.stringify({ username: "admin", password: "password123" }),
    });
    assert.equal(clearLogin.status, 200);
    // After clearing per-user counter, another failure does NOT immediately trigger 429
    const postClearFail = await app.request("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "198.51.100.42",
      },
      body: JSON.stringify({ username: "admin", password: "wrong" }),
    });
    assert.equal(postClearFail.status, 401);

    // Rate limiting: remote attacker IP A failing 5x on 'admin' does NOT lock out IP B!
    for (let i = 0; i < 5; i += 1) {
      const fail = await app.request("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "203.0.113.55",
        },
        body: JSON.stringify({ username: "admin", password: "wrong" }),
      });
      assert.equal(fail.status, 401);
    }
    const blockedAttacker = await app.request("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "203.0.113.55",
      },
      body: JSON.stringify({ username: "admin", password: "password123" }),
    });
    assert.equal(blockedAttacker.status, 429);

    const legitimateOwner = await app.request("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "198.51.100.77",
      },
      body: JSON.stringify({ username: "admin", password: "password123" }),
    });
    assert.equal(legitimateOwner.status, 200);

    // Password change endpoint rate-limited on repeated wrong current password
    for (let i = 0; i < 5; i += 1) {
      const badPwd = await app.request("/api/auth/password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: sessionCookie,
          "X-Forwarded-For": "198.51.100.88",
        },
        body: JSON.stringify({
          currentPassword: "wrong-password",
          newPassword: "newpassword123",
        }),
      });
      assert.equal(badPwd.status, 400);
    }
    const pwdRateLimited = await app.request("/api/auth/password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie,
        "X-Forwarded-For": "198.51.100.88",
      },
      body: JSON.stringify({
        currentPassword: "password123",
        newPassword: "newpassword123",
      }),
    });
    assert.equal(pwdRateLimited.status, 429);

    // Cache-Control: no-store on /api/keys and /api/export
    const keysRes = await app.request("/api/keys", {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(keysRes.status, 200);
    assert.equal(keysRes.headers.get("cache-control"), "no-store");

    const exportRes = await app.request("/api/export", {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(exportRes.status, 200);
    assert.equal(exportRes.headers.get("cache-control"), "no-store");
  } finally {
    env.close();
  }

  // LoginRateLimiter eviction keeps actively blocked keys when flooded by 1-attempt keys
  const limiter = new LoginRateLimiter(3, 60_000, 5);
  const t0 = 1_000_000;
  limiter.recordFailure(["ip:attacker"], t0);
  limiter.recordFailure(["ip:attacker"], t0 + 1);
  limiter.recordFailure(["ip:attacker"], t0 + 2);
  assert.equal(limiter.isBlocked(["ip:attacker"], t0 + 3), true);

  for (let i = 0; i < 20; i += 1) {
    limiter.recordFailure([`noise:${i}`], t0 + 10 + i);
  }
  assert.equal(limiter.isBlocked(["ip:attacker"], t0 + 100), true);
});

test("REST pagination, strict query validation, Digest summary, and hardened importSnapshot preflight", async () => {
  const env = await createTestEnv();
  try {
    const app = createApp(() => ({
      db: env.db,
      executor: env.executor,
      ensureReady: async () => {},
      authDisabled: true,
      runtime: "node",
    }));

    const proj = await env.service.createProject(
      CreateProjectSchema.parse({ id: "pg", name: "Page", prefix: "PG" }),
    );
    const createdTasks = [];
    for (let i = 1; i <= 4; i += 1) {
      createdTasks.push(
        await env.service.createTask(
          CreateTaskSchema.parse({
            projectId: proj.id,
            title: `Task ${i}`,
            bucket: "ready",
            detailMd: `Long detail ${i}`,
          }),
        ),
      );
    }

    // Server-side pagination on GET /api/tasks
    const pageRes = await app.request("/api/tasks?compact=1&limit=2&offset=1");
    assert.equal(pageRes.status, 200);
    const pageBody = (await pageRes.json()) as {
      tasks: Array<Record<string, unknown>>;
      total: number;
      hasMore: boolean;
    };
    assert.equal(pageBody.total, 4);
    assert.equal(pageBody.tasks.length, 2);
    assert.equal(pageBody.hasMore, true);
    assert.equal("detailMd" in pageBody.tasks[0], false);

    // Invalid query parameters return 400
    for (const badUrl of [
      "/api/tasks?bucket=bogus",
      "/api/tasks?priority=P9",
      "/api/tasks?urgency=whenever",
      "/api/tasks?quadrant=Q9",
      "/api/tasks?type=story",
      "/api/tasks?archived=maybe",
      "/api/tasks?updatedSince=not-a-date",
      "/api/tasks?limit=0",
      "/api/tasks?limit=abc",
      "/api/tasks?offset=-1",
      "/api/digest?type=invalid",
    ]) {
      const res = await app.request(badUrl);
      assert.equal(res.status, 400, `Expected 400 for ${badUrl}`);
    }

    // Digest.recommended omits detailMd (TaskSummary)
    const digestRes = await app.request("/api/digest");
    assert.equal(digestRes.status, 200);
    const digestBody = (await digestRes.json()) as {
      digest: { recommended: Record<string, unknown> | null };
    };
    assert.ok(digestBody.digest.recommended);
    assert.equal("detailMd" in digestBody.digest.recommended, false);

    // importSnapshot preflight rejects unknown note.taskCode (400)
    await assert.rejects(
      () =>
        env.service.importSnapshot({
          version: 1,
          mode: "merge",
          projects: [],
          tasks: [],
          notes: [{ taskCode: "NO-SUCH-999", content: "orphan" }],
          views: [],
        }),
      (err: unknown) => err instanceof SlateError && err.status === 400,
    );

    // importSnapshot preflight rejects merge-mode tasks.id PK collision (409)
    await assert.rejects(
      () =>
        env.service.importSnapshot({
          version: 1,
          mode: "merge",
          projects: [],
          tasks: [
            {
              id: createdTasks[0].id,
              code: "PG-999",
              projectId: proj.id,
              title: "Conflicting ID",
              bucket: "ready",
              type: "feature",
              priority: "P2",
              urgency: "normal",
              sortOrder: 0,
              tags: [],
              dependsOn: [],
              externalRefs: [],
              nextAction: "",
              detailMd: "",
            },
          ],
          notes: [],
          views: [],
        }),
      (err: unknown) => err instanceof SlateError && err.status === 409,
    );
    // deleteTask on unarchived task rejects with 409 and leaves notes & incoming deps intact
    const unarchivedUpstream = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: proj.id,
        title: "Unarchived upstream",
      }),
    );
    await env.service.addNote(unarchivedUpstream.code, "keep this note");
    const dependentTask = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: proj.id,
        title: "Dependent task",
        dependsOn: [unarchivedUpstream.code],
      }),
    );
    await assert.rejects(
      () => env.service.deleteTask(unarchivedUpstream.code),
      (err: unknown) => err instanceof SlateError && err.status === 409,
    );
    const intactUpstream = await env.service.getTask(unarchivedUpstream.code);
    assert.equal(intactUpstream?.notes.length, 1);
    const intactDependent = await env.service.getTask(dependentTask.code);
    assert.deepEqual(intactDependent?.task.dependsOn, [unarchivedUpstream.code]);
  } finally {
    env.close();
  }
});

test("MCP 2025-03-26 annotations, compact JSON, JSON-RPC edge cases, batch cap, 405 Allow, and 401 WWW-Authenticate", async () => {
  const env = await createTestEnv();
  try {
    const app = createApp(() => ({
      db: env.db,
      executor: env.executor,
      ensureReady: async () => {},
      token: "mcp-secret",
      authDisabled: false,
      runtime: "node",
    }));

    // Unauthenticated POST /mcp returns 401 with WWW-Authenticate: Bearer
    const unauth = await app.request("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("www-authenticate"), "Bearer");

    const authHeaders = {
      Authorization: "Bearer mcp-secret",
      "Content-Type": "application/json",
    };

    // GET /mcp returns 405 with Allow header
    const getMcp = await app.request("/mcp", {
      method: "GET",
      headers: { Authorization: "Bearer mcp-secret" },
    });
    assert.equal(getMcp.status, 405);
    assert.equal(getMcp.headers.get("allow"), "POST, DELETE, OPTIONS");

    // tools/list returns annotations on all 9 tools
    const listRes = await app.request("/mcp", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      result: {
        tools: Array<{
          name: string;
          annotations?: {
            readOnlyHint: boolean;
            destructiveHint: boolean;
            idempotentHint: boolean;
            openWorldHint: boolean;
          };
        }>;
      };
    };
    assert.equal(listBody.result.tools.length, 9);
    for (const tool of listBody.result.tools) {
      assert.ok(tool.annotations, `Missing annotations on ${tool.name}`);
      assert.equal(tool.annotations.destructiveHint, false);
      assert.equal(tool.annotations.openWorldHint, false);
    }
    const byName = new Map(listBody.result.tools.map((t) => [t.name, t]));
    assert.equal(byName.get("list_projects")?.annotations?.readOnlyHint, true);
    assert.equal(byName.get("get_digest")?.annotations?.readOnlyHint, true);
    assert.equal(byName.get("query_tasks")?.annotations?.readOnlyHint, true);
    assert.equal(byName.get("get_task")?.annotations?.readOnlyHint, true);
    assert.equal(byName.get("upsert_task")?.annotations?.readOnlyHint, false);
    assert.equal(byName.get("archive_task")?.annotations?.idempotentHint, true);

    // Compact JSON in toolResult (no pretty indentation)
    const callRes = await app.request("/mcp", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_projects", arguments: {} },
      }),
    });
    assert.equal(callRes.status, 200);
    const callBody = (await callRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    assert.equal(callBody.result.content[0].text.includes("\n  "), false);

    // Malformed object `{}` missing id returns -32600 Invalid Request (NOT 202)
    const malformedRes = await app.request("/mcp", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(malformedRes.status, 200);
    const malformedBody = (await malformedRes.json()) as {
      error?: { code: number; message: string };
    };
    assert.equal(malformedBody.error?.code, -32600);

    // Valid notification (no id) NEVER emits a response regardless of method
    for (const method of ["tools/list", "initialize", "unknown/method"]) {
      const notifRes = await app.request("/mcp", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", method }),
      });
      assert.equal(notifRes.status, 202, `Notification ${method} must return 202`);
      assert.equal(await notifRes.text(), "");
    }

    // Batch length > 50 rejected with 400 -32600
    const hugeBatch = Array.from({ length: 51 }, (_, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: "ping",
    }));
    const batchRes = await app.request("/mcp", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify(hugeBatch),
    });
    assert.equal(batchRes.status, 400);
    const batchBody = (await batchRes.json()) as { error?: { code: number } };
    assert.equal(batchBody.error?.code, -32600);
  } finally {
    env.close();
  }
});
