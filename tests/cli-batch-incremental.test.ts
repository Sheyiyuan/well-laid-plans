import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createClient, type InArgs } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp } from "../src/app.js";
import {
  applyDependsOnPatch,
  applyExternalRefsPatch,
  applyTagPatch,
} from "../src/core/logic.js";
import { SlateService, type TaskListResult } from "../src/core/service.js";
import {
  CreateTaskSchema,
  MAX_BATCH_TASK_CODES,
  type Task,
  type TaskBatchItem,
  type TaskBatchResult,
  type TaskNote,
  type TaskSummary,
  type TaskWithNotes,
} from "../src/core/types.js";
import { ensureSchema, type SqlExecutor } from "../src/db/init.js";
import { schema, type SlateDb } from "../src/db/schema.js";

async function setup(t: TestContext) {
  const client = createClient({ url: "file::memory:" });
  t.after(() => client.close());
  const queries: { sql: string; params: unknown[] }[] = [];
  const db = drizzle(client, {
    schema,
    logger: { logQuery: (sql, params) => queries.push({ sql, params }) },
  }) as unknown as SlateDb;
  const executor: SqlExecutor = {
    async execute(sql, args = []) {
      await client.execute({ sql, args: args as InArgs });
    },
    async query<T>(sql: string, args: readonly unknown[] = []) {
      const { rows } = await client.execute({ sql, args: args as InArgs });
      return rows as unknown as T[];
    },
    async batch(statements) {
      await client.batch(
        statements.map(({ sql, args = [] }) => ({ sql, args: args as InArgs })),
        "write",
      );
    },
  };
  await ensureSchema(executor, db, client, { seedDemo: false });
  queries.length = 0;
  const service = new SlateService(db, executor);
  const app = createApp(() => ({
    db, executor, runtime: "node", authDisabled: true, ensureReady: async () => {},
  }));

  function create(title: string, fields = {}) {
    return service.createTask(CreateTaskSchema.parse({ title, ...fields }));
  }

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    status = 200,
    ifMatch?: string,
  ) {
    const response = await app.request(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(ifMatch ? { "If-Match": ifMatch } : {}),
      },
      body: JSON.stringify(body),
    });
    const data = await response.json() as T;
    assert.equal(response.status, status, JSON.stringify(data));
    return { data, etag: response.headers.get("ETag") };
  }

  async function tool<T>(name: string, args: object, expectError = false) {
    const { data } = await request<{
      result: { content: { text: string }[]; isError?: boolean };
    }>("POST", "/mcp", {
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
    });
    const text = data.result.content[0].text;
    assert.equal(Boolean(data.result.isError), expectError, text);
    return JSON.parse(text) as T;
  }

  return { client, queries, service, create, request, tool };
}

test("tag edits trim, retain case, remove first and append once in order", () => {
  const existing = [" one ", "Two", "one", "two", "three"];
  const add = [" Two ", "four", "four", "one"];
  const remove = ["Two ", "missing"];
  const result = applyTagPatch(existing, add, remove);
  assert.deepEqual(result, ["one", "two", "three", "Two", "four"]);
  assert.deepEqual(applyTagPatch(result, add), result);
  assert.deepEqual(applyTagPatch(result, undefined, ["absent"]), result);
  assert.deepEqual(existing, [" one ", "Two", "one", "two", "three"]);
});

test("dependency edits ignore case and self, preserving the first spelling and order", () => {
  const existing = [" Ab-1 ", "AB-2", "ab-1", "Review"];
  const add = [" ab-2 ", "AB-1", "review", "aB-3", "Ab-3", " self-1 "];
  const result = applyDependsOnPatch(existing, " SELF-1 ", add, [" ab-2 ", "missing"]);
  assert.deepEqual(result, ["Ab-1", "Review", "ab-2", "aB-3"]);
  assert.deepEqual(applyDependsOnPatch(result, "SELF-1", add), result);
  assert.deepEqual(applyDependsOnPatch(result, "SELF-1", [], ["absent"]), result);
});

