import assert from "node:assert/strict";
import test from "node:test";
import { createClient, type Client, type InArgs } from "@libsql/client";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { createApp, parseAllowedOrigins } from "../src/app.js";
import {
  ADMIN_USER_ID,
  API_KEY_LAST_USED_THROTTLE_MS,
  AuthService,
  DEFAULT_PBKDF2_ITERATIONS,
  hashPassword,
  isHttpsRequest,
  resolvePbkdf2Iterations,
  verifyPassword,
} from "../src/core/auth.js";
import { resetAutoArchiveThrottle, SlateError, SlateService } from "../src/core/service.js";
import {
  CreateProjectSchema,
  CreateTaskSchema,
  ExternalRefSchema,
  MAX_IMPORT_PROJECTS,
  MAX_IMPORT_TASKS,
  UpdateTaskSchema,
} from "../src/core/types.js";
import { ensureSchema, type SqlExecutor, type SqlStatement } from "../src/db/init.js";
import { apiKeys, schema, tasks, users, type SlateDb } from "../src/db/schema.js";

interface TestEnv {
  client: Client;
  db: SlateDb;
  executor: SqlExecutor;
  service: SlateService;
  authService: AuthService;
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

async function createTestEnv(opts?: {
  seedDemo?: boolean;
  pbkdf2Iterations?: number;
  passwordPepper?: string;
}): Promise<TestEnv> {
  const client = createClient({ url: "file::memory:" });
  await client.execute("PRAGMA foreign_keys = ON");
  const db = drizzle(client, { schema }) as unknown as SlateDb;
  const executor = createLibsqlExecutor(client);
  await ensureSchema(executor, db, client, {
    seedDemo: opts?.seedDemo ?? false,
    pbkdf2Iterations: opts?.pbkdf2Iterations ?? 10_000,
    passwordPepper: opts?.passwordPepper,
  });
  const service = new SlateService(db, executor);
  const authService = new AuthService(db, {
    iterations: opts?.pbkdf2Iterations ?? 10_000,
    pepper: opts?.passwordPepper,
  });
  return {
    client,
    db,
    executor,
    service,
    authService,
    close: () => client.close(),
  };
}

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie");
  assert.ok(setCookie, "Expected Set-Cookie header");
  return setCookie.split(";")[0];
}

async function callMcp(
  app: ReturnType<typeof createApp>,
  method: string,
  params?: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
  });
  assert.equal(res.status, 200);
  return (await res.json()) as {
    result?: {
      tools?: Array<{ name: string }>;
      content?: Array<{ type: string; text: string }>;
      isError?: boolean;
    };
    error?: { code: number; message: string };
  };
}

