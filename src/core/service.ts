import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { SqlExecutor, SqlStatement } from "../db/init.js";
import {
  projects,
  savedViews,
  settings,
  taskAttachments,
  taskNotes,
  tasks,
  type SlateDb,
  type TaskAttachmentRow,
  type TaskRow,
} from "../db/schema.js";
import {
  applyDependsOnPatch,
  applyExternalRefsPatch,
  applyTagPatch,
  buildTaskStateMap,
  compareArchivedTasks,
  compareTasks,
  computeDigest,
  computeEpics,
  computeTags,
  dedupeStrings,
  deriveProjectPrefix,
  disambiguateProjectPrefix,
  filterTasks,
  formatTaskCode,
  hydrateNote,
  hydrateProject,
  hydrateTask,
  hydrateTaskSummary,
  hydrateView,
  safeJsonParse,
  slugifyProjectId,
  toTaskSummary,
  type TaskDepState,
} from "./logic.js";
import {
  assertValidStorageKey,
  detectImageFormat,
  generateStorageKey,
  mergeStorageConfig,
  resolveAttachmentStore,
  resolveStoreForDriver,
  sanitizeFilename,
  type AttachmentBody,
  type StorageRuntimeEnv,
  type StoredStorageConfig,
} from "./storage.js";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_BATCH_TASK_CODES,
  MAX_IMPORT_ATTACHMENTS,
  MAX_IMPORT_NOTES,
  MAX_IMPORT_PROJECTS,
  MAX_IMPORT_TASKS,
  MAX_IMPORT_VIEWS,
  SlateError,
  TestStorageConfigSchema,
  UpdateStorageConfigSchema,
  type AppSettings,
  type Bucket,
  type CreateProjectInput,
  type CreateTaskInput,
  type CreateViewInput,
  type Digest,
  type EpicSummary,
  type ExportSnapshot,
  type ExternalRef,
  type ImportSnapshotInput,
  type IncrementalTaskInput,
  type Project,
  type SanitizedStorageConfig,
  type SavedView,
  type StorageDriver,
  type StorageStatus,
  type Task,
  type TaskAttachment,
  type TaskBatchItem,
  type TaskBatchResult,
  type TaskFilter,
  type TaskNote,
  type TaskSummary,
  type TaskWithNotes,
  type TestStorageConfigInput,
  type UpdateSettingsInput,
  type UpdateStorageConfigInput,
  type UpdateTaskInput,
  type WorkspaceProbe,
} from "./types.js";

const STORAGE_CONFIG_KEY = "storageConfig";
const AUTO_ARCHIVE_DAYS_KEY = "autoArchiveDays";
const INITIALIZED_SETTING_KEY = "initialized";
const AUTO_ARCHIVE_THROTTLE_MS = 60_000;
let lastAutoArchiveAt = 0;

const TASK_SUMMARY_COLUMNS = {
  id: tasks.id,
  code: tasks.code,
  projectId: tasks.projectId,
  title: tasks.title,
  bucket: tasks.bucket,
  type: tasks.type,
  priority: tasks.priority,
  urgency: tasks.urgency,
  sortOrder: tasks.sortOrder,
  epic: tasks.epic,
  tagsJson: tasks.tagsJson,
  dependsOnJson: tasks.dependsOnJson,
  externalRefsJson: tasks.externalRefsJson,
  nextAction: tasks.nextAction,
  createdAt: tasks.createdAt,
  updatedAt: tasks.updatedAt,
  completedAt: tasks.completedAt,
  archivedAt: tasks.archivedAt,
} as const;

function nextMonotonicIso(previousIso?: string | null): string {
  const nowIso = new Date().toISOString();
  if (!previousIso || nowIso > previousIso) {
    return nowIso;
  }
  const prevMs = Date.parse(previousIso);
  if (Number.isFinite(prevMs)) {
    return new Date(prevMs + 1).toISOString();
  }
  return nowIso;
}

export function resetAutoArchiveThrottle(): void {
  lastAutoArchiveAt = 0;
}

export { SlateError } from "./types.js";

export interface TaskListResult<T extends Task | TaskSummary = Task> {
  tasks: T[];
  total: number;
  hasMore: boolean;
  tags: string[];
  epics: EpicSummary[];
}

interface TaskListOptions {
  compact?: boolean;
  includeNotes?: boolean;
  limit?: number;
  offset?: number;
}

// Pages and combined dependencies can exceed D1's per-statement parameter limit.
function codeBindings(codes: string[]) {
  return codes.length <= MAX_BATCH_TASK_CODES
    ? codes
    : sql`(SELECT value FROM json_each(${JSON.stringify(codes)}))`;
}

function publicAttachment(row: TaskAttachmentRow): TaskAttachment {
  const { storageKey, ...metadata } = row;
  return { ...metadata, url: `/api/attachments/${encodeURIComponent(row.id)}` };
}

// An upload can take long enough for another writer to advance the task clock.
// Use the version inside the write transaction for all three timestamps.
function touchAttachmentTask(code: string): SqlStatement {
  const now = new Date().toISOString();
  return {
    sql: `UPDATE tasks SET updated_at = CASE
            WHEN updated_at < ? THEN ?
            ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'), ?)
          END WHERE code = ?`,
    args: [now, now, now, code],
  };
}

export class SlateService {
  constructor(
    private readonly db: SlateDb,
    private readonly executor: SqlExecutor,
    private readonly storageEnv?: StorageRuntimeEnv,
  ) {}

  private async storedStorageConfig(): Promise<StoredStorageConfig> {
    const [row] = await this.db.select().from(settings)
      .where(eq(settings.key, STORAGE_CONFIG_KEY)).limit(1);
    if (!row) return { driver: "auto" };
    const result = UpdateStorageConfigSchema.safeParse(safeJsonParse(row.value, null));
    if (!result.success) throw new SlateError("Invalid saved storage configuration", 503);
    return result.data;
  }

  async getStorageConfig(): Promise<SanitizedStorageConfig> {
    return resolveAttachmentStore(this.storageEnv, await this.storedStorageConfig()).config;
  }

  async getStorageStatus(): Promise<StorageStatus> {
    const { enabled, effectiveDriver, maxBytes } = await this.getStorageConfig();
    return { enabled, driver: effectiveDriver, maxBytes };
  }

