import type {
  ApiKeyItem,
  AppSettings,
  AuthStatus,
  CreateTaskInput,
  Digest,
  ExternalRef,
  FilterState,
  Project,
  SavedView,
  SavedViewPayload,
  Task,
  TaskNote,
  TasksResponse,
  UpdateTaskInput,
  ViewMode,
} from "./types";

type UnauthorizedListener = () => void;
let unauthorizedListener: UnauthorizedListener | null = null;

export function setUnauthorizedListener(listener: UnauthorizedListener | null) {
  unauthorizedListener = listener;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

export function isUnauthorizedError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

export function getErrorMessage(err: unknown, fallback = "操作失败"): string {
  if (err instanceof ApiError && err.message) {
    return err.message;
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
}

async function request<T>(
  path: string,
  init?: RequestInit & { skipUnauthorized?: boolean }
): Promise<T> {
  const { skipUnauthorized, ...fetchInit } = init ?? {};
  const headers = new Headers(fetchInit.headers);
  if (!headers.has("Content-Type") && fetchInit.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, {
    ...fetchInit,
    credentials: "same-origin",
    headers,
  });

  if (res.status === 401) {
    let msg = "Unauthorized";
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      if (data.error || data.message) {
        msg = data.error ?? data.message ?? msg;
      }
    } catch {
      // ignore non-JSON
    }
    if (!skipUnauthorized) {
      unauthorizedListener?.();
    }
    throw new ApiError(401, msg);
  }

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      if (data.error || data.message) {
        msg = data.error ?? data.message ?? msg;
      }
    } catch {
      // ignore non-JSON error
    }
    throw new ApiError(res.status, msg);
  }

  if (res.status === 204) {
    return {} as T;
  }

  return (await res.json()) as T;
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

export const api = {
  async getProjects(): Promise<Project[]> {
    const res = await request<{ projects: Project[] }>("/api/projects");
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
    opts?: { compact?: boolean; limit?: number; offset?: number; signal?: AbortSignal }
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

  async getTaskDetail(
    code: string
  ): Promise<{ task: Task; notes: TaskNote[] }> {
    const res = await request<{ task: Task; notes: TaskNote[] }>(
      `/api/tasks/${encodeURIComponent(code)}`
    );
    return {
      task: normalizeTask(res.task),
      notes: res.notes ?? [],
    };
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

  async addTaskNote(code: string, content: string): Promise<TaskNote> {
    const res = await request<{ note: TaskNote }>(
      `/api/tasks/${encodeURIComponent(code)}/notes`,
      {
        method: "POST",
        body: JSON.stringify({ content }),
      }
    );
    return res.note;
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

  async getViews(): Promise<SavedView[]> {
    const res = await request<{ views: SavedView[] }>("/api/views");
    return res.views ?? [];
  },

  async createView(input: {
    name: string;
    viewMode: ViewMode;
    filters: SavedViewPayload;
  }): Promise<SavedView> {
    const res = await request<{ view: SavedView }>("/api/views", {
      method: "POST",
      body: JSON.stringify({
        name: input.name,
        viewMode: input.viewMode,
        layout: input.viewMode,
        filters: input.filters,
        filter: input.filters,
      }),
    });
    return res.view;
  },

  async deleteView(id: string): Promise<void> {
    await request<{ ok: boolean }>(`/api/views/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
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
