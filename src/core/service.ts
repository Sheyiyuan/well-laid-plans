import { and, asc, desc, eq, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import type { SqlExecutor, SqlStatement } from "../db/init.js";
import {
  projects,
  savedViews,
  settings,
  taskNotes,
  tasks,
  type SlateDb,
} from "../db/schema.js";
import {
  buildTaskStateMap,
  compareArchivedTasks,
  compareTasks,
  computeDigest,
  computeEpics,
  computeTags,
  dedupeStrings,
  deriveProjectPrefix,
  filterTasks,
  formatTaskCode,
  hydrateNote,
  hydrateProject,
  hydrateTask,
  hydrateView,
  safeJsonParse,
  slugifyProjectId,
  toTaskSummary,
} from "./logic.js";
import {
  MAX_IMPORT_PROJECTS,
  MAX_IMPORT_TASKS,
  type AppSettings,
  type Bucket,
  type CreateProjectInput,
  type CreateTaskInput,
  type CreateViewInput,
  type Digest,
  type EpicSummary,
  type ExportSnapshot,
  type ImportSnapshotInput,
  type Project,
  type SavedView,
  type Task,
  type TaskFilter,
  type TaskNote,
  type TaskSummary,
  type UpdateSettingsInput,
  type UpdateTaskInput,
} from "./types.js";

const AUTO_ARCHIVE_DAYS_KEY = "autoArchiveDays";
const INITIALIZED_SETTING_KEY = "initialized";
const AUTO_ARCHIVE_THROTTLE_MS = 60_000;
let lastAutoArchiveAt = 0;

export function resetAutoArchiveThrottle(): void {
  lastAutoArchiveAt = 0;
}

export class SlateError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "SlateError";
    this.status = status;
  }
}

export interface TaskListResult<T extends Task | TaskSummary = Task> {
  tasks: T[];
  tags: string[];
  epics: EpicSummary[];
}

