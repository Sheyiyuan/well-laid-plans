import { z } from "zod";
import { toTaskSummary } from "./core/logic.js";
import { SlateError, type SlateService } from "./core/service.js";
import {
  BUCKETS,
  BucketSchema,
  CreateProjectSchema,
  ExternalRefSchema,
  PRIORITIES,
  PrioritySchema,
  QUADRANTS,
  QuadrantSchema,
  TASK_TYPES,
  TaskTypeSchema,
  URGENCIES,
  UrgencySchema,
  type ArchivedMode,
  type Bucket,
  type Priority,
  type Quadrant,
  type Task,
  type TaskFilter,
  type TaskType,
  type Urgency,
} from "./core/types.js";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const MAX_JSONRPC_BATCH_SIZE = 50;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
}

const StringOrArray = z.union([z.string(), z.array(z.string())]).transform((v) =>
  Array.isArray(v)
    ? v.map((s) => s.trim()).filter(Boolean)
    : v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
);

const ArchivedModeSchema = z.enum(["exclude", "only", "include"]);

const GetDigestArgs = z.object({
  projectId: StringOrArray.optional(),
  tags: StringOrArray.optional(),
  type: z.union([TaskTypeSchema, z.array(TaskTypeSchema)]).optional(),
  epic: StringOrArray.optional(),
  q: z.string().optional(),
});

const QueryTasksArgs = z.object({
  projectId: StringOrArray.optional(),
  bucket: z.union([BucketSchema, z.array(BucketSchema)]).optional(),
  tags: StringOrArray.optional(),
  type: z.union([TaskTypeSchema, z.array(TaskTypeSchema)]).optional(),
  quadrant: z.union([QuadrantSchema, z.array(QuadrantSchema)]).optional(),
  priority: z.union([PrioritySchema, z.array(PrioritySchema)]).optional(),
  urgency: z.union([UrgencySchema, z.array(UrgencySchema)]).optional(),
  epic: StringOrArray.optional(),
  unblockedOnly: z.boolean().optional(),
  archived: ArchivedModeSchema.optional(),
  includeArchived: z.boolean().optional(),
  updatedSince: z
    .string()
    .trim()
    .min(1)
    .refine((v) => Number.isFinite(Date.parse(v)), {
      message: "updatedSince must be a valid ISO-8601 timestamp",
    })
    .optional(),
  q: z.string().optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
});

const GetTaskArgs = z.object({
  code: z.string().trim().min(1),
});

const UpsertTaskArgs = z
  .object({
    code: z.string().trim().min(1).optional(),
    projectId: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1).max(300).optional(),
    bucket: BucketSchema.optional(),
    type: TaskTypeSchema.optional(),
    priority: PrioritySchema.optional(),
    urgency: UrgencySchema.optional(),
    epic: z.string().trim().min(1).nullable().optional(),
    tags: z.array(z.string().trim().min(1)).optional(),
    dependsOn: z.array(z.string().trim().min(1)).optional(),
    externalRefs: z.array(ExternalRefSchema).optional(),
    nextAction: z
      .string()
      .nullable()
      .optional()
      .transform((v) => (v === null ? "" : v)),
    detailMd: z
      .string()
      .nullable()
      .optional()
      .transform((v) => (v === null ? "" : v)),
    sortOrder: z.number().int().optional(),
    expectedUpdatedAt: z.string().trim().min(1).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.code && !data.title) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["title"],
        message: "title is required when creating a new task",
      });
    }
  });

const MoveTaskArgs = z.object({
  code: z.string().trim().min(1),
  bucket: BucketSchema,
  nextAction: z.string().optional(),
  note: z.string().optional(),
  expectedUpdatedAt: z.string().trim().min(1).optional(),
});

const AppendNoteArgs = z.object({
  code: z.string().trim().min(1),
  content: z.string().trim().min(1),
});

const ArchiveTaskArgs = z.object({
  code: z.string().trim().min(1),
  archived: z.boolean().optional(),
});