test("Zod contracts normalize nullable fields, validate externalRef URLs against XSS, and derive project prefix", async () => {
  const created = CreateTaskSchema.parse({
    title: "Nullable task",
    nextAction: null,
    detailMd: null,
    externalRefs: [
      { label: "No URL" },
      { label: "Null URL", url: null },
      { label: "Empty URL", url: "   " },
      { label: "Docs", url: "https://example.com/docs" },
      { label: "HTTP", url: "http://localhost:18609" },
      { label: "Mail", url: "mailto:dev@example.com" },
    ],
  });
  assert.equal(created.nextAction, "");
  assert.equal(created.detailMd, "");
  assert.deepEqual(
    created.externalRefs.map((r) => r.url),
    [
      "",
      "",
      "",
      "https://example.com/docs",
      "http://localhost:18609",
      "mailto:dev@example.com",
    ],
  );

  const patchUndefined = UpdateTaskSchema.parse({ title: "Keep fields" });
  assert.equal(patchUndefined.nextAction, undefined);
  assert.equal(patchUndefined.detailMd, undefined);

  const patchNull = UpdateTaskSchema.parse({ nextAction: null, detailMd: null });
  assert.equal(patchNull.nextAction, "");
  assert.equal(patchNull.detailMd, "");

  for (const badUrl of [
    "javascript:alert(1)",
    "JAVASCRIPT:void(0)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "not-a-valid-url",
  ]) {
    assert.throws(
      () => ExternalRefSchema.parse({ label: "Bad", url: badUrl }),
      /Disallowed URL protocol|valid URL/,
    );
  }

  const env = await createTestEnv();
  try {
    const p1 = await env.service.createProject(
      CreateProjectSchema.parse({ name: "Core Engine" }),
    );
    assert.equal(p1.prefix, "COR");

    const p2 = await env.service.createProject(
      CreateProjectSchema.parse({ name: "中文项目", prefix: "" }),
    );
    assert.equal(p2.prefix, "PRJ");

    const p3 = await env.service.createProject(
      CreateProjectSchema.parse({ name: "AI Lab" }),
    );
    assert.equal(p3.prefix, "AIL");

    const t1 = await env.service.createTask(
      CreateTaskSchema.parse({ projectId: p1.id, title: "Active task" }),
    );
    const t2 = await env.service.createTask(
      CreateTaskSchema.parse({ projectId: p1.id, title: "Archived task" }),
    );
    await env.service.archiveTask(t2.code, true);

    const projects = await env.service.listProjects();
    const loadedP1 = projects.find((p) => p.id === p1.id);
    assert.ok(loadedP1);
    assert.equal(loadedP1.taskCount, 2);
    assert.equal(loadedP1.activeTaskCount, 1);
    assert.equal(t1.code, "COR-001");
  } finally {
    env.close();
  }
});

test("Concurrent createTask allocates unique atomic sequences and strips self-dependencies", async () => {
  const env = await createTestEnv();
  try {
    const proj = await env.service.createProject(
      CreateProjectSchema.parse({ id: "race", name: "Race", prefix: "RC" }),
    );
    const createdTasks = await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        env.service.createTask(
          CreateTaskSchema.parse({
            projectId: proj.id,
            title: `Concurrent task ${idx}`,
          }),
        ),
      ),
    );
    const codes = new Set(createdTasks.map((t) => t.code));
    assert.equal(codes.size, 12);
    for (let i = 1; i <= 12; i += 1) {
      assert.ok(codes.has(`RC-${String(i).padStart(3, "0")}`));
    }

    // Self-dependency stripped on create (next code is RC-013) and on update
    const selfDepTask = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: proj.id,
        title: "Self dep create",
        dependsOn: ["RC-013", "rc-013", "RC-001"],
      }),
    );
    assert.equal(selfDepTask.code, "RC-013");
    assert.deepEqual(selfDepTask.dependsOn, ["RC-001"]);

    const updatedSelf = await env.service.updateTask(selfDepTask.code, {
      dependsOn: ["RC-013", "RC-002"],
    });
    assert.deepEqual(updatedSelf.dependsOn, ["RC-002"]);
  } finally {
    env.close();
  }
});

