import assert from "node:assert/strict";
import test from "node:test";
import { createClient, type Client, type InArgs } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp } from "../src/app.js";
import { computeDigest, compareTasks as backendCompareTasks } from "../src/core/logic.js";
import { SlateService } from "../src/core/service.js";
import { CreateProjectSchema, CreateTaskSchema } from "../src/core/types.js";
import { ensureSchema, type SqlExecutor, type SqlStatement } from "../src/db/init.js";
import { schema, type SlateDb } from "../src/db/schema.js";
import type { Project, Task } from "../web/src/lib/types.js";
import {
  clearWorkspaceCache,
  readWorkspaceCache,
  WORKSPACE_CACHE_KEY,
  writeWorkspaceCache,
} from "../web/src/lib/workspaceCache.js";
import {
  applyProjectCounts,
  compareTasks as webCompareTasks,
  computeActiveUpdatedChecksum,
  deriveAvailableEpics,
  deriveAvailableTags,
  deriveDigest,
  deriveProjectCounts,
  filterWorkspaceTasks,
  recomputeTaskDependencies,
  type LocalDepState,
} from "../web/src/lib/workspaceLogic.js";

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

async function createTestApp() {
  const client = createClient({ url: "file::memory:" });
  await client.execute("PRAGMA foreign_keys = ON");
  const db = drizzle(client, { schema }) as unknown as SlateDb;
  const executor = createLibsqlExecutor(client);
  await ensureSchema(executor, db, client, { seedDemo: false, pbkdf2Iterations: 10_000 });
  const service = new SlateService(db, executor);
  const app = createApp(() => ({
    db,
    executor,
    ensureReady: async () => {},
    authDisabled: true,
    runtime: "node",
  }));
  return { client, service, app, close: () => client.close() };
}

async function fetchProbe(app: ReturnType<typeof createApp>) {
  const res = await app.request("/api/digest?probe=1");
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    probe: {
      revision: string;
      activeTaskCount: number;
      archivedCount: number;
      projectCount: number;
      maxActiveTaskUpdatedAt: string;
      activeUpdatedChecksum: string;
    };
  };
  return body.probe;
}

test("GET /api/digest?probe=1 detects all workspace mutations while keeping GET /api/digest backward-compatible", async () => {
  const env = await createTestApp();
  try {
    const p0 = await fetchProbe(env.app);
    assert.equal(p0.activeTaskCount, 0);
    assert.equal(p0.archivedCount, 0);
    assert.equal(p0.projectCount, 0);
    assert.equal(p0.maxActiveTaskUpdatedAt, "");

    // Stable when nothing changed
    const p0Again = await fetchProbe(env.app);
    assert.equal(p0Again.revision, p0.revision);

    // 1. Create empty project -> revision changes
    const projA = await env.service.createProject(
      CreateProjectSchema.parse({ id: "alpha", name: "Alpha", prefix: "ALP" }),
    );
    const p1 = await fetchProbe(env.app);
    assert.notEqual(p1.revision, p0.revision);
    assert.equal(p1.projectCount, 1);

    // 2. Create task -> revision & activeTaskCount change
    const task1 = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: projA.id,
        title: "Initial task",
        bucket: "ready",
        priority: "P1",
        urgency: "urgent",
      }),
    );
    const p2 = await fetchProbe(env.app);
    assert.notEqual(p2.revision, p1.revision);
    assert.equal(p2.activeTaskCount, 1);
    assert.equal(p2.maxActiveTaskUpdatedAt, task1.updatedAt);

    // 3. Edit task metadata/detailMd without changing counts -> revision changes
    const updated = await env.service.updateTask(task1.code, {
      detailMd: "Updated markdown details",
    });
    const p3 = await fetchProbe(env.app);
    assert.notEqual(p3.revision, p2.revision);
    assert.equal(p3.maxActiveTaskUpdatedAt, updated.updatedAt);

    // 3b. Checksum parity with frontend computeActiveUpdatedChecksum + detects non-max task edits
    const task2 = await env.service.createTask(
      CreateTaskSchema.parse({
        projectId: projA.id,
        title: "Second task with newer timestamp",
      }),
    );
    const p3b = await fetchProbe(env.app);
    assert.equal(
      p3b.activeUpdatedChecksum,
      computeActiveUpdatedChecksum([updated, task2] as unknown as Task[]),
    );
    // Even if an older task is edited before a newer future timestamp, checksum & revision change
    const updatedOlder = await env.service.updateTask(task1.code, {
      title: "Edited older task",
    });
    const p3c = await fetchProbe(env.app);
    assert.notEqual(p3c.revision, p3b.revision);
    assert.notEqual(p3c.activeUpdatedChecksum, p3b.activeUpdatedChecksum);
    assert.equal(
      p3c.activeUpdatedChecksum,
      computeActiveUpdatedChecksum([updatedOlder, task2] as unknown as Task[]),
    );
    await env.service.archiveTask(task2.code, true);
    await env.service.deleteTask(task2.code);

    // 4. Append note & delete note -> revision changes on both
    const note = await env.service.addNote(task1.code, "AI agent progress update");
    const p4 = await fetchProbe(env.app);
    assert.notEqual(p4.revision, p3.revision);

    await env.service.deleteNote(task1.code, note.id);
    const p5 = await fetchProbe(env.app);
    assert.notEqual(p5.revision, p4.revision);

    // 5. Archive task -> activeTaskCount & archivedCount change
    await env.service.archiveTask(task1.code, true);
    const p6 = await fetchProbe(env.app);
    assert.notEqual(p6.revision, p5.revision);
    assert.equal(p6.activeTaskCount, 0);
    assert.equal(p6.archivedCount, 1);

    // 6. Permanently delete archived task -> archivedCount & revision change
    await env.service.deleteTask(task1.code);
    const p7 = await fetchProbe(env.app);
    assert.notEqual(p7.revision, p6.revision);
    assert.equal(p7.archivedCount, 0);

    // 7. Delete empty project -> projectCount & revision change
    await env.service.deleteProject(projA.id);
    const p8 = await fetchProbe(env.app);
    assert.notEqual(p8.revision, p7.revision);
    assert.equal(p8.projectCount, 0);

    // Normal GET /api/digest stays unchanged
    const digestRes = await env.app.request("/api/digest");
    assert.equal(digestRes.status, 200);
    const digestBody = (await digestRes.json()) as {
      digest: { total: number; counts: Record<string, number>; recommended: unknown };
      probe?: unknown;
    };
    assert.equal(digestBody.digest.total, 0);
    assert.equal(digestBody.digest.recommended, null);
    assert.equal(digestBody.probe, undefined);
  } finally {
    env.close();
  }
});