test("reference edits match trimmed labels or URLs and deduplicate additions", () => {
  const docs = { label: "Docs", url: "https://example.org/docs" };
  const blank = { label: "Offline", url: "" };
  const other = { label: "Docs", url: "https://example.org/other" };
  const newDocs = { label: "Guide", url: docs.url };
  const add = [
    newDocs,
    { label: "Copy", url: ` ${docs.url} ` },
    { label: " Offline ", url: " " },
    { label: "Other", url: other.url },
    { label: "Offline", url: "mailto:user@example.org" },
  ];
  const result = applyExternalRefsPatch(
    [docs, blank, other, { label: " Old ", url: "" }],
    add,
    [" Old", ` ${docs.url} `, "absent", ""],
  );
  assert.deepEqual(result, [blank, other, newDocs, add[4]]);
  assert.deepEqual(applyExternalRefsPatch(result, add), result);
  assert.deepEqual(applyExternalRefsPatch(result, [], ["missing"]), result);
  assert.deepEqual(applyExternalRefsPatch(result, [], ["Offline"]), [other, newDocs]);
});

type UpdateResult = { task: Task; note: TaskNote };
type Conflict = { code: string; currentTask: Task };

test("PATCH edits all lists with one update, note timestamp and ETag", async (t) => {
  const { client, create, request, service } = await setup(t);
  const completed = await create("Completed", { bucket: "done" });
  const task = await create("Edit", {
    tags: ["old", "keep"],
    dependsOn: ["Blocker"],
    externalRefs: [{ label: "old" }, { label: "Docs", url: "https://example.org" }],
    detailMd: "preserve",
  });
  await client.execute("CREATE TABLE changes_log (updated_at TEXT)");
  await client.execute(`CREATE TRIGGER count_updates AFTER UPDATE ON tasks BEGIN
    INSERT INTO changes_log VALUES (NEW.updated_at);
  END`);
  const path = `/api/tasks/${task.code.toLowerCase()}`;
  const { data, etag } = await request<UpdateResult>("PATCH", path, {
    removeTags: [" old ", "missing"],
    addTags: ["old", " new ", "new"],
    removeDependsOn: ["bLOCKER"],
    addDependsOn: [task.code.toLowerCase(), completed.code, completed.code.toLowerCase()],
    removeExternalRefs: ["old", " https://example.org "],
    addExternalRefs: [{ label: " Guide ", url: "https://example.org" }, { label: "file" }],
    note: "  now ready  ",
  }, 200, `W/"${task.updatedAt}"`);
  assert.deepEqual(data.task.tags, ["keep", "old", "new"]);
  assert.deepEqual(data.task.dependsOn, [completed.code]);
  assert.equal(data.task.isBlocked, false);
  assert.deepEqual(data.task.externalRefs, [
    { label: "Guide", url: "https://example.org" }, { label: "file", url: "" },
  ]);
  assert.equal(data.task.detailMd, "preserve");
  assert.equal(data.note.content, "now ready");
  assert.equal(data.note.taskCode, task.code);
  assert.equal(data.note.createdAt, data.task.updatedAt);
  assert.ok(data.task.updatedAt > task.updatedAt);
  assert.equal(etag, `W/"${data.task.updatedAt}"`);
  assert.equal((await client.execute("SELECT * FROM changes_log")).rows.length, 1);
  assert.deepEqual(await service.getTask(task.code), { task: data.task, notes: [data.note] });

  const plain = await request<{ task: Task }>("PATCH", path, {
    tags: [], addDependsOn: ["new"], expectedUpdatedAt: data.task.updatedAt,
  });
  assert.deepEqual(Object.keys(plain.data), ["task"]);
  assert.deepEqual(plain.data.task.tags, []);
  assert.deepEqual(plain.data.task.dependsOn, [completed.code, "new"]);
  assert.equal(plain.etag, `W/"${plain.data.task.updatedAt}"`);
});

const incompatible = [
  { tags: [], addTags: [] }, { tags: [], removeTags: [] },
  { dependsOn: [], addDependsOn: [] }, { dependsOn: [], removeDependsOn: [] },
  { externalRefs: [], addExternalRefs: [] }, { externalRefs: [], removeExternalRefs: [] },
];

