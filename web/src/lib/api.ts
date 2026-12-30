import { t } from "./i18n";
import type {
  ApiKeyItem,
  AppSettings,
  AuthStatus,
  CreateTaskInput,
  Digest,
  ExternalRef,
  FilterState,
  Project,
  SanitizedStorageConfig,
  StorageConfigInput,
  StorageDriver,
  StorageStatus,
  Task,
  TaskAttachment,
  TaskNote,
  TasksResponse,
  UpdateTaskInput,
  WorkspaceProbe,
} from "./types";

type UnauthorizedListener = () => void;
let unauthorizedListener: UnauthorizedListener | null = null;

export function setUnauthorizedListener(listener: UnauthorizedListener | null) {
  unauthorizedListener = listener;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: Record<string, unknown>;

  constructor(
    status: number,
    message: string,
    opts?: { code?: string; details?: Record<string, unknown> }
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = opts?.code;
    this.details = opts?.details;
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

export function isUnauthorizedError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

export function isConflictError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 409;
}

export function getErrorMessage(
  err: unknown,
  fallback = t("common.operationFailed")
): string {
  if (err instanceof ApiError && err.message) {
    return err.message;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
}

interface ZodIssueLike {
  path?: Array<string | number>;
  message?: string;
}

function formatZodIssues(issues: unknown): string | null {
  if (!Array.isArray(issues) || issues.length === 0) return null;
  const parts: string[] = [];
  for (const raw of issues.slice(0, 3)) {
    if (!raw || typeof raw !== "object") continue;
    const issue = raw as ZodIssueLike;
    const msg = typeof issue.message === "string" ? issue.message.trim() : "";
    if (!msg) continue;
    const path = Array.isArray(issue.path)
      ? issue.path
          .filter((seg) => seg !== undefined && seg !== null && seg !== "")
          .join(".")
      : "";
    parts.push(path ? `${path}: ${msg}` : msg);
  }
  return parts.length > 0 ? parts.join("; ") : null;
}

function normalizeExternalRefs(refs: unknown): ExternalRef[] {
  if (!Array.isArray(refs)) return [];
  return refs
    .map((item): ExternalRef | null => {
      if (typeof item === "string") {
        return { label: item };
      }
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        const label =
          typeof obj.label === "string"
            ? obj.label
            : typeof obj.url === "string"
              ? obj.url
              : "";
        if (!label) return null;
        return {
          label,
          url: typeof obj.url === "string" ? obj.url : undefined,
          type: typeof obj.type === "string" ? obj.type : undefined,
        };
      }
      return null;
    })
    .filter((x): x is ExternalRef => x !== null);
}

function normalizeTask(raw: Task): Task {
  return {
    ...raw,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    dependsOn: Array.isArray(raw.dependsOn) ? raw.dependsOn : [],
    cancelledDeps: Array.isArray(raw.cancelledDeps) ? raw.cancelledDeps : [],
    archivedAt: raw.archivedAt ?? null,
    externalRefs: normalizeExternalRefs(raw.externalRefs),
  };
}

function parseErrorPayload(
  raw: unknown,
  defaultMessage: string
): {
  message: string;
  code?: string;
  details?: Record<string, unknown>;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { message: defaultMessage };
  }
  const data = raw as Record<string, unknown>;
  const code = typeof data.code === "string" ? data.code : undefined;

  const issuesSummary = formatZodIssues(data.issues);
  const rawMessage =
    typeof data.error === "string" && data.error.trim()
      ? data.error.trim()
      : typeof data.message === "string" && data.message.trim()
        ? data.message.trim()
        : defaultMessage;

  const message = issuesSummary ?? rawMessage;

  const details: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (k === "error" || k === "message" || k === "code") continue;
    if (k === "currentTask" && v && typeof v === "object") {
      details.currentTask = normalizeTask(v as Task);
    } else {
      details[k] = v;
    }
  }

  return {
    message,
    code,
    details: Object.keys(details).length > 0 ? details : undefined,
  };
}