function makeTask(overrides: Partial<Task> & { code: string; projectId: string }): Task {
  return {
    id: overrides.id ?? overrides.code,
    code: overrides.code,
    projectId: overrides.projectId,
    title: overrides.title ?? `Task ${overrides.code}`,
    bucket: overrides.bucket ?? "ready",
    type: overrides.type ?? "feature",
    priority: overrides.priority ?? "P2",
    urgency: overrides.urgency ?? "normal",
    quadrant: overrides.quadrant ?? "Q4",
    sortOrder: overrides.sortOrder ?? 0,
    epic: overrides.epic ?? null,
    tags: overrides.tags ?? [],
    dependsOn: overrides.dependsOn ?? [],
    cancelledDeps: overrides.cancelledDeps ?? [],
    externalRefs: overrides.externalRefs ?? [],
    nextAction: overrides.nextAction ?? "",
    isBlocked: overrides.isBlocked ?? false,
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-01-01T00:00:00.000Z",
    archivedAt: overrides.archivedAt ?? null,
  };
}

test("Frontend local-first derivation matches backend sorting, filtering, digest, tags, epics, and project counts", () => {
  const tasks: Task[] = [
    makeTask({
      code: "A-001",
      projectId: "proj-a",
      title: "Fix login crash",
      bucket: "ready",
      priority: "P0",
      urgency: "urgent",
      quadrant: "Q1",
      tags: ["auth", "mobile"],
      epic: "Auth",
      nextAction: "Check token refresh",
      updatedAt: "2026-01-02T00:00:00.000Z",
    }),
    makeTask({
      code: "A-002",
      projectId: "proj-a",
      title: "Blocked ready task",
      bucket: "ready",
      priority: "P0",
      urgency: "urgent",
      quadrant: "Q1",
      isBlocked: true,
      dependsOn: ["A-001"],
      tags: ["auth"],
      epic: "Auth",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-03T00:00:00.000Z",
    }),
    makeTask({
      code: "A-003",
      projectId: "proj-a",
      title: "Completed auth migration",
      bucket: "done",
      priority: "P1",
      urgency: "soon",
      quadrant: "Q1",
      tags: ["auth", "backend"],
      epic: "Auth",
    }),
    makeTask({
      code: "B-001",
      projectId: "proj-b",
      title: "Design dashboard",
      bucket: "in_progress",
      priority: "P1",
      urgency: "normal",
      quadrant: "Q2",
      tags: ["ui"],
      epic: "Web",
    }),
  ];

  // Sorting parity with backend compareTasks
  const webSorted = [...tasks].sort(webCompareTasks).map((t) => t.code);
  const backendSorted = [...tasks]
    .sort((a, b) =>
      backendCompareTasks(
        a as unknown as Parameters<typeof backendCompareTasks>[0],
        b as unknown as Parameters<typeof backendCompareTasks>[1],
      ),
    )
    .map((t) => t.code);
  assert.deepEqual(webSorted, backendSorted);

  // AND tag filtering + project filtering
  const filteredAuthMobile = filterWorkspaceTasks(tasks, {
    projectId: "proj-a",
    tags: ["auth", "mobile"],
  });
  assert.deepEqual(
    filteredAuthMobile.map((t) => t.code),
    ["A-001"],
  );

  // Search q matching across code, title, nextAction, epic, tags
  const searchMatched = filterWorkspaceTasks(tasks, { q: "token refresh" });
  assert.deepEqual(
    searchMatched.map((t) => t.code),
    ["A-001"],
  );

  // Digest ignores bucket filter (so sidebar bucket counts stay visible when clicking a bucket)
  const digest = deriveDigest(tasks, { projectId: "proj-a", bucket: "done", tags: [] });
  const backendDigest = computeDigest(
    tasks.filter((t) => t.projectId === "proj-a") as unknown as Parameters<
      typeof computeDigest
    >[0],
    digest.updatedAt,
  );
  assert.equal(digest.total, backendDigest.total);
  assert.deepEqual(digest.counts, backendDigest.counts);
  assert.deepEqual(digest.quadrants, backendDigest.quadrants);
  assert.equal(digest.blockedCount, backendDigest.blockedCount);
  assert.equal(digest.recommended?.code, "A-001");
  assert.equal(digest.recommended?.code, backendDigest.recommended?.code);

  // Available tags preserve project-scoped 0-count tags when narrowed by filter
  const availableTags = deriveAvailableTags(tasks, filteredAuthMobile, "proj-a", "en");
  assert.deepEqual(availableTags, [
    { name: "auth", count: 1 },
    { name: "mobile", count: 1 },
    { name: "backend", count: 0 },
  ]);

  // Available epics scoped by project
  const epicsA = deriveAvailableEpics(tasks, "proj-a", "en");
  assert.deepEqual(epicsA, [{ name: "Auth", total: 3, done: 1 }]);

  // Project counts & immediate activeTaskCount sync
  const counts = deriveProjectCounts(tasks);
  assert.deepEqual(counts, { "proj-a": 3, "proj-b": 1 });
  const projects: Project[] = [
    { id: "proj-a", name: "A", activeTaskCount: 1, taskCount: 3 },
    { id: "proj-b", name: "B", activeTaskCount: 1, taskCount: 1 },
  ];
  const syncedProjects = applyProjectCounts(projects, counts);
  assert.equal(syncedProjects[0].activeTaskCount, 3);
  assert.equal(syncedProjects[0].taskCount, 5); // preserved 2 archived tasks + 3 active
});