test("PATCH rejects conflicting lists, empty items, unsafe references and blank notes", async (t) => {
  const { create, request, service } = await setup(t);
  const task = await create("Validation");
  for (const patch of [
    ...incompatible,
    { addTags: [" "] }, { removeTags: [""] },
    { addDependsOn: [""] }, { removeDependsOn: [" "] },
    { addExternalRefs: [{ label: "bad", url: "javascript:alert(1)" }] },
    { removeExternalRefs: [" "] }, { note: "" }, { note: " \t " },
  ]) {
    await request("PATCH", `/api/tasks/${task.code}`, patch, 400);
  }
  assert.deepEqual(await service.getTask(task.code), { task, notes: [] });
});

test("PATCH rejects stale versions from the body or If-Match without inserting notes", async (t) => {
  const { create, request, service } = await setup(t);
  const original = await create("Stale");
  const path = `/api/tasks/${original.code}`;
  const { data } = await request<UpdateResult>("PATCH", path, { note: "First" });
  const stale = await request<Conflict>("PATCH", path, {
    note: "Stale", addTags: ["lost"], expectedUpdatedAt: original.updatedAt,
  }, 409);
  const header = await request<Conflict>("PATCH", path, {
    note: "Stale header",
  }, 409, `W/"${original.updatedAt}"`);
  for (const response of [stale, header]) {
    assert.equal(response.data.code, "CONFLICT_STALE_TASK");
    assert.deepEqual(response.data.currentTask, data.task);
  }
  assert.deepEqual(await service.getTask(original.code), { task: data.task, notes: [data.note] });
});

test("a race after the version pre-check returns the winning task and writes no note", async (t) => {
  const { client, create, request, service } = await setup(t);
  const task = await create("Race");
  // Interleave a competing write immediately after the first task read.
  const execute = client.execute.bind(client);
  t.mock.method(client, "execute", async (statement: Parameters<typeof execute>[0]) => {
    const result = await execute(statement);
    await execute("UPDATE tasks SET title = 'Winner', updated_at = '2099-01-01T00:00:00.000Z'");
    return result;
  }, { times: 1 });
  const { data } = await request<Conflict>("PATCH", `/api/tasks/${task.code}`, {
    title: "Loser", note: "Do not write", expectedUpdatedAt: task.updatedAt,
  }, 409);
  assert.equal(data.code, "CONFLICT_STALE_TASK");
  assert.equal(data.currentTask.title, "Winner");
  assert.deepEqual(await service.getTask(task.code), { task: data.currentTask, notes: [] });
});

test("an insertion failure rolls back the task update and its timestamp", async (t) => {
  const { client, service, create } = await setup(t);
  const task = await create("Rollback");
  await client.execute(`CREATE TRIGGER reject_note BEFORE INSERT ON task_notes BEGIN
    SELECT RAISE(ABORT, 'note rejected');
  END`);
  await assert.rejects(
    service.updateTaskWithNote(task.code, { addTags: ["changed"], note: "rejected" }),
    /note rejected/,
  );
  assert.deepEqual(await service.getTask(task.code), { task, notes: [] });
});

async function setupReads(t: TestContext) {
  const env = await setup(t);
  const { create, service, client } = env;
  const done = await create("Done", { bucket: "done" });
  const cancelled = await create("Cancelled");
  await service.archiveTask(cancelled.code);
  const first = await create("First", {
    detailMd: "first details", sortOrder: 1, dependsOn: [done.code.toLowerCase()],
  });
  const second = await create("Second", {
    detailMd: "second details", sortOrder: 2, dependsOn: [cancelled.code],
  });
  // Deliberately insert notes out of chronological order.
  await client.execute({
    sql: `INSERT INTO task_notes (id, task_code, content, created_at) VALUES
      ('n2', ?, 'later', '2025-01-02'), ('n1', ?, 'earlier', '2025-01-01')`,
    args: [second.code, second.code],
  });
  env.queries.length = 0;
  return { ...env, first, second, cancelled };
}