async function request<T>(
  path: string,
  init?: RequestInit & { skipUnauthorized?: boolean }
): Promise<T> {
  const { skipUnauthorized, ...fetchInit } = init ?? {};
  const headers = new Headers(fetchInit.headers);
  if (
    !headers.has("Content-Type") &&
    fetchInit.body !== undefined &&
    !(fetchInit.body instanceof FormData)
  ) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, {
    ...fetchInit,
    credentials: "same-origin",
    headers,
  });

  if (res.status === 401) {
    let parsed: {
      message: string;
      code?: string;
      details?: Record<string, unknown>;
    } = { message: "Unauthorized" };
    try {
      parsed = parseErrorPayload(await res.json(), "Unauthorized");
    } catch {
      // ignore non-JSON
    }
    if (!skipUnauthorized) {
      unauthorizedListener?.();
    }
    throw new ApiError(401, parsed.message, {
      code: parsed.code,
      details: parsed.details,
    });
  }

  if (!res.ok) {
    let parsed: {
      message: string;
      code?: string;
      details?: Record<string, unknown>;
    } = { message: `HTTP ${res.status}` };
    try {
      parsed = parseErrorPayload(await res.json(), `HTTP ${res.status}`);
    } catch {
      // ignore non-JSON error
    }
    throw new ApiError(res.status, parsed.message, {
      code: parsed.code,
      details: parsed.details,
    });
  }

  if (res.status === 204) {
    return {} as T;
  }

  return (await res.json()) as T;
}