test("Atomic importSnapshot enforces limits, validates references, and rolls back on failure without data loss", async () => {
  const env = await createTestEnv();
  try {
    const proj = await env.service.createProject(
      CreateProjectSchema.parse({ id: "orig", name: "Original", prefix: "ORG" }),
    );
    const origTask = await env.service.createTask(
      CreateTaskSchema.parse({ projectId: proj.id, title: "Keep me safe" }),
    );

    // 1. Unknown projectId in replace mode fails preflight without wiping existing data
    await assert.rejects(
      () =>
        env.service.importSnapshot({
          version: 1,
          mode: "replace",
          projects: [{ id: "p1", name: "P1", prefix: "P1", color: "#2563eb", nextSeq: 1 }],
          tasks: [
            {
              code: "P1-001",
              projectId: "missing-project",
              title: "Broken ref",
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
      (err: unknown) => err instanceof SlateError && err.status === 400,
    );

    // 2. Duplicate code fails preflight
    await assert.rejects(
      () =>
        env.service.importSnapshot({
          version: 1,
          mode: "replace",
          projects: [{ id: "p1", name: "P1", prefix: "P1", color: "#2563eb", nextSeq: 1 }],
          tasks: [
            {
              code: "P1-001",
              projectId: "p1",
              title: "A",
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
            {
              code: "p1-001",
              projectId: "p1",
              title: "B",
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
      (err: unknown) => err instanceof SlateError && err.status === 400,
    );

    // 3. Exceeding MAX_IMPORT_PROJECTS / MAX_IMPORT_TASKS rejected
    const tooManyProjects = Array.from({ length: MAX_IMPORT_PROJECTS + 1 }, (_, i) => ({
      id: `p-${i}`,
      name: `P ${i}`,
      prefix: "P",
      color: "#2563eb",
      nextSeq: 1,
    }));
    await assert.rejects(
      () =>
        env.service.importSnapshot({
          version: 1,
          mode: "replace",
          projects: tooManyProjects,
          tasks: [],
          notes: [],
          views: [],
        }),
      (err: unknown) => err instanceof SlateError && err.status === 400,
    );

    const tooManyTasks = Array.from({ length: MAX_IMPORT_TASKS + 1 }, (_, i) => ({
      code: `P-${i}`,
      projectId: "p1",
      title: `T ${i}`,
      bucket: "ready" as const,
      type: "feature" as const,
      priority: "P2" as const,
      urgency: "normal" as const,
      sortOrder: 0,
      tags: [],
      dependsOn: [],
      externalRefs: [],
      nextAction: "",
      detailMd: "",
    }));
    await assert.rejects(
      () =>
        env.service.importSnapshot({
          version: 1,
          mode: "replace",
          projects: [{ id: "p1", name: "P1", prefix: "P", color: "#2563eb", nextSeq: 1 }],
          tasks: tooManyTasks,
          notes: [],
          views: [],
        }),
      (err: unknown) => err instanceof SlateError && err.status === 400,
    );

    // 4. Mid-batch SQL failure rolls back entire replace transaction atomically
    const failingExecutor: SqlExecutor = {
      execute: env.executor.execute,
      query: env.executor.query,
      async batch(statements) {
        const corrupted = [
          ...statements,
          { sql: "INSERT INTO non_existent_table (x) VALUES (?)", args: [1] },
        ];
        await env.executor.batch(corrupted);
      },
    };
    const failingService = new SlateService(env.db, failingExecutor);
    await assert.rejects(() =>
      failingService.importSnapshot({
        version: 1,
        mode: "replace",
        projects: [{ id: "newp", name: "New", prefix: "NEW", color: "#2563eb", nextSeq: 1 }],
        tasks: [],
        notes: [],
        views: [],
      }),
    );

    // Original data must remain completely intact!
    const remainingProjects = await env.service.listProjects();
    assert.equal(remainingProjects.length, 1);
    assert.equal(remainingProjects[0].id, proj.id);
    const remainingTask = await env.service.getTask(origTask.code);
    assert.ok(remainingTask);
    assert.equal(remainingTask.task.title, "Keep me safe");
  } finally {
    env.close();
  }
});

test("Deleting archived task removes dependency without blocking downstream; deleting project cleans cross-project deps with note", async () => {
  const env = await createTestEnv();
  try {
    const pA = await env.service.createProject(
      CreateProjectSchema.parse({ id: "alpha", name: "Alpha", prefix: "ALP" }),
    );
    const pB = await env.service.createProject(
      CreateProjectSchema.parse({ id: "beta", name: "Beta", prefix: "BET" }),
    );

    const upstreamDone = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: pA.id,
        title: "Upstream done",
        bucket: "done",
      }),
    );
    const upstreamCross = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: pB.id,
        title: "Cross-project dep",
        bucket: "in_progress",
      }),
    );
    const downstream = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: pA.id,
        title: "Downstream task",
        dependsOn: [upstreamDone.code, upstreamCross.code],
      }),
    );

    // Archive and delete upstreamDone -> should NOT turn into free-text blocker!
    await env.service.archiveTask(upstreamDone.code, true);
    await env.service.deleteTask(upstreamDone.code);

    const afterDeleteTask = await env.service.getTask(downstream.code);
    assert.ok(afterDeleteTask);
    assert.deepEqual(afterDeleteTask.task.dependsOn, [upstreamCross.code]);
    assert.equal(afterDeleteTask.task.isBlocked, true); // still blocked by upstreamCross

    // Now delete project Beta -> removes upstreamCross from downstream and appends note
    await env.service.deleteProject(pB.id);

    const afterDeleteProject = await env.service.getTask(downstream.code);
    assert.ok(afterDeleteProject);
    assert.deepEqual(afterDeleteProject.task.dependsOn, []);
    assert.equal(afterDeleteProject.task.isBlocked, false);
    assert.equal(afterDeleteProject.notes.length, 1);
    assert.match(afterDeleteProject.notes[0].content, /Beta/);
    assert.match(afterDeleteProject.notes[0].content, new RegExp(upstreamCross.code));
  } finally {
    env.close();
  }
});