function toArray<T>(val: T | T[] | undefined): T[] | undefined {
  if (val === undefined) return undefined;
  return Array.isArray(val) ? val : [val];
}

const BUCKET_DOC =
  "Workflow status: in_progress (进行中, actively being worked on), ready (就绪, can start now), watch (阻塞, waiting on another task or an external blocker listed in dependsOn), needs_decision (待决策, needs a product/owner decision), done (已完成).";
const PRIORITY_DOC =
  "Importance: P0 (highest) to P3 (lowest). P0/P1 count as important in the quadrant matrix.";
const URGENCY_DOC =
  "Time sensitivity: urgent, soon, normal, none. urgent/soon count as urgent in the quadrant matrix.";
const DEPENDS_DOC =
  "Dependencies. Each item is either another task code (e.g. T-017; resolved when that task is done) or free text describing an external blocker (e.g. '等产品定稿'; blocks until removed). A dependency on a task archived without completion is reported in cancelledDeps and no longer blocks.";

const SERVER_INSTRUCTIONS = [
  "Well-Laid Plans (计划妥当) is a personal requirement and roadmap board.",
  "Call list_projects first to learn project IDs (or create_project to add one), then get_digest for a quick overview and query_tasks for paginated compact lists; use get_task only when full detail is needed.",
  "Quadrants: Q1 important+urgent, Q2 important+not urgent, Q3 not important+urgent, Q4 neither.",
  BUCKET_DOC,
  "Archive is separate from status: archive_task hides a task from all views; archiving an unfinished task means it was cancelled. Archived tasks are excluded from queries unless archived is set to 'only' or 'include' (or legacy includeArchived is true).",
  "There is no delete tool; permanent deletion is only done by a human in the web UI.",
].join(" ");