  async updateStorageConfig(input: UpdateStorageConfigInput): Promise<SanitizedStorageConfig> {
    const saved = await this.storedStorageConfig();
    if (resolveAttachmentStore(this.storageEnv, saved).config.managedByEnv) {
      throw new SlateError("Storage is currently managed by server environment variables", 409);
    }
    const next = mergeStorageConfig(saved, UpdateStorageConfigSchema.parse(input));
    if (next.driver === "s3" && !next.s3?.secretAccessKey) {
      throw new SlateError("S3 configuration and secret access key required", 400);
    }
    if (next.driver === "webdav" && !next.webdav) {
      throw new SlateError("WebDAV configuration required", 400);
    }
    const { config } = resolveAttachmentStore(this.storageEnv, next);
    const value = JSON.stringify(next);
    await this.db.insert(settings).values({ key: STORAGE_CONFIG_KEY, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } });
    return config;
  }

  async testStorageConnection(input: TestStorageConfigInput = {}): Promise<{
    ok: boolean; driver: StorageDriver | null; message: string;
  }> {
    const saved = await this.storedStorageConfig();
    const fields = TestStorageConfigSchema.parse(input);
    const requested = fields.driver ?? (fields.s3 ? "s3" : fields.webdav ? "webdav" : undefined);
    const candidate = mergeStorageConfig(saved, { ...fields, driver: requested });
    const { store } = resolveAttachmentStore(this.storageEnv, candidate);
    if (!store || (requested && requested !== "auto" && requested !== store.driver)) {
      return { ok: false, driver: null, message: "Attachment storage is not configured" };
    }
    try {
      await store.checkConnection();
      return { ok: true, driver: store.driver, message: "Storage connection successful" };
    } catch {
      return { ok: false, driver: store.driver, message: "Storage connection failed" };
    }
  }

  private async deleteStoredObjects(rows: TaskAttachmentRow[]): Promise<void> {
    if (!rows.length) return;
    const config = await this.storedStorageConfig().catch(() => null);
    if (!config) return;
    for (const row of rows) {
      try {
        const store = resolveStoreForDriver(row.storageDriver, this.storageEnv, config);
        await store?.delete(row.storageKey);
      } catch {
        // Metadata removal has committed. Continue cleanup on other drivers.
      }
    }
  }

  async listTaskAttachments(code: string): Promise<TaskAttachment[]> {
    const task = await this.findTaskIdentityByCode(code);
    if (!task) throw new SlateError(`Task '${code}' not found`, 404);
    const rows = await this.loadAttachmentsByCode([task.code]);
    return rows.get(task.code) ?? [];
  }

  async uploadTaskAttachment(
    code: string,
    params: { data: Uint8Array; filename?: string; note?: string },
  ): Promise<{ attachment: TaskAttachment; note: TaskNote | null; taskUpdatedAt: string }> {
    const task = await this.findTaskIdentityByCode(code);
    if (!task) throw new SlateError(`Task '${code}' not found`, 404);
    const { store } = resolveAttachmentStore(this.storageEnv, await this.storedStorageConfig());
    if (!store) throw new SlateError("Attachment storage is not configured", 503);
    const { data } = params;
    if (!data.byteLength) throw new SlateError("Attachment is empty", 400);
    if (data.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new SlateError("Attachment exceeds the size limit", 413);
    }
    const detected = detectImageFormat(data);
    if (!detected) {
      throw new SlateError("Unsupported image format. Allowed: PNG, JPEG, WebP, GIF", 400);
    }
    const filename = sanitizeFilename(params.filename, detected.ext);
    const id = crypto.randomUUID();
    const storageKey = generateStorageKey(detected.ext);
    const url = `/api/attachments/${id}`;
    const text = params.note?.trim();
    const note = text ? {
      id: crypto.randomUUID(),
      taskCode: task.code,
      content: text.includes(url) ? text : `${text}\n\n![${filename}](${url})`,
    } : null;

    await store.put(storageKey, data, detected.contentType);
    const statements: SqlStatement[] = [
      touchAttachmentTask(task.code),
      {
        // A missing or replaced task yields NULL and aborts the entire batch.
        sql: `INSERT INTO task_attachments
                (id, task_code, filename, content_type, size_bytes, storage_key, storage_driver, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT updated_at FROM tasks WHERE id = ? AND code = ?))`,
        args: [
          id, task.code, filename, detected.contentType, data.byteLength,
          storageKey, store.driver, task.id, task.code,
        ],
      },
    ];
    if (note) {
      statements.push({
        sql: `INSERT INTO task_notes (id, task_code, content, created_at)
              VALUES (?, ?, ?, (SELECT created_at FROM task_attachments WHERE id = ?))`,
        args: [note.id, task.code, note.content, id],
      });
    }

    try {
      await this.executor.batch(statements);
    } catch (err) {
      await store.delete(storageKey).catch(() => {});
      throw err;
    }
    const row = await this.attachmentRow(id);
    if (!row) throw new SlateError("Attachment not found", 404);
    return {
      attachment: publicAttachment(row),
      note: note && { ...note, createdAt: row.createdAt },
      taskUpdatedAt: row.createdAt,
    };
  }

  private async attachmentRow(id: string): Promise<TaskAttachmentRow | undefined> {
    const [row] = await this.db.select().from(taskAttachments)
      .where(eq(taskAttachments.id, id)).limit(1);
    return row;
  }

  async getAttachmentContent(id: string): Promise<{
    attachment: TaskAttachment; body: AttachmentBody;
  } | null> {
    const row = await this.attachmentRow(id);
    if (!row) return null;
    const config = await this.storedStorageConfig();
    const store = resolveStoreForDriver(row.storageDriver, this.storageEnv, config);
    if (!store) throw new SlateError("Attachment storage is not configured", 503);
    const body = await store.get(row.storageKey);
    return body && { attachment: publicAttachment(row), body };
  }

  async deleteAttachment(id: string): Promise<void> {
    const row = await this.attachmentRow(id);
    if (!row) throw new SlateError("Attachment not found", 404);
    await this.executor.batch([
      { sql: "DELETE FROM task_attachments WHERE id = ?", args: [id] },
      touchAttachmentTask(row.taskCode),
    ]);
    await this.deleteStoredObjects([row]);
  }

  async getSettings(): Promise<AppSettings> {
    const rows = await this.db
      .select()
      .from(settings)
      .where(eq(settings.key, AUTO_ARCHIVE_DAYS_KEY))
      .limit(1);
    const raw = rows[0]?.value;
    const parsed = raw !== undefined ? Number.parseInt(raw, 10) : 0;
    const autoArchiveDays =
      Number.isFinite(parsed) && parsed >= 0 && parsed <= 3650 ? parsed : 0;
    return { autoArchiveDays };
  }

  async updateSettings(input: UpdateSettingsInput): Promise<AppSettings> {
    const value = String(input.autoArchiveDays);
    await this.db
      .insert(settings)
      .values({ key: AUTO_ARCHIVE_DAYS_KEY, value })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value },
      });
    resetAutoArchiveThrottle();
    return { autoArchiveDays: input.autoArchiveDays };
  }

  async runAutoArchive(): Promise<void> {
    const nowMs = Date.now();
    if (nowMs - lastAutoArchiveAt < AUTO_ARCHIVE_THROTTLE_MS) {
      return;
    }
    const { autoArchiveDays } = await this.getSettings();
    lastAutoArchiveAt = nowMs;
    if (autoArchiveDays <= 0) {
      return;
    }

    const cutoffIso = new Date(nowMs - autoArchiveDays * 86_400_000).toISOString();
    const nowIso = new Date(nowMs).toISOString();
    await this.db
      .update(tasks)
      .set({ archivedAt: nowIso, updatedAt: nowIso })
      .where(
        and(
          eq(tasks.bucket, "done"),
          isNull(tasks.archivedAt),
          isNotNull(tasks.completedAt),
          lt(tasks.completedAt, cutoffIso),
          lt(tasks.updatedAt, cutoffIso),
        ),
      );
  }

  async listProjects(): Promise<Project[]> {
    const [projectRows, countRows] = await Promise.all([
      this.db.select().from(projects).orderBy(asc(projects.createdAt)),
      this.db
        .select({
          projectId: tasks.projectId,
          totalCount: sql<number>`COUNT(*)`,
          activeCount: sql<number>`SUM(CASE WHEN ${tasks.archivedAt} IS NULL THEN 1 ELSE 0 END)`,
        })
        .from(tasks)
        .groupBy(tasks.projectId),
    ]);
    const totalCounts = new Map<string, number>();
    const activeCounts = new Map<string, number>();
    for (const row of countRows) {
      totalCounts.set(row.projectId, Number(row.totalCount ?? 0));
      activeCounts.set(row.projectId, Number(row.activeCount ?? 0));
    }
    return projectRows.map((row) =>
      hydrateProject(
        row,
        totalCounts.get(row.id) ?? 0,
        activeCounts.get(row.id) ?? 0,
      ),
    );
  }

  async createProject(input: CreateProjectInput): Promise<Project> {
    const id = input.id ? input.id.trim() : slugifyProjectId(input.name);
    const name = input.name.trim();
    const explicitPrefix = input.prefix?.trim()
      ? input.prefix.trim().toUpperCase()
      : undefined;
    const basePrefix = explicitPrefix ?? deriveProjectPrefix(name);
    const now = new Date().toISOString();

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const existingProjects = await this.db
        .select({ id: projects.id, prefix: projects.prefix })
        .from(projects);

      if (existingProjects.some((p) => p.id === id)) {
        throw new SlateError(`Project '${id}' already exists`, 409);
      }

      const usedPrefixes = new Set(
        existingProjects.map((p) => p.prefix.trim().toUpperCase()),
      );

      let prefix: string;
      if (explicitPrefix) {
        if (usedPrefixes.has(explicitPrefix)) {
          throw new SlateError(
            `Project prefix '${explicitPrefix}' already exists`,
            409,
          );
        }
        prefix = explicitPrefix;
      } else {
        prefix = disambiguateProjectPrefix(basePrefix, usedPrefixes);
      }

      const row = {
        id,
        name,
        prefix,
        color: input.color.trim(),
        nextSeq: 1,
        createdAt: now,
      };

      try {
        await this.db.insert(projects).values(row);
        return hydrateProject(row, 0, 0);
      } catch (err) {
        const retryProjects = await this.db
          .select({ id: projects.id, prefix: projects.prefix })
          .from(projects);
        if (retryProjects.some((p) => p.id === id)) {
          throw new SlateError(`Project '${id}' already exists`, 409);
        }
        if (retryProjects.some((p) => p.prefix.trim().toUpperCase() === prefix)) {
          if (explicitPrefix) {
            throw new SlateError(
              `Project prefix '${explicitPrefix}' already exists`,
              409,
            );
          }
          continue;
        }
        throw err;
      }
    }

    throw new SlateError("Failed to allocate unique project prefix", 409);
  }

  async deleteProject(id: string): Promise<void> {
    const existing = await this.db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.id, id))
      .limit(1);
    const project = existing[0];
    if (!project) {
      throw new SlateError(`Project '${id}' not found`, 404);
    }

    const projectTasks = await this.db
      .select({ code: tasks.code })
      .from(tasks)
      .where(eq(tasks.projectId, id));

    const deletedCodes = new Set(projectTasks.map((t) => t.code.toUpperCase()));
    const now = new Date().toISOString();
    const statements: SqlStatement[] = [];

    if (deletedCodes.size > 0) {
      const otherTasks = await this.db
        .select({
          id: tasks.id,
          code: tasks.code,
          dependsOnJson: tasks.dependsOnJson,
        })
        .from(tasks)
        .where(ne(tasks.projectId, id));

      for (const row of otherTasks) {
        const deps = safeJsonParse<string[]>(row.dependsOnJson, []);
        const removedDeps = deps.filter((dep) =>
          deletedCodes.has(dep.toUpperCase()),
        );
        if (removedDeps.length === 0) continue;
        const nextDeps = dedupeStrings(
          deps.filter((dep) => !deletedCodes.has(dep.toUpperCase())),
        );
        const noteId = crypto.randomUUID();
        const noteContent = `原依赖项目「${project.name}」(${project.id}) 已删除，已移除依赖：${removedDeps.join(", ")}`;
        statements.push({
          sql: "UPDATE tasks SET depends_on_json = ?, updated_at = ? WHERE id = ?",
          args: [JSON.stringify(nextDeps), now, row.id],
        });
        statements.push({
          sql: "INSERT INTO task_notes (id, task_code, content, created_at) VALUES (?, ?, ?, ?)",
          args: [noteId, row.code, noteContent, now],
        });
      }
    }

    const attachments = await this.db.select().from(taskAttachments)
      .where(inArray(taskAttachments.taskCode, codeBindings(projectTasks.map((t) => t.code))));
    for (const item of projectTasks) {
      statements.push({
        sql: "DELETE FROM task_attachments WHERE task_code = ?",
        args: [item.code],
      });
      statements.push({
        sql: "DELETE FROM task_notes WHERE task_code = ?",
        args: [item.code],
      });
    }
    statements.push({
      sql: "DELETE FROM tasks WHERE project_id = ?",
      args: [id],
    });
    statements.push({
      sql: "DELETE FROM projects WHERE id = ?",
      args: [id],
    });
    await this.executor.batch(statements);
    await this.deleteStoredObjects(attachments);
  }

  private async findTaskRowByCode(code: string): Promise<TaskRow | null> {
    const normalized = code.trim().toUpperCase();
    if (!normalized) return null;
    const exact = await this.db
      .select()
      .from(tasks)
      .where(eq(tasks.code, normalized))
      .limit(1);
    if (exact[0]) {
      return exact[0];
    }
    const fallback = await this.db
      .select()
      .from(tasks)
      .where(sql`UPPER(${tasks.code}) = ${normalized}`)
      .limit(1);
    return fallback[0] ?? null;
  }

  private async findTaskIdentityByCode(
    code: string,
  ): Promise<{ id: string; code: string; updatedAt: string } | null> {
    const normalized = code.trim().toUpperCase();
    if (!normalized) return null;
    const exact = await this.db
      .select({ id: tasks.id, code: tasks.code, updatedAt: tasks.updatedAt })
      .from(tasks)
      .where(eq(tasks.code, normalized))
      .limit(1);
    if (exact[0]) {
      return exact[0];
    }
    const fallback = await this.db
      .select({ id: tasks.id, code: tasks.code, updatedAt: tasks.updatedAt })
      .from(tasks)
      .where(sql`UPPER(${tasks.code}) = ${normalized}`)
      .limit(1);
    return fallback[0] ?? null;
  }

  private async loadDepStateMap(
    dependsOn: readonly string[],
  ): Promise<Map<string, TaskDepState>> {
    const normalizedDeps = Array.from(
      new Set(dependsOn.map((d) => d.trim().toUpperCase()).filter(Boolean)),
    );
    if (normalizedDeps.length === 0) {
      return new Map();
    }
    const depRows = await this.db
      .select({
        code: tasks.code,
        bucket: tasks.bucket,
        archivedAt: tasks.archivedAt,
      })
      .from(tasks)
      .where(inArray(sql`UPPER(${tasks.code})`, codeBindings(normalizedDeps)));
    return buildTaskStateMap(depRows);
  }

  private async loadNotesByCode(codes: string[]): Promise<Map<string, TaskNote[]>> {
    const rows = await this.db
      .select()
      .from(taskNotes)
      .where(inArray(taskNotes.taskCode, codeBindings(codes)))
      .orderBy(asc(taskNotes.createdAt));
    const byCode = new Map<string, TaskNote[]>();
    for (const row of rows) {
      const notes = byCode.get(row.taskCode) ?? [];
      notes.push(hydrateNote(row));
      byCode.set(row.taskCode, notes);
    }
    return byCode;
  }

  private async loadAttachmentsByCode(codes: string[]): Promise<Map<string, TaskAttachment[]>> {
    const rows = await this.db.select().from(taskAttachments)
      .where(inArray(taskAttachments.taskCode, codeBindings(codes)))
      .orderBy(asc(taskAttachments.createdAt));
    const byCode = new Map<string, TaskAttachment[]>();
    for (const row of rows) {
      const group = byCode.get(row.taskCode) ?? [];
      group.push(publicAttachment(row));
      byCode.set(row.taskCode, group);
    }
    return byCode;
  }

  private taskDetails(
    task: Task,
    notes: TaskNote[] = [],
    attachments: TaskAttachment[] = [],
  ): TaskBatchItem {
    const result = { task, notes, attachments };
    // Preserve the serialized shape for legacy embedders without a storage runtime.
    // Both server entrypoints supply a runtime, even when storage is disabled.
    if (!this.storageEnv && !attachments.length) {
      Object.defineProperty(result, "attachments", { enumerable: false });
    }
    return result;
  }

  private async loadAllHydratedTasks(): Promise<Task[]> {
    const rows = await this.db.select().from(tasks);
    const stateByCode = buildTaskStateMap(rows);
    return rows.map((row) => hydrateTask(row, stateByCode));
  }

  private async loadAllHydratedTaskSummaries(): Promise<TaskSummary[]> {
    const rows = await this.db.select(TASK_SUMMARY_COLUMNS).from(tasks);
    const stateByCode = buildTaskStateMap(rows);
    return rows.map((row) => hydrateTaskSummary(row, stateByCode));
  }

  async listTasks(
    filter: TaskFilter,
    opts: TaskListOptions & { compact?: false; includeNotes: true },
  ): Promise<TaskListResult<TaskWithNotes>>;
  async listTasks(
    filter: TaskFilter,
    opts?: TaskListOptions & { compact?: false },
  ): Promise<TaskListResult<Task>>;
  async listTasks(
    filter: TaskFilter,
    opts: TaskListOptions & { includeNotes: true },
  ): Promise<TaskListResult<Omit<TaskWithNotes, "detailMd">>>;
  async listTasks(
    filter: TaskFilter,
    opts: TaskListOptions,
  ): Promise<TaskListResult<TaskSummary>>;
  async listTasks(
    filter: TaskFilter,
    opts?: TaskListOptions,
  ): Promise<TaskListResult<Task | TaskSummary>> {
    await this.runAutoArchive();
    const needsDetailMd = !opts?.compact || Boolean(filter.q?.trim());
    const allTasks = needsDetailMd
      ? await this.loadAllHydratedTasks()
      : await this.loadAllHydratedTaskSummaries();

    const projectScoped = filter.projectId?.length
      ? allTasks.filter((t) => filter.projectId!.includes(t.projectId))
      : allTasks;
    const projectScopedActive = projectScoped.filter((t) => t.archivedAt === null);

    const tags = computeTags(projectScopedActive);
    const epics = computeEpics(projectScoped);

    const sorter =
      filter.archived === "only" ? compareArchivedTasks : compareTasks;
    const matched = filterTasks(allTasks, filter).sort(sorter);
    const total = matched.length;
    const offset = Math.max(0, opts?.offset ?? 0);
    const sliced =
      opts?.limit !== undefined
        ? matched.slice(offset, offset + opts.limit)
        : offset > 0
          ? matched.slice(offset)
          : matched;
    const hasMore = offset + sliced.length < total;
    let resultTasks = opts?.compact
      ? sliced.map((task) => ("detailMd" in task ? toTaskSummary(task) : task))
      : sliced;

    if (opts?.includeNotes && resultTasks.length > 0) {
      const notes = await this.loadNotesByCode(resultTasks.map((task) => task.code));
      resultTasks = resultTasks.map((task) => ({
        ...task,
        notes: notes.get(task.code) ?? [],
      }));
    }

    return { tasks: resultTasks, total, hasMore, tags, epics };
  }

  async getTasksBatch(codes: readonly string[]): Promise<TaskBatchResult> {
    const requested = new Map<string, string>();
    for (const raw of codes) {
      const code = raw.trim();
      const key = code.toUpperCase();
      if (!requested.has(key)) requested.set(key, code);
    }
    const normalizedCodes = [...requested.keys()];
    const rows = await this.db
      .select()
      .from(tasks)
      .where(inArray(sql`UPPER(${tasks.code})`, normalizedCodes));
    if (!rows.length) return { items: [], notFound: [...requested.values()] };

    const byCode = new Map(rows.map((row) => [row.code.toUpperCase(), row]));
    const allDeps = rows.flatMap((row) => safeJsonParse<string[]>(row.dependsOnJson, []));
    const foundCodes = rows.map((row) => row.code);
    const [notes, attachments, stateByCode] = await Promise.all([
      this.loadNotesByCode(foundCodes),
      this.loadAttachmentsByCode(foundCodes),
      this.loadDepStateMap(allDeps),
    ]);
    const result: TaskBatchResult = { items: [], notFound: [] };
    for (const [key, code] of requested) {
      const row = byCode.get(key);
      if (row) {
        result.items.push(this.taskDetails(
          hydrateTask(row, stateByCode), notes.get(row.code), attachments.get(row.code),
        ));
      } else {
        result.notFound.push(code);
      }
    }
    return result;
  }

  async getTask(code: string): Promise<TaskBatchItem | null> {
    const target = await this.findTaskRowByCode(code);
    if (!target) {
      return null;
    }

    const dependsOn = dedupeStrings(safeJsonParse<string[]>(target.dependsOnJson, []));
    const [notes, attachments, stateByCode] = await Promise.all([
      this.loadNotesByCode([target.code]),
      this.loadAttachmentsByCode([target.code]),
      this.loadDepStateMap(dependsOn),
    ]);

    const task = hydrateTask(target, stateByCode);

    return this.taskDetails(task, notes.get(target.code), attachments.get(target.code));
  }

  async createTask(input: CreateTaskInput): Promise<Task> {
    let projectId = input.projectId?.trim();
    if (!projectId) {
      const first = await this.db
        .select({ id: projects.id })
        .from(projects)
        .orderBy(asc(projects.createdAt))
        .limit(1);
      if (first[0]) {
        projectId = first[0].id;
      } else {
        try {
          const created = await this.createProject({
            id: "default",
            name: "默认项目",
            prefix: "TSK",
            color: "#2563eb",
          });
          projectId = created.id;
        } catch (err) {
          if (err instanceof SlateError && err.status === 409) {
            projectId = "default";
          } else {
            throw err;
          }
        }
      }
    }

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const claimed = await this.db
        .update(projects)
        .set({ nextSeq: sql`${projects.nextSeq} + 1` })
        .where(eq(projects.id, projectId))
        .returning({ nextSeq: projects.nextSeq, prefix: projects.prefix });

      const claimedRow = claimed[0];
      if (!claimedRow) {
        throw new SlateError(`Project '${projectId}' not found`, 404);
      }

      const seq = claimedRow.nextSeq - 1;
      const code = formatTaskCode(claimedRow.prefix, seq);
      const now = new Date().toISOString();
      const filteredDependsOn = dedupeStrings(input.dependsOn ?? []).filter(
        (dep) => dep.toUpperCase() !== code.toUpperCase(),
      );

      const newRow = {
        id: crypto.randomUUID(),
        code,
        projectId,
        title: input.title.trim(),
        bucket: input.bucket,
        type: input.type,
        priority: input.priority,
        urgency: input.urgency,
        sortOrder: input.sortOrder ?? 0,
        epic: input.epic ? input.epic.trim() : null,
        tagsJson: JSON.stringify(dedupeStrings(input.tags ?? [])),
        dependsOnJson: JSON.stringify(filteredDependsOn),
        externalRefsJson: JSON.stringify(input.externalRefs ?? []),
        nextAction: input.nextAction ?? "",
        detailMd: input.detailMd ?? "",
        createdAt: now,
        updatedAt: now,
        completedAt: input.bucket === "done" ? now : null,
        archivedAt: null,
      };

      try {
        await this.db.insert(tasks).values(newRow);
        const stateByCode = await this.loadDepStateMap(filteredDependsOn);
        return hydrateTask(newRow, stateByCode);
      } catch (err) {
        const collision = await this.db
          .select({ projectId: tasks.projectId })
          .from(tasks)
          .where(eq(tasks.code, code))
          .limit(1);
        if (collision[0]) {
          if (collision[0].projectId !== projectId) {
            throw new SlateError(
              `Task code '${code}' conflicts with another project`,
              409,
            );
          }
          continue;
        }
        throw err;
      }
    }

    throw new SlateError("Failed to allocate unique task code", 409);
  }

  private async staleTaskError(row: TaskRow | null): Promise<SlateError> {
    const deps = safeJsonParse<string[]>(row?.dependsOnJson, []);
    const currentTask = row ? hydrateTask(row, await this.loadDepStateMap(deps)) : null;
    return new SlateError("Task was modified by another client", 409, {
      code: "CONFLICT_STALE_TASK",
      details: { currentTask },
    });
  }

  async updateTask(code: string, patch: UpdateTaskInput): Promise<Task> {
    const result = await this.updateTaskWithNote(code, patch);
    return result.task;
  }

  async updateTaskWithNote(
    code: string,
    patch: UpdateTaskInput,
  ): Promise<{ task: Task; note: TaskNote | null }> {
    const existing = await this.findTaskRowByCode(code);
    if (!existing) {
      throw new SlateError(`Task '${code}' not found`, 404);
    }

    const expectedUpdatedAt = patch.expectedUpdatedAt;
    if (expectedUpdatedAt !== undefined && existing.updatedAt !== expectedUpdatedAt) {
      throw await this.staleTaskError(existing);
    }

    if (patch.projectId !== undefined && patch.projectId !== existing.projectId) {
      const targetProject = await this.db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, patch.projectId))
        .limit(1);
      if (targetProject.length === 0) {
        throw new SlateError(`Project '${patch.projectId}' not found`, 404);
      }
    }

    const now = nextMonotonicIso(existing.updatedAt);
    let nextCompletedAt: string | null | undefined;
    if (patch.bucket !== undefined) {
      if (patch.bucket === "done" && existing.bucket !== "done") {
        nextCompletedAt = now;
      } else if (patch.bucket !== "done" && existing.bucket === "done") {
        nextCompletedAt = null;
      }
    }

    let nextArchivedAt: string | null | undefined;
    if (patch.archived !== undefined) {
      nextArchivedAt = patch.archived ? (existing.archivedAt ?? now) : null;
    }

    let tags = patch.tags && dedupeStrings(patch.tags);
    if (patch.addTags || patch.removeTags) {
      tags = applyTagPatch(
        safeJsonParse<string[]>(existing.tagsJson, []),
        patch.addTags,
        patch.removeTags,
      );
    }
    let dependsOn = patch.dependsOn && dedupeStrings(patch.dependsOn).filter(
      (dep) => dep.toUpperCase() !== existing.code.toUpperCase(),
    );
    if (patch.addDependsOn || patch.removeDependsOn) {
      dependsOn = applyDependsOnPatch(
        safeJsonParse<string[]>(existing.dependsOnJson, []),
        existing.code,
        patch.addDependsOn,
        patch.removeDependsOn,
      );
    }
    let externalRefs = patch.externalRefs;
    if (patch.addExternalRefs || patch.removeExternalRefs) {
      externalRefs = applyExternalRefsPatch(
        safeJsonParse<ExternalRef[]>(existing.externalRefsJson, []),
        patch.addExternalRefs,
        patch.removeExternalRefs,
      );
    }

    const whereClause =
      expectedUpdatedAt !== undefined
        ? and(eq(tasks.id, existing.id), eq(tasks.updatedAt, expectedUpdatedAt))
        : eq(tasks.id, existing.id);

    const update = this.db
      .update(tasks)
      .set({
        projectId: patch.projectId,
        title: patch.title?.trim(),
        bucket: patch.bucket,
        type: patch.type,
        priority: patch.priority,
        urgency: patch.urgency,
        sortOrder: patch.sortOrder,
        epic: patch.epic ? patch.epic.trim() : patch.epic,
        tagsJson: JSON.stringify(tags),
        dependsOnJson: JSON.stringify(dependsOn),
        externalRefsJson: JSON.stringify(externalRefs),
        nextAction: patch.nextAction,
        detailMd: patch.detailMd,
        updatedAt: now,
        completedAt: nextCompletedAt,
        archivedAt: nextArchivedAt,
      })
      .where(whereClause)
      .returning();

    let updatedRows: TaskRow[];
    let note: TaskNote | null = null;
    const content = patch.note?.trim();
    if (content) {
      // Both SQLite drivers support transactional batches with RETURNING results.
      // changes() gates the insert on the immediately preceding guarded UPDATE.
      const db = this.db as SlateDb & Pick<DrizzleD1Database, "batch">;
      const insert = db.insert(taskNotes).select(sql`
        SELECT ${crypto.randomUUID()}, ${existing.code}, ${content}, ${now}
        WHERE changes() = 1
      `).returning();
      const [rows, notes] = await db.batch([update, insert]);
      updatedRows = rows;
      note = notes[0] ? hydrateNote(notes[0]) : null;
    } else {
      updatedRows = await update;
    }

    const persistedRow = updatedRows[0];
    if (!persistedRow) {
      const latest = await this.findTaskRowByCode(existing.code);
      if (!latest) {
        throw new SlateError(`Task '${code}' not found`, 404);
      }
      throw await this.staleTaskError(latest);
    }
    const finalDeps = safeJsonParse<string[]>(persistedRow.dependsOnJson, []);
    const stateByCode = await this.loadDepStateMap(finalDeps);
    return { task: hydrateTask(persistedRow, stateByCode), note };
  }

  async archiveTask(code: string, archived = true): Promise<Task> {
    return this.updateTask(code, { archived });
  }

  async moveTask(
    code: string,
    bucket: Bucket,
    nextAction?: string,
    noteContent?: string,
    expectedUpdatedAt?: string,
    incremental?: IncrementalTaskInput,
  ): Promise<{ task: Task; note: TaskNote | null }> {
    return this.updateTaskWithNote(code, {
      ...incremental,
      bucket,
      nextAction,
      note: noteContent,
      expectedUpdatedAt,
    });
  }

  async deleteTask(code: string): Promise<void> {
    const target = await this.findTaskRowByCode(code);
    if (!target) {
      throw new SlateError(`Task '${code}' not found`, 404);
    }
    if (!target.archivedAt) {
      throw new SlateError("Only archived tasks can be permanently deleted", 409);
    }

    const attachments = await this.db.select().from(taskAttachments)
      .where(eq(taskAttachments.taskCode, target.code));
    const normalized = target.code.trim().toUpperCase();
    const remainingRows = await this.db
      .select({ id: tasks.id, dependsOnJson: tasks.dependsOnJson })
      .from(tasks)
      .where(ne(tasks.id, target.id));

    // Guard every write against an unarchive between the initial read and batch.
    const archived = "SELECT code FROM tasks WHERE id = ? AND code = ? AND archived_at IS NOT NULL";
    const args = [target.id, target.code];
    const now = new Date().toISOString();
    const statements: SqlStatement[] = [];
    for (const row of remainingRows) {
      const deps = safeJsonParse<string[]>(row.dependsOnJson, []);
      const nextDeps = deps.filter((dep) => dep.trim().toUpperCase() !== normalized);
      if (nextDeps.length !== deps.length) {
        statements.push({
          sql: `UPDATE tasks SET depends_on_json = ?, updated_at = ? WHERE id = ? AND EXISTS (${archived})`,
          args: [JSON.stringify(dedupeStrings(nextDeps)), now, row.id, ...args],
        });
      }
    }
    statements.push(
      { sql: `DELETE FROM task_notes WHERE task_code = (${archived})`, args },
      { sql: `DELETE FROM task_attachments WHERE task_code = (${archived})`, args },
      { sql: "DELETE FROM tasks WHERE id = ? AND code = ? AND archived_at IS NOT NULL", args },
    );
    await this.executor.batch(statements);
    const [remaining] = await this.db.select({ id: tasks.id }).from(tasks)
      .where(eq(tasks.id, target.id)).limit(1);
    if (remaining) throw new SlateError("Only archived tasks can be permanently deleted", 409);
    await this.deleteStoredObjects(attachments);
  }

  async addNote(code: string, content: string): Promise<TaskNote> {
    const target = await this.findTaskIdentityByCode(code);
    if (!target) {
      throw new SlateError(`Task '${code}' not found`, 404);
    }

    const now = nextMonotonicIso(target.updatedAt);
    const row = {
      id: crypto.randomUUID(),
      taskCode: target.code,
      content: content.trim(),
      createdAt: now,
    };

    await this.db.insert(taskNotes).values(row);
    await this.db
      .update(tasks)
      .set({ updatedAt: now })
      .where(eq(tasks.id, target.id));

    return hydrateNote(row);
  }

  async deleteNote(code: string, noteId: string): Promise<void> {
    const target = await this.findTaskIdentityByCode(code);
    if (!target) {
      throw new SlateError(`Task '${code}' not found`, 404);
    }

    const existing = await this.db
      .select({ id: taskNotes.id })
      .from(taskNotes)
      .where(and(eq(taskNotes.id, noteId), eq(taskNotes.taskCode, target.code)))
      .limit(1);
    if (existing.length === 0) {
      throw new SlateError(`Note '${noteId}' not found`, 404);
    }

    await this.db
      .delete(taskNotes)
      .where(and(eq(taskNotes.id, noteId), eq(taskNotes.taskCode, target.code)));
  }

  async getDigest(filter: TaskFilter): Promise<Digest> {
    await this.runAutoArchive();
    const allTasks = filter.q?.trim()
      ? await this.loadAllHydratedTasks()
      : await this.loadAllHydratedTaskSummaries();
    const matched = filterTasks(allTasks, { ...filter, archived: "exclude" });
    return computeDigest(matched, new Date().toISOString());
  }

  async getWorkspaceProbe(): Promise<WorkspaceProbe> {
    await this.runAutoArchive();
    const [taskStatsRows, projectStatsRows, noteStatsRows, attachmentStatsRows] = await Promise.all([
      this.db
        .select({
          totalTasks: sql<number>`COUNT(*)`,
          activeTasks: sql<number>`COALESCE(SUM(CASE WHEN ${tasks.archivedAt} IS NULL THEN 1 ELSE 0 END), 0)`,
          archivedTasks: sql<number>`COALESCE(SUM(CASE WHEN ${tasks.archivedAt} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
          maxTaskUpdatedAt: sql<string>`COALESCE(MAX(${tasks.updatedAt}), '')`,
          maxActiveTaskUpdatedAt: sql<string>`COALESCE(MAX(CASE WHEN ${tasks.archivedAt} IS NULL THEN ${tasks.updatedAt} ELSE NULL END), '')`,
          totalUpdatedSecSum: sql<number>`COALESCE(SUM(COALESCE(CAST(strftime('%s', ${tasks.updatedAt}) AS INTEGER), 0)), 0)`,
          totalUpdatedMsSum: sql<number>`COALESCE(SUM(COALESCE(CAST(substr(${tasks.updatedAt}, 21, 3) AS INTEGER), 0)), 0)`,
          activeUpdatedSecSum: sql<number>`COALESCE(SUM(CASE WHEN ${tasks.archivedAt} IS NULL THEN COALESCE(CAST(strftime('%s', ${tasks.updatedAt}) AS INTEGER), 0) ELSE 0 END), 0)`,
          activeUpdatedMsSum: sql<number>`COALESCE(SUM(CASE WHEN ${tasks.archivedAt} IS NULL THEN COALESCE(CAST(substr(${tasks.updatedAt}, 21, 3) AS INTEGER), 0) ELSE 0 END), 0)`,
        })
        .from(tasks),
      this.db
        .select({
          projectCount: sql<number>`COUNT(*)`,
          maxProjectCreatedAt: sql<string>`COALESCE(MAX(${projects.createdAt}), '')`,
          totalNextSeq: sql<number>`COALESCE(SUM(${projects.nextSeq}), 0)`,
        })
        .from(projects),
      this.db
        .select({
          noteCount: sql<number>`COUNT(*)`,
          maxNoteCreatedAt: sql<string>`COALESCE(MAX(${taskNotes.createdAt}), '')`,
        })
        .from(taskNotes),
      this.db
        .select({
          count: sql<number>`COUNT(*)`,
          maxCreatedAt: sql<string>`COALESCE(MAX(${taskAttachments.createdAt}), '')`,
        })
        .from(taskAttachments),
    ]);

    const tRow = taskStatsRows[0];
    const pRow = projectStatsRows[0];
    const nRow = noteStatsRows[0];

    const totalTasks = Number(tRow?.totalTasks ?? 0);
    const activeTaskCount = Number(tRow?.activeTasks ?? 0);
    const archivedCount = Number(tRow?.archivedTasks ?? 0);
    const maxTaskUpdatedAt = String(tRow?.maxTaskUpdatedAt ?? "");
    const maxActiveTaskUpdatedAt = String(tRow?.maxActiveTaskUpdatedAt ?? "");
    const totalUpdatedSecSum = Number(tRow?.totalUpdatedSecSum ?? 0);
    const totalUpdatedMsSum = Number(tRow?.totalUpdatedMsSum ?? 0);
    const activeUpdatedSecSum = Number(tRow?.activeUpdatedSecSum ?? 0);
    const activeUpdatedMsSum = Number(tRow?.activeUpdatedMsSum ?? 0);
    const activeUpdatedChecksum = `${activeUpdatedSecSum}.${activeUpdatedMsSum}`;

    const projectCount = Number(pRow?.projectCount ?? 0);
    const maxProjectCreatedAt = String(pRow?.maxProjectCreatedAt ?? "");
    const totalNextSeq = Number(pRow?.totalNextSeq ?? 0);

    const noteCount = Number(nRow?.noteCount ?? 0);
    const maxNoteCreatedAt = String(nRow?.maxNoteCreatedAt ?? "");

    const revision = [
      "v1",
      totalTasks,
      activeTaskCount,
      archivedCount,
      maxTaskUpdatedAt,
      maxActiveTaskUpdatedAt,
      `${totalUpdatedSecSum}.${totalUpdatedMsSum}`,
      activeUpdatedChecksum,
      projectCount,
      maxProjectCreatedAt,
      totalNextSeq,
      noteCount,
      maxNoteCreatedAt,
      attachmentStatsRows[0]?.count ?? 0,
      attachmentStatsRows[0]?.maxCreatedAt ?? "",
    ].join("|");

    return {
      revision,
      activeTaskCount,
      archivedCount,
      projectCount,
      maxActiveTaskUpdatedAt,
      activeUpdatedChecksum,
    };
  }

  async listViews(): Promise<SavedView[]> {
    const rows = await this.db
      .select()
      .from(savedViews)
      .orderBy(asc(savedViews.createdAt));
    return rows.map(hydrateView);
  }

  async createView(input: CreateViewInput): Promise<SavedView> {
    const now = new Date().toISOString();
    const row = {
      id: input.id?.trim() || crypto.randomUUID(),
      name: input.name.trim(),
      icon: input.icon?.trim() || "layers",
      filtersJson: JSON.stringify(input.filters ?? {}),
      layout: input.layout?.trim() || "table",
      createdAt: now,
    };

    await this.db.insert(savedViews).values(row);
    return hydrateView(row);
  }

  async deleteView(id: string): Promise<void> {
    const existing = await this.db
      .select({ id: savedViews.id })
      .from(savedViews)
      .where(eq(savedViews.id, id))
      .limit(1);
    if (existing.length === 0) {
      throw new SlateError(`View '${id}' not found`, 404);
    }
    await this.db.delete(savedViews).where(eq(savedViews.id, id));
  }

  async exportSnapshot(): Promise<ExportSnapshot> {
    const [projectRows, taskRows, noteRows, attachmentRows, viewRows, currentSettings] =
      await Promise.all([
        this.db.select().from(projects).orderBy(asc(projects.createdAt)),
        this.db.select().from(tasks).orderBy(asc(tasks.createdAt)),
        this.db.select().from(taskNotes).orderBy(asc(taskNotes.createdAt)),
        this.db.select().from(taskAttachments).orderBy(asc(taskAttachments.createdAt)),
        this.db.select().from(savedViews).orderBy(desc(savedViews.createdAt)),
        this.getSettings(),
      ]);

    const taskCounts = new Map<string, number>();
    const activeTaskCounts = new Map<string, number>();
    for (const row of taskRows) {
      taskCounts.set(row.projectId, (taskCounts.get(row.projectId) ?? 0) + 1);
      if (row.archivedAt === null) {
        activeTaskCounts.set(
          row.projectId,
          (activeTaskCounts.get(row.projectId) ?? 0) + 1,
        );
      }
    }
    const stateByCode = buildTaskStateMap(taskRows);
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      projects: projectRows.map((row) =>
        hydrateProject(
          row,
          taskCounts.get(row.id) ?? 0,
          activeTaskCounts.get(row.id) ?? 0,
        ),
      ),
      tasks: taskRows.map((row) => hydrateTask(row, stateByCode)).sort(compareTasks),
      notes: noteRows.map(hydrateNote),
      attachments: attachmentRows,
      views: viewRows.map(hydrateView).reverse(),
      settings: currentSettings,
    };
  }

  async importSnapshot(
    input: ImportSnapshotInput,
  ): Promise<{ projects: number; tasks: number; notes: number; views: number; attachments: number }> {
    const attachments = input.attachments ?? [];
    if (attachments.length > MAX_IMPORT_ATTACHMENTS) {
      throw new SlateError(`Cannot import more than ${MAX_IMPORT_ATTACHMENTS} attachments`, 400);
    }
    if (input.projects.length > MAX_IMPORT_PROJECTS) {
      throw new SlateError(
        `Cannot import more than ${MAX_IMPORT_PROJECTS} projects`,
        400,
      );
    }
    if (input.tasks.length > MAX_IMPORT_TASKS) {
      throw new SlateError(
        `Cannot import more than ${MAX_IMPORT_TASKS} tasks`,
        400,
      );
    }
    if (input.notes.length > MAX_IMPORT_NOTES) {
      throw new SlateError(
        `Cannot import more than ${MAX_IMPORT_NOTES} notes`,
        400,
      );
    }
    if (input.views.length > MAX_IMPORT_VIEWS) {
      throw new SlateError(
        `Cannot import more than ${MAX_IMPORT_VIEWS} views`,
        400,
      );
    }

    const mode = input.mode ?? "merge";
    const now = new Date().toISOString();

    // In-memory preflight validation before touching the database.
    const seenProjectIds = new Set<string>();
    const seenProjectPrefixes = new Map<string, string>();
    for (const p of input.projects) {
      const projectId = p.id.trim();
      if (seenProjectIds.has(projectId)) {
        throw new SlateError(`Duplicate project id '${projectId}' in snapshot`, 400);
      }
      seenProjectIds.add(projectId);

      const normPrefix = p.prefix.trim().toUpperCase();
      if (!normPrefix) {
        throw new SlateError(`Project '${projectId}' has an empty prefix`, 400);
      }
      const existingOwner = seenProjectPrefixes.get(normPrefix);
      if (existingOwner && existingOwner !== projectId) {
        throw new SlateError(
          `Duplicate project prefix '${normPrefix}' in snapshot`,
          400,
        );
      }
      seenProjectPrefixes.set(normPrefix, projectId);
    }

    const existingProjects =
      mode === "merge"
        ? await this.db
            .select({
              id: projects.id,
              prefix: projects.prefix,
              nextSeq: projects.nextSeq,
            })
            .from(projects)
        : [];
    const existingTasks =
      mode === "merge"
        ? await this.db
            .select({
              id: tasks.id,
              code: tasks.code,
              projectId: tasks.projectId,
            })
            .from(tasks)
        : [];

    if (mode === "merge") {
      for (const ep of existingProjects) {
        const epPrefix = ep.prefix.trim().toUpperCase();
        const incomingOwner = seenProjectPrefixes.get(epPrefix);
        if (incomingOwner && incomingOwner !== ep.id) {
          throw new SlateError(
            `Project prefix '${epPrefix}' conflicts with existing project '${ep.id}'`,
            409,
          );
        }
      }
    }

    const validProjectIds = new Set<string>(seenProjectIds);
    for (const ep of existingProjects) {
      validProjectIds.add(ep.id);
    }

    const existingTaskCodeById = new Map<string, string>();
    const validTaskCodes = new Set<string>();
    for (const et of existingTasks) {
      const upperCode = et.code.trim().toUpperCase();
      existingTaskCodeById.set(et.id, upperCode);
      validTaskCodes.add(upperCode);
    }

    const seenTaskIds = new Set<string>();
    const seenTaskCodes = new Set<string>();
    for (const t of input.tasks) {
      const normalizedCode = t.code.trim().toUpperCase();
      const taskProjectId = t.projectId.trim();
      const taskId = t.id?.trim();
      if (!validProjectIds.has(taskProjectId)) {
        throw new SlateError(
          `Task '${normalizedCode}' references unknown projectId '${taskProjectId}'`,
          400,
        );
      }
      if (seenTaskCodes.has(normalizedCode)) {
        throw new SlateError(
          `Duplicate task code '${normalizedCode}' in snapshot`,
          400,
        );
      }
      seenTaskCodes.add(normalizedCode);
      validTaskCodes.add(normalizedCode);
      if (taskId) {
        if (seenTaskIds.has(taskId)) {
          throw new SlateError(`Duplicate task id '${taskId}' in snapshot`, 400);
        }
        seenTaskIds.add(taskId);
        const existingCodeForId = existingTaskCodeById.get(taskId);
        if (existingCodeForId && existingCodeForId !== normalizedCode) {
          throw new SlateError(
            `Task id '${taskId}' conflicts with existing task '${existingCodeForId}'`,
            409,
          );
        }
      }
    }

    const seenNoteIds = new Set<string>();
    for (const n of input.notes) {
      const normalizedTaskCode = n.taskCode.trim().toUpperCase();
      const noteId = n.id?.trim();
      if (!validTaskCodes.has(normalizedTaskCode)) {
        throw new SlateError(
          `Note references unknown taskCode '${normalizedTaskCode}'`,
          400,
        );
      }
      if (noteId) {
        if (seenNoteIds.has(noteId)) {
          throw new SlateError(`Duplicate note id '${noteId}' in snapshot`, 400);
        }
        seenNoteIds.add(noteId);
      }
    }

    const seenAttachmentIds = new Set<string>();
    const attachmentIdsByKey = new Map<string, string>();
    for (const a of attachments) {
      assertValidStorageKey(a.storageKey);
      if (!validTaskCodes.has(a.taskCode.trim().toUpperCase())) {
        throw new SlateError(`Attachment references unknown taskCode '${a.taskCode}'`, 400);
      }
      if (seenAttachmentIds.has(a.id)) {
        throw new SlateError("Duplicate attachment id in snapshot", 400);
      }
      if (attachmentIdsByKey.has(a.storageKey)) {
        throw new SlateError("Duplicate attachment storage key in snapshot", 400);
      }
      seenAttachmentIds.add(a.id);
      attachmentIdsByKey.set(a.storageKey, a.id);
    }
    if (mode === "merge" && attachments.length) {
      const existing = await this.db
        .select({ id: taskAttachments.id, storageKey: taskAttachments.storageKey })
        .from(taskAttachments)
        .where(inArray(taskAttachments.storageKey, codeBindings([...attachmentIdsByKey.keys()])));
      for (const row of existing) {
        if (attachmentIdsByKey.get(row.storageKey) !== row.id) {
          throw new SlateError("Attachment storage key already in use", 409);
        }
      }
    }

    const seenViewIds = new Set<string>();
    for (const v of input.views) {
      const viewId = v.id?.trim();
      if (viewId) {
        if (seenViewIds.has(viewId)) {
          throw new SlateError(`Duplicate view id '${viewId}' in snapshot`, 400);
        }
        seenViewIds.add(viewId);
      }
    }

    // Compute final max sequence per project across existing (in merge) + incoming tasks.
    const maxSeqByProject = new Map<string, number>();
    const trackSeq = (projectId: string, code: string) => {
      const seq = Number.parseInt(code.split("-").pop() ?? "", 10);
      if (!Number.isFinite(seq)) return;
      const prev = maxSeqByProject.get(projectId) ?? 0;
      if (seq > prev) maxSeqByProject.set(projectId, seq);
    };
    for (const row of existingTasks) {
      trackSeq(row.projectId, row.code);
    }
    for (const t of input.tasks) {
      trackSeq(t.projectId.trim(), t.code.trim().toUpperCase());
    }

    const existingNextSeqByProject = new Map<string, number>();
    for (const ep of existingProjects) {
      existingNextSeqByProject.set(ep.id, ep.nextSeq);
    }

    const statements: SqlStatement[] = [];

    if (mode === "replace") {
      statements.push(
        { sql: "DELETE FROM task_attachments" },
        { sql: "DELETE FROM task_notes" },
        { sql: "DELETE FROM tasks" },
        { sql: "DELETE FROM saved_views" },
        { sql: "DELETE FROM projects" },
      );
    }

    for (const p of input.projects) {
      const projectId = p.id.trim();
      const maxSeq = maxSeqByProject.get(projectId) ?? 0;
      const prevNextSeq = existingNextSeqByProject.get(projectId) ?? 1;
      const finalNextSeq = Math.max(p.nextSeq, prevNextSeq, maxSeq + 1);
      statements.push({
        sql: `INSERT INTO projects (id, name, prefix, color, next_seq, created_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                prefix = excluded.prefix,
                color = excluded.color,
                next_seq = excluded.next_seq`,
        args: [
          projectId,
          p.name.trim(),
          p.prefix.trim().toUpperCase(),
          p.color.trim(),
          finalNextSeq,
          p.createdAt ?? now,
        ],
      });
    }

    for (const t of input.tasks) {
      const normalizedCode = t.code.trim().toUpperCase();
      const filteredDeps = dedupeStrings(t.dependsOn).filter(
        (dep) => dep.toUpperCase() !== normalizedCode,
      );
      statements.push({
        sql: `INSERT INTO tasks (
                id, code, project_id, title, bucket, type, priority, urgency,
                sort_order, epic, tags_json, depends_on_json, external_refs_json,
                next_action, detail_md, created_at, updated_at, completed_at, archived_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(code) DO UPDATE SET
                project_id = excluded.project_id,
                title = excluded.title,
                bucket = excluded.bucket,
                type = excluded.type,
                priority = excluded.priority,
                urgency = excluded.urgency,
                sort_order = excluded.sort_order,
                epic = excluded.epic,
                tags_json = excluded.tags_json,
                depends_on_json = excluded.depends_on_json,
                external_refs_json = excluded.external_refs_json,
                next_action = excluded.next_action,
                detail_md = excluded.detail_md,
                updated_at = excluded.updated_at,
                completed_at = excluded.completed_at,
                archived_at = excluded.archived_at`,
        args: [
          t.id?.trim() || crypto.randomUUID(),
          normalizedCode,
          t.projectId.trim(),
          t.title.trim(),
          t.bucket,
          t.type,
          t.priority,
          t.urgency,
          t.sortOrder,
          t.epic ?? null,
          JSON.stringify(dedupeStrings(t.tags)),
          JSON.stringify(filteredDeps),
          JSON.stringify(t.externalRefs),
          t.nextAction ?? "",
          t.detailMd ?? "",
          t.createdAt ?? now,
          t.updatedAt ?? now,
          t.completedAt ?? (t.bucket === "done" ? now : null),
          t.archivedAt ?? null,
        ],
      });
    }

    for (const n of input.notes) {
      statements.push({
        sql: `INSERT INTO task_notes (id, task_code, content, created_at)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                task_code = excluded.task_code,
                content = excluded.content`,
        args: [
          n.id?.trim() || crypto.randomUUID(),
          n.taskCode.trim().toUpperCase(),
          n.content.trim(),
          n.createdAt ?? now,
        ],
      });
    }

    for (const a of attachments) {
      statements.push({
        sql: `INSERT INTO task_attachments
                (id, task_code, filename, content_type, size_bytes, storage_key, storage_driver, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                task_code = excluded.task_code,
                filename = excluded.filename,
                content_type = excluded.content_type,
                size_bytes = excluded.size_bytes,
                storage_key = excluded.storage_key,
                storage_driver = excluded.storage_driver,
                created_at = excluded.created_at`,
        args: [
          a.id, a.taskCode.trim().toUpperCase(), sanitizeFilename(a.filename, a.storageKey.split(".")[1]),
          a.contentType, a.sizeBytes, a.storageKey, a.storageDriver, a.createdAt ?? now,
        ],
      });
    }

    for (const v of input.views) {
      statements.push({
        sql: `INSERT INTO saved_views (id, name, icon, filters_json, layout, created_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                icon = excluded.icon,
                filters_json = excluded.filters_json,
                layout = excluded.layout`,
        args: [
          v.id?.trim() || crypto.randomUUID(),
          v.name.trim(),
          v.icon.trim(),
          JSON.stringify(v.filters),
          v.layout.trim(),
          v.createdAt ?? now,
        ],
      });
    }

    if (mode === "merge") {
      for (const ep of existingProjects) {
        if (seenProjectIds.has(ep.id)) continue;
        const maxSeq = maxSeqByProject.get(ep.id) ?? 0;
        if (ep.nextSeq <= maxSeq) {
          statements.push({
            sql: "UPDATE projects SET next_seq = ? WHERE id = ?",
            args: [maxSeq + 1, ep.id],
          });
        }
      }
    }

    if (input.settings) {
      statements.push({
        sql: `INSERT INTO settings (key, value) VALUES (?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        args: [AUTO_ARCHIVE_DAYS_KEY, String(input.settings.autoArchiveDays)],
      });
    } else if (mode === "replace") {
      statements.push({
        sql: `INSERT INTO settings (key, value) VALUES (?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        args: [AUTO_ARCHIVE_DAYS_KEY, "0"],
      });
    }

    statements.push({
      sql: `INSERT INTO settings (key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      args: [INITIALIZED_SETTING_KEY, "1"],
    });

    await this.executor.batch(statements);
    resetAutoArchiveThrottle();

    return {
      projects: input.projects.length,
      tasks: input.tasks.length,
      notes: input.notes.length,
      attachments: attachments.length,
      views: input.views.length,
    };
  }
}