for (const method of ["GET", "POST"]) {
  test(`${method} batch preserves first-seen order and loads notes and dependencies once`, async (t) => {
    const { request, queries, first, second, cancelled } = await setupReads(t);
    const codes = [
      second.code.toLowerCase(), " Missing-X ", first.code, second.code, "missing-x", "Y",
    ];
    const path = "/api/tasks/batch";
    const { data } = method === "GET"
      ? await request<TaskBatchResult>(method,
          `${path}?code=${codes[0]}&codes=${codes.slice(1, 4).join(",")}&code=missing-x&codes=Y`)
      : await request<TaskBatchResult>(method, path, { codes });
    assert.deepEqual(data.notFound, ["Missing-X", "Y"]);
    assert.deepEqual(data.items.map(({ task }) => task.code), [second.code, first.code]);
    assert.deepEqual(data.items[0].task.cancelledDeps, [cancelled.code]);
    assert.equal(data.items[0].task.isBlocked, false);
    assert.equal(data.items[1].task.isBlocked, false);
    assert.equal(data.items[0].task.detailMd, "second details");
    assert.deepEqual(data.items[0].notes.map((n) => n.content), ["earlier", "later"]);
    assert.deepEqual(data.items[1].notes, []);
    assert.equal(queries.filter(({ sql }) => sql.includes('from "tasks"')).length, 2);
    assert.equal(queries.filter(({ sql }) => sql.includes('from "task_notes"')).length, 1);
  });

  test(`${method} batch returns 200 for all missing and enforces 1..100 codes`, async (t) => {
    const { request, queries } = await setup(t);
    function batch(codes: string[] | undefined, status = 200) {
      const path = "/api/tasks/batch";
      return method === "GET"
        ? request<TaskBatchResult>(method, codes ? `${path}?codes=${codes.join(",")}` : path, undefined, status)
        : request<TaskBatchResult>(method, path, { codes }, status);
    }
    const { data } = await batch([" missing ", "Other", "MISSING"]);
    assert.deepEqual(data, { items: [], notFound: ["missing", "Other"] });
    assert.equal(queries.length, 1);
    const codes = Array.from({ length: MAX_BATCH_TASK_CODES }, (_, i) => `X-${i}`);
    assert.equal((await batch(codes)).data.notFound.length, 100);
    await batch(undefined, 400);
    await batch([], 400);
    await batch(["  "], 400);
    await batch([...codes, codes[0]], 400);
  });
}

test("GET list filters codes and loads notes only for the selected page when requested", async (t) => {
  const { request, first, second, queries } = await setupReads(t);
  const filter = `/api/tasks?codes=${first.code.toLowerCase()},missing&code=${second.code}`;
  const noteQueries = () => queries.filter(({ sql }) => sql.includes('from "task_notes"'));
  const compact = await request<TaskListResult<TaskSummary>>("GET", `${filter}&compact=1`);
  assert.equal(compact.data.total, 2);
  assert.deepEqual(compact.data.tasks.map((task) => task.code), [first.code, second.code]);
  for (const task of compact.data.tasks) {
    assert.equal("detailMd" in task, false);
    assert.equal("notes" in task, false);
  }
  const plain = await request<TaskListResult>("GET", filter);
  assert.equal(plain.data.tasks[0].detailMd, first.detailMd);
  assert.equal("notes" in plain.data.tasks[0], false);
  assert.equal(noteQueries().length, 0);

  const full = await request<TaskListResult<TaskWithNotes>>(
    "GET", `${filter}&compact=1&includeDetail=1&includeNotes=0`,
  );
  assert.deepEqual(full.data.tasks.map((task) => task.detailMd), [first.detailMd, second.detailMd]);
  assert.deepEqual(full.data.tasks[0].notes, []);
  assert.deepEqual(full.data.tasks[1].notes.map((n) => n.content), ["earlier", "later"]);
  assert.equal(noteQueries().length, 1);
  assert.deepEqual(noteQueries()[0].params, [first.code, second.code]);

  const page = await request<TaskListResult<Omit<TaskWithNotes, "detailMd">>>(
    "GET", `${filter}&compact=1&includeNotes=true&limit=1&offset=1`,
  );
  assert.equal(page.data.total, 2);
  assert.equal(page.data.tasks.length, 1);
  assert.equal("detailMd" in page.data.tasks[0], false);
  assert.deepEqual(page.data.tasks[0].notes, full.data.tasks[1].notes);
  assert.deepEqual(noteQueries()[1].params, [second.code]);
  const empty = await request<TaskListResult>("GET", `${filter}&bucket=done&includeDetail=true`);
  assert.equal(empty.data.total, 0);
  assert.equal(noteQueries().length, 2);
});