test("Restoring an auto-archived task prevents immediate re-archiving on subsequent runAutoArchive", async () => {
  const env = await createTestEnv();
  try {
    const proj = await env.service.createProject(
      CreateProjectSchema.parse({ id: "arch", name: "Arch", prefix: "ARC" }),
    );
    const task = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: proj.id,
        title: "Old done task",
        bucket: "done",
      }),
    );
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
    await env.db
      .update(tasks)
      .set({ completedAt: tenDaysAgo, updatedAt: tenDaysAgo })
      .where(eq(tasks.id, task.id));

    await env.service.updateSettings({ autoArchiveDays: 7 });
    resetAutoArchiveThrottle();
    await env.service.runAutoArchive();

    const archived = await env.service.getTask(task.code);
    assert.ok(archived?.task.archivedAt, "Task should be auto-archived after 10 days");

    // User manually restores the task (updates updatedAt to now)
    const restored = await env.service.archiveTask(task.code, false);
    assert.equal(restored.archivedAt, null);

    // 60s later auto-archive runs again -> must NOT re-archive restored task!
    resetAutoArchiveThrottle();
    await env.service.runAutoArchive();

    const afterSecondRun = await env.service.getTask(task.code);
    assert.equal(afterSecondRun?.task.archivedAt, null);
  } finally {
    env.close();
  }
});

test("Demo data never resurrects after deleting all projects and honors WLP_SEED_DEMO=0", async () => {
  // Case 1: Demo seeded once -> delete all projects -> re-init must stay empty
  const client1 = createClient({ url: "file::memory:" });
  const db1 = drizzle(client1, { schema }) as unknown as SlateDb;
  const exec1 = createLibsqlExecutor(client1);
  try {
    await ensureSchema(exec1, db1, {}, { seedDemo: true });
    const svc = new SlateService(db1, exec1);
    const initialProjects = await svc.listProjects();
    assert.ok(initialProjects.length >= 2, "Demo projects should be seeded initially");

    for (const p of initialProjects) {
      await svc.deleteProject(p.id);
    }
    assert.equal((await svc.listProjects()).length, 0);

    // Simulate server restart with a fresh WeakMap cache key
    await ensureSchema(exec1, db1, {}, { seedDemo: true });
    assert.equal((await svc.listProjects()).length, 0, "Demo data must not resurrect");
  } finally {
    client1.close();
  }

  // Case 2: seedDemo = false (WLP_SEED_DEMO=0) -> stays empty even on subsequent default boot
  const client2 = createClient({ url: "file::memory:" });
  const db2 = drizzle(client2, { schema }) as unknown as SlateDb;
  const exec2 = createLibsqlExecutor(client2);
  try {
    await ensureSchema(exec2, db2, {}, { seedDemo: false });
    const svc2 = new SlateService(db2, exec2);
    assert.equal((await svc2.listProjects()).length, 0);

    await ensureSchema(exec2, db2, {}, { seedDemo: true });
    assert.equal((await svc2.listProjects()).length, 0);
  } finally {
    client2.close();
  }
});