test("Local dependency recomputation reflects done, archive (done vs cancelled), restore, delete, and preserves archived-done deps", () => {
  const upstream = makeTask({ code: "A-001", projectId: "p", bucket: "in_progress" });
  const downstream = makeTask({
    code: "A-002",
    projectId: "p",
    bucket: "ready",
    dependsOn: ["A-001"],
    isBlocked: true,
  });
  const archivedDoneConsumer = makeTask({
    code: "A-003",
    projectId: "p",
    bucket: "ready",
    dependsOn: ["OLD-001"],
    isBlocked: false,
    cancelledDeps: [],
  });

  // 1. Upstream moves to done -> downstream unblocks immediately; unrelated task preserved
  const afterDone = recomputeTaskDependencies(
    [{ ...upstream, bucket: "done" }, downstream, archivedDoneConsumer],
    { changedCodes: ["A-001"] },
  );
  assert.equal(afterDone.find((t) => t.code === "A-002")?.isBlocked, false);
  assert.deepEqual(afterDone.find((t) => t.code === "A-002")?.cancelledDeps, []);
  assert.equal(afterDone.find((t) => t.code === "A-003"), archivedDoneConsumer);

  // 2. Incomplete upstream archived -> moves into cancelledDeps and unblocks downstream
  const cancelExtra = new Map<string, LocalDepState>([
    ["A-001", { bucket: "in_progress", archivedAt: "2026-01-05T00:00:00.000Z" }],
  ]);
  const afterCancelArchive = recomputeTaskDependencies(
    [downstream, archivedDoneConsumer],
    { changedCodes: ["A-001"], extraDepStates: cancelExtra },
  );
  const cancelledDownstream = afterCancelArchive.find((t) => t.code === "A-002")!;
  assert.equal(cancelledDownstream.isBlocked, false);
  assert.deepEqual(cancelledDownstream.cancelledDeps, ["A-001"]);

  // 3. Restoring cancelled upstream -> re-blocks downstream and clears cancelledDeps
  const afterRestore = recomputeTaskDependencies(
    [upstream, cancelledDownstream, archivedDoneConsumer],
    { changedCodes: ["A-001"] },
  );
  const reblockedDownstream = afterRestore.find((t) => t.code === "A-002")!;
  assert.equal(reblockedDownstream.isBlocked, true);
  assert.deepEqual(reblockedDownstream.cancelledDeps, []);

  // 4. Permanently deleting upstream -> strips from dependsOn and unblocks
  const afterDelete = recomputeTaskDependencies([reblockedDownstream], {
    removedCodes: new Set(["A-001"]),
  });
  assert.deepEqual(afterDelete[0].dependsOn, []);
  assert.equal(afterDelete[0].isBlocked, false);

  // 5. Adding another dep to a task with pre-existing archived-done dep preserves archived-done as resolved
  const withNewDep = recomputeTaskDependencies(
    [
      { ...upstream, bucket: "done" },
      { ...archivedDoneConsumer, dependsOn: ["OLD-001", "A-001"] },
    ],
    { selfChangedCodes: ["A-003"] },
  );
  assert.equal(withNewDep.find((t) => t.code === "A-003")?.isBlocked, false);
});