const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "list_projects",
    description:
      "List all projects with id, name, code prefix, color, activeTaskCount (unarchived), and taskCount (including archived). Use the id as projectId in other tools.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "create_project",
    description:
      "Create a new project. If prefix is omitted, it is automatically derived from the first 3 ASCII letters of name (fallback 'PRJ') and disambiguated if needed.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Optional custom project ID (alphanumeric with - or _).",
        },
        name: { type: "string", description: "Project display name." },
        prefix: {
          type: "string",
          description: "Optional unique task code prefix (e.g. EC). Auto-derived if omitted.",
        },
        color: {
          type: "string",
          description: "Optional color hex string (default #2563eb).",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "get_digest",
    description:
      "Get task digest summary including bucket counts, active quadrant counts, blocked count, and the top recommended ready task summary. Excludes archived tasks.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: {
          oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
          description: "Optional project ID or list of project IDs.",
        },
        tags: {
          oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
          description: "Optional tag or list of tags to filter by (AND intersection).",
        },
        type: {
          oneOf: [
            { type: "string", enum: [...TASK_TYPES] },
            { type: "array", items: { type: "string", enum: [...TASK_TYPES] } },
          ],
          description: "Optional task type or list of task types.",
        },
        epic: {
          oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
          description: "Optional epic name or list of epic names.",
        },
        q: {
          type: "string",
          description: "Optional full-text search keyword.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "query_tasks",
    description:
      "Query tasks with filters and return a paginated compact list (omitting detailMd, including total and hasMore) sorted by urgency, priority, sortOrder, and createdAt. Excludes archived tasks by default.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: {
          oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
        },
        bucket: {
          oneOf: [
            { type: "string", enum: [...BUCKETS] },
            { type: "array", items: { type: "string", enum: [...BUCKETS] } },
          ],
          description: BUCKET_DOC,
        },
        tags: {
          oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
          description: "Tag or list of tags to filter by (AND intersection).",
        },
        type: {
          oneOf: [
            { type: "string", enum: [...TASK_TYPES] },
            { type: "array", items: { type: "string", enum: [...TASK_TYPES] } },
          ],
        },
        quadrant: {
          oneOf: [
            { type: "string", enum: [...QUADRANTS] },
            { type: "array", items: { type: "string", enum: [...QUADRANTS] } },
          ],
        },
        priority: {
          oneOf: [
            { type: "string", enum: [...PRIORITIES] },
            { type: "array", items: { type: "string", enum: [...PRIORITIES] } },
          ],
        },
        urgency: {
          oneOf: [
            { type: "string", enum: [...URGENCIES] },
            { type: "array", items: { type: "string", enum: [...URGENCIES] } },
          ],
        },
        epic: {
          oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
        },
        unblockedOnly: { type: "boolean" },
        archived: {
          type: "string",
          enum: ["exclude", "only", "include"],
          description: "Archive filter mode: exclude (default), only, or include.",
        },
        includeArchived: {
          type: "boolean",
          description: "Legacy alias: include archived tasks when true (prefer archived).",
        },
        updatedSince: {
          type: "string",
          description: "Only include tasks updated at or after this ISO-8601 timestamp.",
        },
        q: { type: "string", description: "Full-text search keyword." },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum tasks to return (default 50, max 200).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Number of matched tasks to skip for pagination (default 0).",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_task",
    description: "Get full task details including detailMd and all notes by task code.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Task code such as APP-001." },
      },
      required: ["code"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "upsert_task",
    description:
      "Create a new task (omit code; title required) or update an existing task (provide code; title optional).",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Existing task code to update." },
        projectId: {
          type: "string",
          description: "Project ID from list_projects. Optional when updating.",
        },
        title: {
          type: "string",
          description: "Task title. Required when creating; optional when updating by code.",
        },
        bucket: { type: "string", enum: [...BUCKETS], description: BUCKET_DOC },
        type: { type: "string", enum: [...TASK_TYPES] },
        priority: { type: "string", enum: [...PRIORITIES], description: PRIORITY_DOC },
        urgency: { type: "string", enum: [...URGENCIES], description: URGENCY_DOC },
        epic: { type: ["string", "null"] },
        tags: { type: "array", items: { type: "string" } },
        dependsOn: {
          type: "array",
          items: { type: "string" },
          description: DEPENDS_DOC,
        },
        externalRefs: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              url: { type: ["string", "null"] },
            },
            required: ["label"],
          },
        },
        nextAction: { type: ["string", "null"] },
        detailMd: { type: ["string", "null"] },
        sortOrder: { type: "integer" },
        expectedUpdatedAt: {
          type: "string",
          description:
            "Optional optimistic concurrency guard (task.updatedAt from get_task/query_tasks). When updating by code, fails with CONFLICT_STALE_TASK if modified concurrently.",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "move_task",
    description:
      "Move a task to another bucket, optionally updating nextAction and appending a note.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string" },
        bucket: { type: "string", enum: [...BUCKETS], description: BUCKET_DOC },
        nextAction: { type: "string" },
        note: { type: "string" },
        expectedUpdatedAt: {
          type: "string",
          description:
            "Optional optimistic concurrency guard (task.updatedAt from get_task/query_tasks). Fails with CONFLICT_STALE_TASK if modified concurrently.",
        },
      },
      required: ["code", "bucket"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "append_note",
    description: "Append a timestamped note to an existing task.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string" },
        content: { type: "string" },
      },
      required: ["code", "content"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "archive_task",
    description:
      "Archive or restore a task (archived defaults to true). Archiving an incomplete task means cancelling it (未完成就归档表示不做了). Set archived=false to restore.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Task code such as APP-001." },
        archived: {
          type: "boolean",
          description: "True to archive (default), false to restore.",
        },
      },
      required: ["code"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  };
}

function toolResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: "text",
        text: typeof payload === "string" ? payload : JSON.stringify(payload),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