test("Security: CORS allowlist, session-only admin boundaries, login rate limiting, atomic admin setup, PBKDF2/pepper, Secure cookie, last_used_at throttle, and error sanitization", async () => {
  // PBKDF2 iterations clamping, legacy hash compatibility, and pepper
  assert.equal(resolvePbkdf2Iterations(undefined), DEFAULT_PBKDF2_ITERATIONS);
  assert.equal(resolvePbkdf2Iterations("500"), 10_000);
  assert.equal(resolvePbkdf2Iterations("999999"), 100_000);
  assert.equal(resolvePbkdf2Iterations("50000"), 50_000);

  const defaultHash = await hashPassword("secret123");
  assert.ok(defaultHash.startsWith("pbkdf2$50000$"));
  assert.equal(await verifyPassword("secret123", defaultHash), true);

  const legacyHash = await hashPassword("legacy-pass", { iterations: 100_000 });
  assert.ok(legacyHash.startsWith("pbkdf2$100000$"));
  assert.equal(await verifyPassword("legacy-pass", legacyHash), true);

  const pepperedHash = await hashPassword("pep-pass", {
    iterations: 10_000,
    pepper: "server-pepper",
  });
  assert.equal(
    await verifyPassword("pep-pass", pepperedHash, { pepper: "server-pepper" }),
    true,
  );
  assert.equal(
    await verifyPassword("pep-pass", pepperedHash, { pepper: "wrong-pepper" }),
    false,
  );
  assert.equal(await verifyPassword("pep-pass", pepperedHash), false);

  // Cookie Secure trusts X-Forwarded-Proto ONLY when trustProxy is true
  const proxiedReq = new Request("http://localhost:18609/api/auth/login", {
    headers: { "x-forwarded-proto": "https" },
  });
  assert.equal(isHttpsRequest(proxiedReq, false), false);
  assert.equal(isHttpsRequest(proxiedReq, true), true);
  assert.equal(
    isHttpsRequest(new Request("https://plans.example.com/api/auth/login"), false),
    true,
  );

  // Full HTTP app security tests
  const env = await createTestEnv({ pbkdf2Iterations: 10_000, passwordPepper: "pep" });
  try {
    const allowedOrigins = parseAllowedOrigins("https://allowed.example.com");
    const app = createApp(() => ({
      db: env.db,
      executor: env.executor,
      ensureReady: async () => {},
      token: "env-secret-token",
      authDisabled: false,
      allowedOrigins,
      trustProxy: true,
      pbkdf2Iterations: 10_000,
      passwordPepper: "pep",
      runtime: "node",
    }));

    // CORS: disallowed origin must NOT get ACAO or ACAC
    const badCors = await app.request("/api/health", {
      headers: { Origin: "https://evil.example.com" },
    });
    assert.equal(badCors.headers.get("access-control-allow-origin"), null);
    assert.equal(badCors.headers.get("access-control-allow-credentials"), null);

    // CORS: allowed origin gets reflected Origin + credentials
    const goodCors = await app.request("/api/health", {
      headers: { Origin: "https://allowed.example.com" },
    });
    assert.equal(
      goodCors.headers.get("access-control-allow-origin"),
      "https://allowed.example.com",
    );
    assert.equal(goodCors.headers.get("access-control-allow-credentials"), "true");

    // Atomic single-admin setup under concurrency
    const setupResults = await Promise.all(
      ["admin1", "admin2", "admin3"].map((u) =>
        app.request("/api/auth/setup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: u, password: "password123" }),
        }),
      ),
    );
    const successes = setupResults.filter((r) => r.status === 200);
    const forbidden = setupResults.filter((r) => r.status === 403);
    assert.equal(successes.length, 1);
    assert.equal(forbidden.length, 2);

    const dbUsers = await env.db.select().from(users);
    assert.equal(dbUsers.length, 1);
    assert.equal(dbUsers[0].id, ADMIN_USER_ID);

    const sessionCookie = extractSessionCookie(successes[0]);

    // Session can create an API key
    const keyRes = await app.request("/api/keys", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: sessionCookie,
      },
      body: JSON.stringify({ name: "CI key" }),
    });
    assert.equal(keyRes.status, 201);
    const createdKey = (await keyRes.json()) as {
      key: string;
      item: { id: string };
    };

    const proj = await env.service.createProject(
      CreateProjectSchema.parse({ id: "sec", name: "Sec", prefix: "SEC" }),
    );

    // Privilege separation: api_key & env_token get 403 on all session-only routes
    for (const bearer of [createdKey.key, "env-secret-token"]) {
      const authHeaders = {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
      };
      const checks = [
        app.request("/api/keys", { method: "GET", headers: authHeaders }),
        app.request("/api/keys", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ name: "Sneaky" }),
        }),
        app.request(`/api/keys/${createdKey.item.id}`, {
          method: "DELETE",
          headers: authHeaders,
        }),
        app.request("/api/auth/password", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            currentPassword: "password123",
            newPassword: "newpassword123",
          }),
        }),
        app.request("/api/export", { method: "GET", headers: authHeaders }),
        app.request("/api/import", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ version: 1, mode: "merge" }),
        }),
        app.request(`/api/projects/${proj.id}`, {
          method: "DELETE",
          headers: authHeaders,
        }),
        app.request("/api/settings", {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ autoArchiveDays: 14 }),
        }),
      ];
      for (const res of await Promise.all(checks)) {
        assert.equal(res.status, 403);
        const body = (await res.json()) as { error: string };
        assert.equal(body.error, "Session authentication required");
      }
    }

    // api_keys.last_used_at write throttle (within 5 minutes does not update)
    const firstKeyUse = await app.request("/api/projects", {
      headers: { Authorization: `Bearer ${createdKey.key}` },
    });
    assert.equal(firstKeyUse.status, 200);
    const keyRow1 = (
      await env.db.select().from(apiKeys).where(eq(apiKeys.id, createdKey.item.id))
    )[0];
    assert.ok(keyRow1.lastUsedAt);
    const fixedRecent = new Date(Date.now() - 60_000).toISOString();
    await env.db
      .update(apiKeys)
      .set({ lastUsedAt: fixedRecent })
      .where(eq(apiKeys.id, createdKey.item.id));
    await app.request("/api/projects", {
      headers: { Authorization: `Bearer ${createdKey.key}` },
    });
    const keyRow2 = (
      await env.db.select().from(apiKeys).where(eq(apiKeys.id, createdKey.item.id))
    )[0];
    assert.equal(keyRow2.lastUsedAt, fixedRecent);

    // Older than 5 minutes SHOULD update last_used_at
    const staleTime = new Date(
      Date.now() - API_KEY_LAST_USED_THROTTLE_MS - 10_000,
    ).toISOString();
    await env.db
      .update(apiKeys)
      .set({ lastUsedAt: staleTime })
      .where(eq(apiKeys.id, createdKey.item.id));
    await app.request("/api/projects", {
      headers: { Authorization: `Bearer ${createdKey.key}` },
    });
    const keyRow3 = (
      await env.db.select().from(apiKeys).where(eq(apiKeys.id, createdKey.item.id))
    )[0];
    assert.notEqual(keyRow3.lastUsedAt, staleTime);

    // Login rate limiting: 5 failures per (ip, user) -> 6th returns 429; 20 failures IP-wide -> 21st returns 429
    for (let i = 0; i < 20; i += 1) {
      const failRes = await app.request("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "203.0.113.10",
        },
        body: JSON.stringify({ username: `nonexistent-${i}`, password: "wrong" }),
      });
      assert.equal(failRes.status, 401);
    }
    const blockedByIp = await app.request("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "203.0.113.10",
      },
      body: JSON.stringify({ username: "another-user", password: "wrong" }),
    });
    assert.equal(blockedByIp.status, 429);

    // Unknown error sanitization: returns 500 Internal Server Error without leaking details
    const brokenApp = createApp(() => ({
      db: env.db,
      executor: env.executor,
      ensureReady: async () => {
        throw new Error("Sensitive sqlite path /secret/prod.db failed");
      },
      authDisabled: true,
      runtime: "node",
    }));
    const errRes = await brokenApp.request("/api/projects");
    assert.equal(errRes.status, 500);
    const errBody = (await errRes.json()) as { error: string };
    assert.equal(errBody.error, "Internal Server Error");
  } finally {
    env.close();
  }
});