test("large pages and dependency sets each use a single bounded query", async (t) => {
  const { create, service, queries } = await setup(t);
  const deps: string[] = [];
  for (let i = 0; i < 101; i++) {
    const task = await create(`Done ${i}`, { bucket: "done" });
    deps.push(task.code);
  }
  const target = await create("Target", { dependsOn: deps });
  const note = await service.addNote(target.code, "All done");
  queries.length = 0;
  const batch = await service.getTasksBatch([target.code]);
  assert.equal(batch.items[0].task.isBlocked, false);
  const list = await service.listTasks({}, { includeNotes: true });
  assert.equal(list.tasks.length, 102);
  assert.deepEqual(list.tasks.find((task) => task.code === target.code)?.notes, [note]);
  assert.equal(queries.filter(({ sql }) => sql.includes('from "task_notes"')).length, 2);
  assert.ok(queries.every(({ params }) => params.length <= 100));
});

test("MCP advertises the new arguments on the existing tools", async (t) => {
  const { request } = await setup(t);
  type Tool = {
    name: string;
    inputSchema: { properties: Record<string, unknown>; required?: string[] };
  };
  const { data } = await request<{ result: { tools: Tool[] } }>("POST", "/mcp", {
    jsonrpc: "2.0", id: 1, method: "tools/list",
  });
  const tools = new Map(data.result.tools.map((tool) => [tool.name, tool.inputSchema]));
  assert.equal(tools.size, 9);
  assert.equal(tools.get("get_task")?.required, undefined);
  assert.deepEqual(Object.keys(tools.get("get_task")!.properties).sort(), ["code", "codes"]);
  for (const key of ["codes", "includeDetail"]) {
    assert.ok(tools.get("query_tasks")!.properties[key]);
  }
  for (const name of ["upsert_task", "move_task"]) {
    for (const key of [
      "addTags", "removeTags", "addDependsOn", "removeDependsOn",
      "addExternalRefs", "removeExternalRefs", "note",
    ]) {
      assert.ok(tools.get(name)!.properties[key], `${name} missing ${key}`);
    }
  }
});

test("MCP get_task distinguishes a single lookup from an ordered batch", async (t) => {
  const { first, second, tool } = await setupReads(t);
  const single = await tool<TaskBatchItem>("get_task", { code: second.code });
  assert.equal(single.task.detailMd, second.detailMd);
  assert.deepEqual(single.notes.map((n) => n.content), ["earlier", "later"]);
  const missing = await tool<{ error: string }>("get_task", { code: "missing" }, true);
  assert.match(missing.error, /not found/);

  const requested = [second.code.toLowerCase(), "Missing", first.code, second.code, "MISSING"];
  for (const codes of [requested, requested.join(", ")]) {
    const batch = await tool<TaskBatchResult>("get_task", { codes });
    assert.deepEqual(batch, { items: [single, { task: first, notes: [] }], notFound: ["Missing"] });
  }
  assert.deepEqual(await tool("get_task", { codes: "No-Such" }), {
    items: [], notFound: ["No-Such"],
  });
  for (const args of [
    {}, { code: first.code, codes: [second.code] }, { codes: [] }, { codes: " , " },
    { codes: Array(101).fill(first.code) },
  ]) {
    const error = await tool<{ error: string }>("get_task", args, true);
    assert.equal(error.error, "Invalid tool arguments");
  }
});

test("MCP query_tasks filters codes and honors pagination in compact and detail modes", async (t) => {
  const { first, second, tool } = await setupReads(t);
  const codes = [second.code.toLowerCase(), first.code, "absent"];
  const compact = await tool<TaskListResult<TaskSummary>>("query_tasks", { codes });
  assert.equal(compact.total, 2);
  assert.deepEqual(compact.tasks.map((task) => task.code), [first.code, second.code]);
  assert.equal("detailMd" in compact.tasks[0], false);
  assert.equal("notes" in compact.tasks[0], false);
  const detail = await tool<TaskListResult<TaskWithNotes>>("query_tasks", {
    codes: codes.join(","), includeDetail: true, offset: 1, limit: 1,
  });
  assert.equal(detail.total, 2);
  assert.equal(detail.hasMore, false);
  assert.equal(detail.tasks.length, 1);
  assert.equal(detail.tasks[0].detailMd, second.detailMd);
  assert.deepEqual(detail.tasks[0].notes.map((n) => n.content), ["earlier", "later"]);
});