export class SlateService {
  constructor(
    private readonly db: SlateDb,
    private readonly executor?: SqlExecutor,
  ) {}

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
    const [projectRows, taskRows] = await Promise.all([
      this.db.select().from(projects).orderBy(asc(projects.createdAt)),
      this.db
        .select({ projectId: tasks.projectId, archivedAt: tasks.archivedAt })
        .from(tasks),
    ]);
    const totalCounts = new Map<string, number>();
    const activeCounts = new Map<string, number>();
    for (const t of taskRows) {
      totalCounts.set(t.projectId, (totalCounts.get(t.projectId) ?? 0) + 1);
      if (t.archivedAt === null) {
        activeCounts.set(t.projectId, (activeCounts.get(t.projectId) ?? 0) + 1);
      }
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
    const existing = await this.db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, id))
      .limit(1);
    if (existing.length > 0) {
      throw new SlateError(`Project '${id}' already exists`, 409);
    }

    const name = input.name.trim();
    const prefix = input.prefix?.trim()
      ? input.prefix.trim().toUpperCase()
      : deriveProjectPrefix(name);
    const now = new Date().toISOString();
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
    } catch (err) {
      const retryExisting = await this.db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, id))
        .limit(1);
      if (retryExisting.length > 0) {
        throw new SlateError(`Project '${id}' already exists`, 409);
      }
      throw err;
    }
    return hydrateProject(row, 0, 0);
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
        if (this.executor) {
          statements.push({
            sql: "UPDATE tasks SET depends_on_json = ?, updated_at = ? WHERE id = ?",
            args: [JSON.stringify(nextDeps), now, row.id],
          });
          statements.push({
            sql: "INSERT INTO task_notes (id, task_code, content, created_at) VALUES (?, ?, ?, ?)",
            args: [noteId, row.code, noteContent, now],
          });
        } else {
          await this.db
            .update(tasks)
            .set({
              dependsOnJson: JSON.stringify(nextDeps),
              updatedAt: now,
            })
            .where(eq(tasks.id, row.id));
          await this.db.insert(taskNotes).values({
            id: noteId,
            taskCode: row.code,
            content: noteContent,
            createdAt: now,
          });
        }
      }
    }

    if (this.executor) {
      for (const item of projectTasks) {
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
      return;
    }

    for (const item of projectTasks) {
      await this.db.delete(taskNotes).where(eq(taskNotes.taskCode, item.code));
    }
    await this.db.delete(tasks).where(eq(tasks.projectId, id));
    await this.db.delete(projects).where(eq(projects.id, id));
  }

  private async loadTaskStateRows(): Promise<
    Array<{
      id: string;
      code: string;
      bucket: string;
      archivedAt: string | null;
    }>
  > {
    return this.db
      .select({
        id: tasks.id,
        code: tasks.code,
        bucket: tasks.bucket,
        archivedAt: tasks.archivedAt,
      })
      .from(tasks);
  }

  private async loadAllHydratedTasks(): Promise<Task[]> {
    const rows = await this.db.select().from(tasks);
    const stateByCode = buildTaskStateMap(rows);
    return rows.map((row) => hydrateTask(row, stateByCode));
  }

  async listTasks(
    filter: TaskFilter,
    opts?: { compact?: false },
  ): Promise<TaskListResult<Task>>;
  async listTasks(
    filter: TaskFilter,
    opts: { compact: true },
  ): Promise<TaskListResult<TaskSummary>>;
  async listTasks(
    filter: TaskFilter,
    opts?: { compact?: boolean },
  ): Promise<TaskListResult<Task | TaskSummary>> {
    await this.runAutoArchive();
    const allTasks = await this.loadAllHydratedTasks();

    const projectScoped = filter.projectId?.length
      ? allTasks.filter((t) => filter.projectId!.includes(t.projectId))
      : allTasks;
    const projectScopedActive = projectScoped.filter((t) => t.archivedAt === null);

    const tags = computeTags(projectScopedActive);
    const epics = computeEpics(projectScoped);

    const sorter =
      filter.archived === "only" ? compareArchivedTasks : compareTasks;
    const matched = filterTasks(allTasks, filter).sort(sorter);
    const resultTasks = opts?.compact ? matched.map(toTaskSummary) : matched;

    return { tasks: resultTasks, tags, epics };
  }

  async getTask(code: string): Promise<{ task: Task; notes: TaskNote[] } | null> {
    const normalized = code.trim().toUpperCase();
    const stateRows = await this.loadTaskStateRows();
    const matched = stateRows.find((r) => r.code.toUpperCase() === normalized);
    if (!matched) {
      return null;
    }

    const [targetRows, noteRows] = await Promise.all([
      this.db.select().from(tasks).where(eq(tasks.id, matched.id)).limit(1),
      this.db
        .select()
        .from(taskNotes)
        .where(eq(taskNotes.taskCode, matched.code))
        .orderBy(asc(taskNotes.createdAt)),
    ]);
    const target = targetRows[0];
    if (!target) {
      return null;
    }

    const stateByCode = buildTaskStateMap(stateRows);
    const task = hydrateTask(target, stateByCode);

    return {
      task,
      notes: noteRows.map(hydrateNote),
    };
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

    await this.db.insert(tasks).values(newRow);

    const stateRows = await this.loadTaskStateRows();
    return hydrateTask(newRow, buildTaskStateMap(stateRows));
  }

  async updateTask(code: string, patch: UpdateTaskInput): Promise<Task> {
    const normalized = code.trim().toUpperCase();
    const stateRows = await this.loadTaskStateRows();
    const matched = stateRows.find((r) => r.code.toUpperCase() === normalized);
    if (!matched) {
      throw new SlateError(`Task '${code}' not found`, 404);
    }

    const existingRows = await this.db
      .select()
      .from(tasks)
      .where(eq(tasks.id, matched.id))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) {
      throw new SlateError(`Task '${code}' not found`, 404);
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

    const now = new Date().toISOString();
    const nextBucket = patch.bucket ?? existing.bucket;
    let nextCompletedAt = existing.completedAt;
    if (patch.bucket !== undefined) {
      if (patch.bucket === "done" && existing.bucket !== "done") {
        nextCompletedAt = now;
      } else if (patch.bucket !== "done" && existing.bucket === "done") {
        nextCompletedAt = null;
      }
    }

    let nextArchivedAt = existing.archivedAt ?? null;
    if (patch.archived !== undefined) {
      nextArchivedAt = patch.archived ? (existing.archivedAt ?? now) : null;
    }

    const updatedRow = {
      ...existing,
      projectId: patch.projectId ?? existing.projectId,
      title: patch.title !== undefined ? patch.title.trim() : existing.title,
      bucket: nextBucket,
      type: patch.type ?? existing.type,
      priority: patch.priority ?? existing.priority,
      urgency: patch.urgency ?? existing.urgency,
      sortOrder: patch.sortOrder ?? existing.sortOrder,
      epic: patch.epic !== undefined ? (patch.epic ? patch.epic.trim() : null) : existing.epic,
      tagsJson:
        patch.tags !== undefined
          ? JSON.stringify(dedupeStrings(patch.tags))
          : existing.tagsJson,
      dependsOnJson:
        patch.dependsOn !== undefined
          ? JSON.stringify(
              dedupeStrings(patch.dependsOn).filter(
                (dep) => dep.toUpperCase() !== existing.code.toUpperCase(),
              ),
            )
          : existing.dependsOnJson,
      externalRefsJson:
        patch.externalRefs !== undefined
          ? JSON.stringify(patch.externalRefs)
          : existing.externalRefsJson,
      nextAction: patch.nextAction !== undefined ? patch.nextAction : existing.nextAction,
      detailMd: patch.detailMd !== undefined ? patch.detailMd : existing.detailMd,
      updatedAt: now,
      completedAt: nextCompletedAt,
      archivedAt: nextArchivedAt,
    };

    await this.db
      .update(tasks)
      .set({
        projectId: updatedRow.projectId,
        title: updatedRow.title,
        bucket: updatedRow.bucket,
        type: updatedRow.type,
        priority: updatedRow.priority,
        urgency: updatedRow.urgency,
        sortOrder: updatedRow.sortOrder,
        epic: updatedRow.epic,
        tagsJson: updatedRow.tagsJson,
        dependsOnJson: updatedRow.dependsOnJson,
        externalRefsJson: updatedRow.externalRefsJson,
        nextAction: updatedRow.nextAction,
        detailMd: updatedRow.detailMd,
        updatedAt: updatedRow.updatedAt,
        completedAt: updatedRow.completedAt,
        archivedAt: updatedRow.archivedAt,
      })
      .where(eq(tasks.id, existing.id));

    const updatedMapRows = stateRows.map((r) =>
      r.id === existing.id
        ? {
            code: updatedRow.code,
            bucket: updatedRow.bucket,
            archivedAt: updatedRow.archivedAt,
          }
        : r,
    );
    return hydrateTask(updatedRow, buildTaskStateMap(updatedMapRows));
  }

  async archiveTask(code: string, archived = true): Promise<Task> {
    return this.updateTask(code, { archived });
  }

  async upsertTask(
    input: CreateTaskInput & { code?: string },
  ): Promise<{ task: Task; created: boolean }> {
    if (input.code) {
      const existing = await this.getTask(input.code);
      if (existing) {
        const task = await this.updateTask(existing.task.code, {
          projectId: input.projectId,
          title: input.title,
          bucket: input.bucket,
          type: input.type,
          priority: input.priority,
          urgency: input.urgency,
          sortOrder: input.sortOrder,
          epic: input.epic,
          tags: input.tags,
          dependsOn: input.dependsOn,
          externalRefs: input.externalRefs,
          nextAction: input.nextAction,
          detailMd: input.detailMd,
        });
        return { task, created: false };
      }
      throw new SlateError(`Task '${input.code}' not found for update`, 404);
    }

    const task = await this.createTask(input);
    return { task, created: true };
  }

  async moveTask(
    code: string,
    bucket: Bucket,
    nextAction?: string,
    noteContent?: string,
  ): Promise<{ task: Task; note: TaskNote | null }> {
    const task = await this.updateTask(code, {
      bucket,
      ...(nextAction !== undefined ? { nextAction } : {}),
    });

    let note: TaskNote | null = null;
    if (noteContent && noteContent.trim()) {
      note = await this.addNote(task.code, noteContent.trim());
    }

    return { task, note };
  }

  async deleteTask(code: string): Promise<void> {
    const normalized = code.trim().toUpperCase();
    const allRows = await this.db
      .select({
        id: tasks.id,
        code: tasks.code,
        archivedAt: tasks.archivedAt,
        dependsOnJson: tasks.dependsOnJson,
      })
      .from(tasks);
    const target = allRows.find((r) => r.code.toUpperCase() === normalized);
    if (!target) {
      throw new SlateError(`Task '${code}' not found`, 404);
    }
    if (!target.archivedAt) {
      throw new SlateError("Task must be archived before deletion", 409);
    }

    const now = new Date().toISOString();
    const statements: SqlStatement[] = [];

    for (const row of allRows) {
      if (row.id === target.id) continue;
      const deps = safeJsonParse<string[]>(row.dependsOnJson, []);
      const nextDeps = deps.filter((dep) => dep.toUpperCase() !== normalized);
      if (nextDeps.length !== deps.length) {
        const cleanedJson = JSON.stringify(dedupeStrings(nextDeps));
        if (this.executor) {
          statements.push({
            sql: "UPDATE tasks SET depends_on_json = ?, updated_at = ? WHERE id = ?",
            args: [cleanedJson, now, row.id],
          });
        } else {
          await this.db
            .update(tasks)
            .set({
              dependsOnJson: cleanedJson,
              updatedAt: now,
            })
            .where(eq(tasks.id, row.id));
        }
      }
    }

    if (this.executor) {
      statements.push({
        sql: "DELETE FROM task_notes WHERE task_code = ?",
        args: [target.code],
      });
      statements.push({
        sql: "DELETE FROM tasks WHERE id = ?",
        args: [target.id],
      });
      await this.executor.batch(statements);
      return;
    }

    await this.db.delete(taskNotes).where(eq(taskNotes.taskCode, target.code));
    await this.db.delete(tasks).where(eq(tasks.id, target.id));
  }

  async addNote(code: string, content: string): Promise<TaskNote> {
    const normalized = code.trim().toUpperCase();
    const allRows = await this.db
      .select({ id: tasks.id, code: tasks.code })
      .from(tasks);
    const target = allRows.find((r) => r.code.toUpperCase() === normalized);
    if (!target) {
      throw new SlateError(`Task '${code}' not found`, 404);
    }

    const now = new Date().toISOString();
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
    const normalized = code.trim().toUpperCase();
    const allRows = await this.db
      .select({ id: tasks.id, code: tasks.code })
      .from(tasks);
    const target = allRows.find((r) => r.code.toUpperCase() === normalized);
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
    const allTasks = await this.loadAllHydratedTasks();
    const matched = filterTasks(allTasks, { ...filter, archived: "exclude" });
    return computeDigest(matched, new Date().toISOString());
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
    const [projectRows, taskRows, noteRows, viewRows, currentSettings] =
      await Promise.all([
        this.db.select().from(projects).orderBy(asc(projects.createdAt)),
        this.db.select().from(tasks).orderBy(asc(tasks.createdAt)),
        this.db.select().from(taskNotes).orderBy(asc(taskNotes.createdAt)),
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
      views: viewRows.map(hydrateView).reverse(),
      settings: currentSettings,
    };
  }

  async importSnapshot(
    input: ImportSnapshotInput,
  ): Promise<{ projects: number; tasks: number; notes: number; views: number }> {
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

    if (!this.executor) {
      throw new SlateError("Transactional SQL executor is required for import", 500);
    }

    const mode = input.mode ?? "merge";
    const now = new Date().toISOString();

    // In-memory preflight validation before touching the database.
    const seenProjectIds = new Set<string>();
    for (const p of input.projects) {
      if (seenProjectIds.has(p.id)) {
        throw new SlateError(`Duplicate project id '${p.id}' in snapshot`, 400);
      }
      seenProjectIds.add(p.id);
    }

    const existingProjects =
      mode === "merge"
        ? await this.db
            .select({ id: projects.id, nextSeq: projects.nextSeq })
            .from(projects)
        : [];
    const existingTasks =
      mode === "merge"
        ? await this.db
            .select({ code: tasks.code, projectId: tasks.projectId })
            .from(tasks)
        : [];

    const validProjectIds = new Set<string>(seenProjectIds);
    for (const ep of existingProjects) {
      validProjectIds.add(ep.id);
    }

    const seenTaskIds = new Set<string>();
    const seenTaskCodes = new Set<string>();
    for (const t of input.tasks) {
      const normalizedCode = t.code.toUpperCase();
      if (!validProjectIds.has(t.projectId)) {
        throw new SlateError(
          `Task '${t.code}' references unknown projectId '${t.projectId}'`,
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
      if (t.id) {
        if (seenTaskIds.has(t.id)) {
          throw new SlateError(`Duplicate task id '${t.id}' in snapshot`, 400);
        }
        seenTaskIds.add(t.id);
      }
    }

    const seenNoteIds = new Set<string>();
    for (const n of input.notes) {
      if (n.id) {
        if (seenNoteIds.has(n.id)) {
          throw new SlateError(`Duplicate note id '${n.id}' in snapshot`, 400);
        }
        seenNoteIds.add(n.id);
      }
    }

    const seenViewIds = new Set<string>();
    for (const v of input.views) {
      if (v.id) {
        if (seenViewIds.has(v.id)) {
          throw new SlateError(`Duplicate view id '${v.id}' in snapshot`, 400);
        }
        seenViewIds.add(v.id);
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
      trackSeq(t.projectId, t.code.toUpperCase());
    }

    const existingNextSeqByProject = new Map<string, number>();
    for (const ep of existingProjects) {
      existingNextSeqByProject.set(ep.id, ep.nextSeq);
    }

    const statements: SqlStatement[] = [];

    if (mode === "replace") {
      statements.push(
        { sql: "DELETE FROM task_notes" },
        { sql: "DELETE FROM tasks" },
        { sql: "DELETE FROM saved_views" },
        { sql: "DELETE FROM projects" },
      );
    }

    for (const p of input.projects) {
      const maxSeq = maxSeqByProject.get(p.id) ?? 0;
      const prevNextSeq = existingNextSeqByProject.get(p.id) ?? 1;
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
          p.id,
          p.name,
          p.prefix.toUpperCase(),
          p.color,
          finalNextSeq,
          p.createdAt ?? now,
        ],
      });
    }

    for (const t of input.tasks) {
      const normalizedCode = t.code.toUpperCase();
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
          t.id ?? crypto.randomUUID(),
          normalizedCode,
          t.projectId,
          t.title,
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
          n.id ?? crypto.randomUUID(),
          n.taskCode.toUpperCase(),
          n.content,
          n.createdAt ?? now,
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
          v.id ?? crypto.randomUUID(),
          v.name,
          v.icon,
          JSON.stringify(v.filters),
          v.layout,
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
      views: input.views.length,
    };
  }
}