test("Filtering semantics (tag AND intersection, digest q/epic/type) and all 9 MCP tools", async () => {
  const env = await createTestEnv();
  try {
    const app = createApp(() => ({
      db: env.db,
      executor: env.executor,
      ensureReady: async () => {},
      authDisabled: true,
      runtime: "node",
    }));

    // 1. tools/list exposes all 9 tools
    const listRes = await callMcp(app, "tools/list");
    const toolNames = (listRes.result?.tools ?? []).map((t) => t.name).sort();
    assert.deepEqual(toolNames, [
      "append_note",
      "archive_task",
      "create_project",
      "get_digest",
      "get_task",
      "list_projects",
      "move_task",
      "query_tasks",
      "upsert_task",
    ]);

    // 2. create_project via MCP (with auto-derived prefix)
    const createProjRes = await callMcp(app, "tools/call", {
      name: "create_project",
      arguments: { name: "Roadmap Core" },
    });
    assert.ok(!createProjRes.result?.isError);
    const createdProj = JSON.parse(createProjRes.result!.content![0].text) as {
      project: { id: string; prefix: string };
    };
    assert.equal(createdProj.project.prefix, "ROA");

    // 3. upsert_task (create)
    const t1Res = await callMcp(app, "tools/call", {
      name: "upsert_task",
      arguments: {
        projectId: createdProj.project.id,
        title: "Build sync engine",
        type: "feature",
        epic: "SyncV2",
        tags: ["backend", "sync"],
        priority: "P0",
        urgency: "urgent",
      },
    });
    const t1 = JSON.parse(t1Res.result!.content![0].text).task as {
      code: string;
      updatedAt: string;
    };

    const t2Res = await callMcp(app, "tools/call", {
      name: "upsert_task",
      arguments: {
        projectId: createdProj.project.id,
        title: "Fix cache bug",
        type: "bug",
        epic: "SyncV2",
        tags: ["backend"],
        priority: "P1",
        urgency: "normal",
      },
    });
    const t2 = JSON.parse(t2Res.result!.content![0].text).task as { code: string };

    // 4. upsert_task (update by code WITHOUT title!)
    const updateRes = await callMcp(app, "tools/call", {
      name: "upsert_task",
      arguments: {
        code: t1.code,
        nextAction: "Ship v1",
      },
    });
    assert.ok(!updateRes.result?.isError);
    const updatedT1 = JSON.parse(updateRes.result!.content![0].text) as {
      task: { title: string; nextAction: string };
      created: boolean;
    };
    assert.equal(updatedT1.created, false);
    assert.equal(updatedT1.task.title, "Build sync engine");
    assert.equal(updatedT1.task.nextAction, "Ship v1");

    // 5. move_task & append_note & get_task
    const moveRes = await callMcp(app, "tools/call", {
      name: "move_task",
      arguments: {
        code: t2.code,
        bucket: "in_progress",
        note: "Investigating root cause",
      },
    });
    assert.ok(!moveRes.result?.isError);

    const noteRes = await callMcp(app, "tools/call", {
      name: "append_note",
      arguments: { code: t2.code, content: "Found race condition" },
    });
    assert.ok(!noteRes.result?.isError);

    const getTaskRes = await callMcp(app, "tools/call", {
      name: "get_task",
      arguments: { code: t2.code },
    });
    const fullT2 = JSON.parse(getTaskRes.result!.content![0].text) as {
      task: { bucket: string };
      notes: Array<{ content: string }>;
    };
    assert.equal(fullT2.task.bucket, "in_progress");
    assert.equal(fullT2.notes.length, 2);

    // 6. HTTP GET /api/tasks tag multi-value AND intersection
    const andRes = await app.request("/api/tasks?tag=backend,sync");
    assert.equal(andRes.status, 200);
    const andBody = (await andRes.json()) as { tasks: Array<{ code: string }> };
    assert.deepEqual(
      andBody.tasks.map((t) => t.code),
      [t1.code],
    );

    // 7. HTTP GET /api/digest supports q, epic, type
    const digestHttp = await app.request("/api/digest?epic=SyncV2&type=bug&q=cache");
    assert.equal(digestHttp.status, 200);
    const digestHttpBody = (await digestHttp.json()) as {
      digest: { total: number };
    };
    assert.equal(digestHttpBody.digest.total, 1);

    // 8. MCP get_digest supports epic, type, q
    const digestMcp = await callMcp(app, "tools/call", {
      name: "get_digest",
      arguments: { epic: "SyncV2", type: "feature", q: "sync" },
    });
    const digestMcpBody = JSON.parse(digestMcp.result!.content![0].text) as {
      digest: { total: number; recommended: { code: string } | null };
    };
    assert.equal(digestMcpBody.digest.total, 1);
    assert.equal(digestMcpBody.digest.recommended?.code, t1.code);

    // 9. archive_task + list_projects (activeTaskCount vs taskCount) + query_tasks pagination/archived/updatedSince
    const archRes = await callMcp(app, "tools/call", {
      name: "archive_task",
      arguments: { code: t2.code, archived: true },
    });
    assert.ok(!archRes.result?.isError);

    const projectsMcp = await callMcp(app, "tools/call", {
      name: "list_projects",
      arguments: {},
    });
    const projectsBody = JSON.parse(projectsMcp.result!.content![0].text) as {
      projects: Array<{ activeTaskCount: number; taskCount: number }>;
    };
    assert.equal(projectsBody.projects[0].taskCount, 2);
    assert.equal(projectsBody.projects[0].activeTaskCount, 1);

    const page1Res = await callMcp(app, "tools/call", {
      name: "query_tasks",
      arguments: { archived: "include", limit: 1, offset: 0 },
    });
    const page1 = JSON.parse(page1Res.result!.content![0].text) as {
      tasks: Array<{ code: string }>;
      total: number;
      hasMore: boolean;
    };
    assert.equal(page1.total, 2);
    assert.equal(page1.tasks.length, 1);
    assert.equal(page1.hasMore, true);

    const onlyArchivedRes = await callMcp(app, "tools/call", {
      name: "query_tasks",
      arguments: { archived: "only" },
    });
    const onlyArchived = JSON.parse(onlyArchivedRes.result!.content![0].text) as {
      tasks: Array<{ code: string }>;
      total: number;
      hasMore: boolean;
    };
    assert.equal(onlyArchived.total, 1);
    assert.equal(onlyArchived.tasks[0].code, t2.code);
    assert.equal(onlyArchived.hasMore, false);

    // updatedSince future timestamp filters out older tasks
    const futureIso = new Date(Date.now() + 60_000).toISOString();
    const sinceRes = await callMcp(app, "tools/call", {
      name: "query_tasks",
      arguments: { archived: "include", updatedSince: futureIso },
    });
    const sinceBody = JSON.parse(sinceRes.result!.content![0].text) as {
      tasks: unknown[];
      total: number;
    };
    assert.equal(sinceBody.total, 0);
  } finally {
    env.close();
  }
});