async function callTool(
  service: SlateService,
  name: string,
  rawArgs: unknown,
): Promise<ReturnType<typeof toolResult>> {
  const argsObj = rawArgs ?? {};
  try {
    switch (name) {
      case "list_projects": {
        const projectList = await service.listProjects();
        return toolResult({
          projects: projectList.map((p) => ({
            id: p.id,
            name: p.name,
            prefix: p.prefix,
            color: p.color,
            activeTaskCount: p.activeTaskCount,
            taskCount: p.taskCount,
          })),
        });
      }
      case "create_project": {
        const args = CreateProjectSchema.parse(argsObj);
        const project = await service.createProject(args);
        return toolResult({ project });
      }
      case "get_digest": {
        const args = GetDigestArgs.parse(argsObj);
        const digest = await service.getDigest({
          projectId: args.projectId,
          tags: args.tags,
          type: toArray<TaskType>(args.type),
          epic: args.epic,
          q: args.q,
        });
        return toolResult({ digest });
      }
      case "query_tasks": {
        const args = QueryTasksArgs.parse(argsObj);
        const archivedMode: ArchivedMode =
          args.archived ?? (args.includeArchived ? "include" : "exclude");
        const filter: TaskFilter = {
          projectId: args.projectId,
          bucket: toArray<Bucket>(args.bucket),
          tags: args.tags,
          type: toArray<TaskType>(args.type),
          quadrant: toArray<Quadrant>(args.quadrant),
          priority: toArray<Priority>(args.priority),
          urgency: toArray<Urgency>(args.urgency),
          epic: args.epic,
          unblockedOnly: args.unblockedOnly,
          archived: archivedMode,
          updatedSince: args.updatedSince,
          q: args.q,
        };
        const limit = args.limit ?? 50;
        const offset = args.offset ?? 0;
        const result = await service.listTasks(filter, {
          compact: true,
          limit,
          offset,
        });
        return toolResult({
          tasks: result.tasks,
          total: result.total,
          hasMore: result.hasMore,
          limit,
          offset,
          tags: result.tags,
          epics: result.epics,
        });
      }
      case "get_task": {
        const args = GetTaskArgs.parse(argsObj);
        const found = await service.getTask(args.code);
        if (!found) {
          return toolResult({ error: `Task '${args.code}' not found` }, true);
        }
        return toolResult(found);
      }
      case "upsert_task": {
        const args = UpsertTaskArgs.parse(argsObj);
        if (args.code) {
          const task = await service.updateTask(args.code, {
            projectId: args.projectId,
            title: args.title,
            bucket: args.bucket,
            type: args.type,
            priority: args.priority,
            urgency: args.urgency,
            epic: args.epic,
            tags: args.tags,
            dependsOn: args.dependsOn,
            externalRefs: args.externalRefs,
            nextAction: args.nextAction,
            detailMd: args.detailMd,
            sortOrder: args.sortOrder,
            expectedUpdatedAt: args.expectedUpdatedAt,
          });
          return toolResult({ task, created: false });
        }
        const task = await service.createTask({
          projectId: args.projectId,
          title: args.title!,
          bucket: args.bucket ?? "ready",
          type: args.type ?? "feature",
          priority: args.priority ?? "P2",
          urgency: args.urgency ?? "normal",
          sortOrder: args.sortOrder ?? 0,
          epic: args.epic ?? null,
          tags: args.tags ?? [],
          dependsOn: args.dependsOn ?? [],
          externalRefs: args.externalRefs ?? [],
          nextAction: args.nextAction ?? "",
          detailMd: args.detailMd ?? "",
        });
        return toolResult({ task, created: true });
      }
      case "move_task": {
        const args = MoveTaskArgs.parse(argsObj);
        const moved = await service.moveTask(
          args.code,
          args.bucket,
          args.nextAction,
          args.note,
          args.expectedUpdatedAt,
        );
        return toolResult(moved);
      }
      case "append_note": {
        const args = AppendNoteArgs.parse(argsObj);
        const note = await service.addNote(args.code, args.content);
        return toolResult({ note, taskUpdatedAt: note.createdAt });
      }
      case "archive_task": {
        const args = ArchiveTaskArgs.parse(argsObj);
        const task = await service.archiveTask(args.code, args.archived ?? true);
        return toolResult({ task });
      }
      default:
        return toolResult({ error: `Unknown tool: ${name}` }, true);
    }
  } catch (err) {
    if (err instanceof z.ZodError) {
      return toolResult(
        { error: "Invalid tool arguments", issues: err.issues },
        true,
      );
    }
    if (err instanceof SlateError) {
      if (err.status === 409 && err.code === "CONFLICT_STALE_TASK") {
        const currentTask = err.details?.currentTask as Task | undefined;
        return toolResult(
          {
            error: err.message,
            code: err.code,
            ...(currentTask ? { currentTask: toTaskSummary(currentTask) } : {}),
          },
          true,
        );
      }
      return toolResult(
        {
          error: err.message,
          ...(err.code ? { code: err.code } : {}),
        },
        true,
      );
    }
    console.error("[well-laid-plans] mcp tool error:", err);
    return toolResult({ error: "Internal Server Error" }, true);
  }
}