function buildQueryParams(
  filters: Partial<FilterState>,
  extra?: { compact?: boolean; limit?: number; offset?: number }
): string {
  const params = new URLSearchParams();
  if (filters.projectId) params.set("projectId", filters.projectId);
  if (filters.bucket) params.set("bucket", filters.bucket);
  if (filters.tags && filters.tags.length > 0) {
    params.set("tag", filters.tags.join(","));
  }
  if (filters.type) params.set("type", filters.type);
  if (filters.quadrant) params.set("quadrant", filters.quadrant);
  if (filters.priority) params.set("priority", filters.priority);
  if (filters.urgency) params.set("urgency", filters.urgency);
  if (filters.epic) params.set("epic", filters.epic);
  if (filters.q?.trim()) params.set("q", filters.q.trim());
  if (filters.unblockedOnly) params.set("unblockedOnly", "true");
  if (filters.archived) params.set("archived", filters.archived);
  if (extra?.compact) params.set("compact", "1");
  if (extra?.limit !== undefined) params.set("limit", String(extra.limit));
  if (extra?.offset !== undefined) params.set("offset", String(extra.offset));
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

let storageStatusCache: {
  expiresAt: number;
  result: Promise<StorageStatus>;
} | null = null;

function storageConfigBody(input?: StorageConfigInput) {
  if (!input) return "{}";
  const { driver, s3, webdav } = input;
  return JSON.stringify({
    driver,
    s3:
      driver === "s3" && s3
        ? { ...s3, secretAccessKey: s3.secretAccessKey || undefined }
        : undefined,
    webdav:
      driver === "webdav" && webdav
        ? { ...webdav, password: webdav.password || undefined }
        : undefined,
  });
}

export const api = {
  getStorageStatus(): Promise<StorageStatus> {
    if (storageStatusCache && storageStatusCache.expiresAt > Date.now()) {
      return storageStatusCache.result;
    }
    const result = request<{ status: StorageStatus } | StorageStatus>(
      "/api/storage/status"
    ).then((res) => ("status" in res ? res.status : res));
    storageStatusCache = { expiresAt: Date.now() + 30_000, result };
    result.catch(() => {
      if (storageStatusCache?.result === result) storageStatusCache = null;
    });
    return result;
  },

  async getStorageConfig(): Promise<SanitizedStorageConfig> {
    const res = await request<{ config: SanitizedStorageConfig }>(
      "/api/storage/config"
    );
    return res.config;
  },

  async updateStorageConfig(
    input: StorageConfigInput
  ): Promise<SanitizedStorageConfig> {
    const res = await request<{ config: SanitizedStorageConfig }>(
      "/api/storage/config",
      { method: "PATCH", body: storageConfigBody(input) }
    );
    storageStatusCache = null;
    return res.config;
  },

  testStorageConnection(input?: StorageConfigInput) {
    return request<{ ok: boolean; driver: StorageDriver | null; message: string }>(
      "/api/storage/test",
      { method: "POST", body: storageConfigBody(input) }
    );
  },

  async getProjects(signal?: AbortSignal): Promise<Project[]> {
    const res = await request<{ projects: Project[] }>("/api/projects", {
      signal,
    });
    return res.projects ?? [];
  },

  async createProject(input: {
    name: string;
    color?: string;
    prefix?: string;
  }): Promise<Project> {
    const res = await request<{ project: Project }>("/api/projects", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return res.project;
  },

  async deleteProject(id: string): Promise<void> {
    await request<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async getTasks(
    filters: Partial<FilterState>,
    opts?: {
      compact?: boolean;
      limit?: number;
      offset?: number;
      signal?: AbortSignal;
    }
  ): Promise<TasksResponse> {
    const compact = opts?.compact ?? true;
    const qs = buildQueryParams(filters, {
      compact,
      limit: opts?.limit,
      offset: opts?.offset,
    });
    const res = await request<TasksResponse>(`/api/tasks${qs}`, {
      signal: opts?.signal,
    });
    return {
      tasks: (res.tasks ?? []).map(normalizeTask),
      total: res.total,
      hasMore: res.hasMore,
      tags: res.tags ?? [],
      epics: res.epics ?? [],
    };
  },

  async getArchivedTasks(q?: string, signal?: AbortSignal): Promise<Task[]> {
    const qs = buildQueryParams({ archived: "only", q }, { compact: true });
    const res = await request<TasksResponse>(`/api/tasks${qs}`, { signal });
    return (res.tasks ?? []).map(normalizeTask);
  },

  async getArchivedCount(signal?: AbortSignal): Promise<number> {
    const qs = buildQueryParams(
      { archived: "only" },
      { compact: true, limit: 1 }
    );
    const res = await request<TasksResponse>(`/api/tasks${qs}`, { signal });
    return typeof res.total === "number" ? res.total : (res.tasks ?? []).length;
  },

  async getTaskDetail(code: string) {
    const res = await request<{
      task: Task;
      notes: TaskNote[];
      attachments?: TaskAttachment[];
    }>(`/api/tasks/${encodeURIComponent(code)}`);
    return {
      task: normalizeTask(res.task),
      notes: res.notes ?? [],
      attachments: res.attachments ?? [],
    };
  },

  uploadTaskAttachment(
    code: string,
    file: File,
    opts?: { filename?: string; note?: string }
  ) {
    const body = new FormData();
    body.append("file", file);
    if (opts?.filename) body.append("filename", opts.filename);
    if (opts?.note) body.append("note", opts.note);
    return request<{
      attachment: TaskAttachment;
      note?: TaskNote | null;
      taskUpdatedAt: string;
    }>(`/api/tasks/${encodeURIComponent(code)}/attachments`, {
      method: "POST",
      body,
    });
  },

  async deleteAttachment(id: string): Promise<void> {
    await request<{ ok: true }>(`/api/attachments/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async createTask(input: CreateTaskInput): Promise<Task> {
    const res = await request<{ task: Task }>("/api/tasks", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return normalizeTask(res.task);
  },

  async updateTask(code: string, input: UpdateTaskInput): Promise<Task> {
    const res = await request<{ task: Task }>(
      `/api/tasks/${encodeURIComponent(code)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      }
    );
    return normalizeTask(res.task);
  },

  async deleteTask(code: string): Promise<void> {
    await request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(code)}`, {
      method: "DELETE",
    });
  },

  async addTaskNote(
    code: string,
    content: string
  ): Promise<{ note: TaskNote; taskUpdatedAt: string }> {
    const res = await request<{ note: TaskNote; taskUpdatedAt?: string }>(
      `/api/tasks/${encodeURIComponent(code)}/notes`,
      {
        method: "POST",
        body: JSON.stringify({ content }),
      }
    );
    return {
      note: res.note,
      taskUpdatedAt: res.taskUpdatedAt ?? res.note.createdAt,
    };
  },

  async deleteTaskNote(code: string, noteId: string): Promise<void> {
    await request<{ ok: boolean }>(
      `/api/tasks/${encodeURIComponent(code)}/notes/${encodeURIComponent(noteId)}`,
      { method: "DELETE" }
    );
  },

  async getDigest(
    filters: Partial<FilterState>,
    signal?: AbortSignal
  ): Promise<Digest> {
    const qs = buildQueryParams(filters);
    const res = await request<{ digest: Digest }>(`/api/digest${qs}`, {
      signal,
    });
    return {
      ...res.digest,
      recommended: res.digest.recommended
        ? normalizeTask(res.digest.recommended)
        : null,
    };
  },

  async getSyncProbe(signal?: AbortSignal): Promise<WorkspaceProbe> {
    const res = await request<{ probe?: WorkspaceProbe; digest?: Digest }>(
      "/api/digest?probe=1",
      { signal }
    );
    if (res.probe && typeof res.probe.revision === "string") {
      return res.probe;
    }
    // Fallback for older servers that do not recognize ?probe=1
    const digest = res.digest;
    const fallbackRevision = digest
      ? [
          "digest",
          digest.total,
          digest.blockedCount,
          digest.counts.in_progress,
          digest.counts.ready,
          digest.counts.watch,
          digest.counts.needs_decision,
          digest.counts.done,
          digest.recommended?.code ?? "",
          digest.recommended?.updatedAt ?? "",
        ].join("|")
      : "";
    return {
      revision: fallbackRevision,
      activeTaskCount: digest?.total ?? 0,
      archivedCount: -1,
      projectCount: -1,
      maxActiveTaskUpdatedAt: "",
    };
  },

  async getAuthStatus(): Promise<AuthStatus> {
    return await request<AuthStatus>("/api/auth/status", {
      skipUnauthorized: true,
    });
  },

  async setupAuth(username: string, password: string): Promise<AuthStatus> {
    return await request<AuthStatus>("/api/auth/setup", {
      method: "POST",
      body: JSON.stringify({ username, password }),
      skipUnauthorized: true,
    });
  },

  async login(username: string, password: string): Promise<AuthStatus> {
    return await request<AuthStatus>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
      skipUnauthorized: true,
    });
  },

  async logout(): Promise<void> {
    await request<{ ok: boolean }>("/api/auth/logout", {
      method: "POST",
      skipUnauthorized: true,
    });
  },

  async changePassword(
    currentPassword: string,
    newPassword: string
  ): Promise<void> {
    await request<{ ok: boolean }>("/api/auth/password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  async getApiKeys(): Promise<ApiKeyItem[]> {
    const res = await request<{ keys: ApiKeyItem[] }>("/api/keys");
    return res.keys ?? [];
  },

  async createApiKey(
    name: string
  ): Promise<{ key: string; item: ApiKeyItem }> {
    return await request<{ key: string; item: ApiKeyItem }>("/api/keys", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
  },

  async deleteApiKey(id: string): Promise<void> {
    await request<{ ok: boolean }>(`/api/keys/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async getSettings(): Promise<AppSettings> {
    const res = await request<{ settings: AppSettings }>("/api/settings");
    return res.settings ?? { autoArchiveDays: 0 };
  },

  async updateSettings(settings: AppSettings): Promise<AppSettings> {
    const res = await request<{ settings: AppSettings }>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(settings),
    });
    return res.settings ?? settings;
  },

  async exportSnapshot(): Promise<void> {
    const data = await request<unknown>("/api/export");
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `well-laid-plans-snapshot-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  async importSnapshot(
    snapshot: Record<string, unknown>,
    mode: "merge" | "replace"
  ): Promise<{
    ok: boolean;
    counts: { projects: number; tasks: number; notes: number; views: number };
  }> {
    return await request<{
      ok: boolean;
      counts: { projects: number; tasks: number; notes: number; views: number };
    }>("/api/import", {
      method: "POST",
      body: JSON.stringify({ ...snapshot, mode }),
    });
  },
};