test("MCP upsert_task validates update-only fields and conflicting list requests", async (t) => {
  const { tool, create, service } = await setup(t);
  const task = await create("Unchanged");
  for (const patch of [
    { addTags: [] }, { removeTags: [] }, { addDependsOn: [] }, { removeDependsOn: [] },
    { addExternalRefs: [] }, { removeExternalRefs: [] }, { note: "new" },
  ]) {
    const error = await tool<{ error: string }>("upsert_task", { title: "Invalid", ...patch }, true);
    assert.equal(error.error, "Invalid tool arguments");
  }
  for (const patch of [...incompatible, { note: "  " }]) {
    await tool("upsert_task", { code: task.code, ...patch }, true);
  }
  assert.equal((await service.listTasks({})).total, 1);
  assert.deepEqual(await service.getTask(task.code), { task, notes: [] });
});

test("MCP upsert_task and move_task apply incremental edits and notes with one version each", async (t) => {
  const { tool, service } = await setup(t);
  const { task } = await tool<{ task: Task }>("upsert_task", {
    title: "MCP task", tags: ["a", "b"], dependsOn: ["old"], externalRefs: [{ label: "old" }],
  });
  const { code } = task;
  const updated = await tool<UpdateResult & { created: boolean }>("upsert_task", {
    code, expectedUpdatedAt: task.updatedAt, note: "  updated  ",
    removeTags: ["a"], addTags: ["c", "b"],
    removeDependsOn: ["OLD"], addDependsOn: ["Wait", "wait", code],
    removeExternalRefs: ["old"], addExternalRefs: [{ label: "docs", url: "https://example.org" }],
  });
  assert.equal(updated.created, false);
  assert.deepEqual(updated.task.tags, ["b", "c"]);
  assert.deepEqual(updated.task.dependsOn, ["Wait"]);
  assert.deepEqual(updated.task.externalRefs, [{ label: "docs", url: "https://example.org" }]);
  assert.equal(updated.note.content, "updated");
  assert.equal(updated.note.createdAt, updated.task.updatedAt);

  const conflict = await tool<Conflict>("upsert_task", {
    code, expectedUpdatedAt: task.updatedAt, note: "stale", removeTags: ["b"],
  }, true);
  assert.equal(conflict.code, "CONFLICT_STALE_TASK");
  assert.equal(conflict.currentTask.updatedAt, updated.task.updatedAt);
  assert.deepEqual(await service.getTask(code), { task: updated.task, notes: [updated.note] });

  const moved = await tool<UpdateResult>("move_task", {
    code, bucket: "in_progress", nextAction: "Review", note: "moving",
    expectedUpdatedAt: updated.task.updatedAt,
    removeTags: ["b"], addTags: ["a"],
    removeDependsOn: ["WAIT"], addDependsOn: ["Review"],
    removeExternalRefs: ["https://example.org"], addExternalRefs: [{ label: "local" }],
  });
  assert.equal(moved.task.bucket, "in_progress");
  assert.equal(moved.task.nextAction, "Review");
  assert.deepEqual(moved.task.tags, ["c", "a"]);
  assert.deepEqual(moved.task.dependsOn, ["Review"]);
  assert.deepEqual(moved.task.externalRefs, [{ label: "local", url: "" }]);
  assert.equal(moved.note.content, "moving");
  assert.equal(moved.task.updatedAt, moved.note.createdAt);
  assert.ok(moved.task.updatedAt > updated.task.updatedAt);
  assert.deepEqual(await service.getTask(code), {
    task: moved.task, notes: [updated.note, moved.note],
  });
  const plain = await tool<{ task: Task; created: boolean }>("upsert_task", {
    code, title: "No note", expectedUpdatedAt: moved.task.updatedAt,
  });
  assert.deepEqual(Object.keys(plain).sort(), ["created", "task"]);
  assert.equal(plain.task.title, "No note");
});