function isValidJsonRpcId(id: unknown): id is string | number | null {
  return (
    id === null ||
    typeof id === "string" ||
    (typeof id === "number" && Number.isFinite(id))
  );
}

async function processJsonRpcMessage(
  msg: unknown,
  service: SlateService,
): Promise<JsonRpcResponse | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    return jsonRpcError(null, -32600, "Invalid Request");
  }

  const req = msg as Partial<JsonRpcRequest>;
  const hasId = "id" in req && req.id !== undefined;
  if (hasId && !isValidJsonRpcId(req.id)) {
    return jsonRpcError(null, -32600, "Invalid Request");
  }
  const id: string | number | null = hasId ? (req.id as string | number | null) : null;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string" || req.method.length === 0) {
    return jsonRpcError(id, -32600, "Invalid Request");
  }

  const isNotification = !hasId;

  switch (req.method) {
    case "initialize": {
      if (isNotification) {
        return null;
      }
      const requested =
        typeof req.params?.protocolVersion === "string"
          ? req.params.protocolVersion
          : DEFAULT_PROTOCOL_VERSION;
      const protocolVersion = (
        SUPPORTED_PROTOCOL_VERSIONS as readonly string[]
      ).includes(requested)
        ? requested
        : DEFAULT_PROTOCOL_VERSION;

      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: "well-laid-plans",
            version: "0.1.0",
          },
          instructions: SERVER_INSTRUCTIONS,
        },
      };
    }

    case "notifications/initialized":
    case "notifications/cancelled": {
      return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
    }

    case "ping": {
      return isNotification ? null : { jsonrpc: "2.0", id, result: {} };
    }

    case "tools/list": {
      if (isNotification) {
        return null;
      }
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: MCP_TOOLS,
        },
      };
    }

    case "tools/call": {
      const toolName = req.params?.name;
      if (typeof toolName !== "string" || !toolName) {
        return isNotification
          ? null
          : jsonRpcError(id, -32602, "Missing required parameter: name");
      }
      const result = await callTool(service, toolName, req.params?.arguments);
      if (isNotification) {
        return null;
      }
      return {
        jsonrpc: "2.0",
        id,
        result,
      };
    }

    default: {
      if (isNotification) {
        return null;
      }
      return jsonRpcError(id, -32601, `Method not found: ${req.method}`);
    }
  }
}

export async function handleMcpPost(
  request: Request,
  service: SlateService,
): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json(jsonRpcError(null, -32700, "Parse error"), {
      status: 400,
    });
  }

  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return Response.json(jsonRpcError(null, -32600, "Invalid Request"), {
        status: 400,
      });
    }
    if (payload.length > MAX_JSONRPC_BATCH_SIZE) {
      return Response.json(
        jsonRpcError(
          null,
          -32600,
          `Batch size exceeds maximum of ${MAX_JSONRPC_BATCH_SIZE}`,
        ),
        { status: 400 },
      );
    }
    const responses: JsonRpcResponse[] = [];
    for (const item of payload) {
      const res = await processJsonRpcMessage(item, service);
      if (res) responses.push(res);
    }
    if (responses.length === 0) {
      return new Response(null, { status: 202 });
    }
    return Response.json(responses, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const response = await processJsonRpcMessage(payload, service);
  if (!response) {
    return new Response(null, { status: 202 });
  }
  return Response.json(response, {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