test("Workspace localStorage SWR cache handles hydration, detailMd stripping, corruption, quota errors, and logout wipe", () => {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };

  const prevStorageDesc = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: mockStorage,
  });

  try {
    const taskWithDetail: Task = {
      ...makeTask({ code: "C-001", projectId: "p1", title: "Cached" }),
      detailMd: "Secret large markdown body",
      description: "Legacy description",
    };

    writeWorkspaceCache({
      projects: [{ id: "p1", name: "Proj 1", activeTaskCount: 1, taskCount: 1 }],
      allTasks: [taskWithDetail],
      archivedCount: 4,
    });

    const loaded = readWorkspaceCache();
    assert.ok(loaded);
    assert.equal(loaded.version, 1);
    assert.equal(loaded.archivedCount, 4);
    assert.equal(loaded.projects.length, 1);
    assert.equal(loaded.allTasks.length, 1);
    assert.equal("detailMd" in loaded.allTasks[0], false);
    assert.equal("description" in loaded.allTasks[0], false);

    // Corrupt JSON is safely ignored and cleaned up
    store.set(WORKSPACE_CACHE_KEY, "{not valid json");
    assert.equal(readWorkspaceCache(), null);
    assert.equal(store.has(WORKSPACE_CACHE_KEY), false);

    // Wrong version is rejected and cleaned up
    store.set(
      WORKSPACE_CACHE_KEY,
      JSON.stringify({ version: 99, savedAt: "2026-01-01", projects: [], allTasks: [], archivedCount: 0 }),
    );
    assert.equal(readWorkspaceCache(), null);
    assert.equal(store.has(WORKSPACE_CACHE_KEY), false);

    // Clear on logout leaves zero task data
    writeWorkspaceCache({
      projects: [{ id: "p1", name: "Proj 1" }],
      allTasks: [taskWithDetail],
      archivedCount: 1,
    });
    assert.equal(store.has(WORKSPACE_CACHE_KEY), true);
    clearWorkspaceCache();
    assert.equal(store.has(WORKSPACE_CACHE_KEY), false);

    // Quota / private-mode errors never throw
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: {
        ...mockStorage,
        setItem() {
          throw new Error("QuotaExceededError");
        },
        getItem() {
          throw new Error("SecurityError");
        },
        removeItem() {
          throw new Error("SecurityError");
        },
      },
    });
    assert.doesNotThrow(() =>
      writeWorkspaceCache({ projects: [], allTasks: [], archivedCount: 0 }),
    );
    assert.equal(readWorkspaceCache(), null);
    assert.doesNotThrow(() => clearWorkspaceCache());
  } finally {
    if (!prevStorageDesc) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      Object.defineProperty(globalThis, "localStorage", prevStorageDesc);
    }
  }
});
