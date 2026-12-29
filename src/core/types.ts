import { z } from "zod";

export const BUCKETS = [
  "in_progress",
  "ready",
  "watch",
  "needs_decision",
  "done",
] as const;
export type Bucket = (typeof BUCKETS)[number];
export const BucketSchema = z.enum(BUCKETS);

export const PRIORITIES = ["P0", "P1", "P2", "P3"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PrioritySchema = z.enum(PRIORITIES);

export const URGENCIES = ["urgent", "soon", "normal", "none"] as const;
export type Urgency = (typeof URGENCIES)[number];
export const UrgencySchema = z.enum(URGENCIES);

export const QUADRANTS = ["Q1", "Q2", "Q3", "Q4"] as const;
export type Quadrant = (typeof QUADRANTS)[number];
export const QuadrantSchema = z.enum(QUADRANTS);

export const TASK_TYPES = ["feature", "bug", "debt", "decision"] as const;
export type TaskType = (typeof TASK_TYPES)[number];
export const TaskTypeSchema = z.enum(TASK_TYPES);

export const VIEW_LAYOUTS = ["table", "board", "matrix", "timeline"] as const;
export type ViewLayout = (typeof VIEW_LAYOUTS)[number];

const ALLOWED_EXTERNAL_REF_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export const ExternalRefSchema = z.object({
  label: z.string().trim().min(1),
  url: z
    .string()
    .nullable()
    .optional()
    .transform((v) => (v ?? "").trim())
    .superRefine((val, ctx) => {
      if (!val) return;
      let parsed: URL;
      try {
        parsed = new URL(val);
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "External ref URL must be a valid URL",
        });
        return;
      }
      if (!ALLOWED_EXTERNAL_REF_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Disallowed URL protocol '${parsed.protocol}'`,
        });
      }
    }),
});
export type ExternalRef = z.infer<typeof ExternalRefSchema>;

export interface Project {
  id: string;
  name: string;
  prefix: string;
  color: string;
  nextSeq: number;
  activeTaskCount: number;
  taskCount: number;
  createdAt: string;
}

export type ArchivedMode = "exclude" | "only" | "include";

export interface AppSettings {
  autoArchiveDays: number;
}

export const UpdateSettingsSchema = z.object({
  autoArchiveDays: z.number().int().min(0).max(3650),
});
export type UpdateSettingsInput = z.infer<typeof UpdateSettingsSchema>;

export interface Task {
  id: string;
  code: string;
  projectId: string;
  title: string;
  bucket: Bucket;
  type: TaskType;
  priority: Priority;
  urgency: Urgency;
  quadrant: Quadrant;
  sortOrder: number;
  epic: string | null;
  tags: string[];
  dependsOn: string[];
  cancelledDeps: string[];
  externalRefs: ExternalRef[];
  nextAction: string;
  detailMd: string;
  isBlocked: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  archivedAt: string | null;
}

export type TaskSummary = Omit<Task, "detailMd">;

export interface TaskNote {
  id: string;
  taskCode: string;
  content: string;
  createdAt: string;
}

export type TaskWithNotes = Task & { notes: TaskNote[] };

export interface TaskBatchItem {
  task: Task;
  notes: TaskNote[];
}

export interface TaskBatchResult {
  items: TaskBatchItem[];
  notFound: string[];
}

export const MAX_BATCH_TASK_CODES = 100;

export const BatchGetTasksSchema = z.object({
  codes: z.array(z.string().trim().min(1)).min(1).max(MAX_BATCH_TASK_CODES),
});

export interface SavedViewFilters {
  projectId?: string[];
  bucket?: Bucket[];
  tags?: string[];
  type?: TaskType[];
  quadrant?: Quadrant[];
  priority?: Priority[];
  urgency?: Urgency[];
  epic?: string[];
  unblockedOnly?: boolean;
  q?: string;
}

export interface SavedView {
  id: string;
  name: string;
  icon: string;
  filters: SavedViewFilters;
  layout: string;
  createdAt: string;
}

export interface EpicSummary {
  name: string;
  total: number;
  done: number;
}

export interface Digest {
  total: number;
  counts: Record<Bucket, number>;
  quadrants: Record<Quadrant, number>;
  recommended: TaskSummary | null;
  blockedCount: number;
  updatedAt: string;
}

export interface WorkspaceProbe {
  revision: string;
  activeTaskCount: number;
  archivedCount: number;
  projectCount: number;
  maxActiveTaskUpdatedAt: string;
  activeUpdatedChecksum: string;
}

export interface TaskFilter {
  codes?: string[];
  projectId?: string[];
  bucket?: Bucket[];
  tags?: string[];
  type?: TaskType[];
  quadrant?: Quadrant[];
  priority?: Priority[];
  urgency?: Urgency[];
  epic?: string[];
  unblockedOnly?: boolean;
  archived?: ArchivedMode;
  updatedSince?: string;
  q?: string;
}

export const CreateProjectSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-_]*$/i, "Project id must be alphanumeric with - or _")
    .optional(),
  name: z.string().trim().min(1).max(80),
  prefix: z
    .string()
    .trim()
    .max(12)
    .optional()
    .transform((s) => {
      const trimmed = s?.trim() ?? "";
      return trimmed ? trimmed.toUpperCase() : undefined;
    }),
  color: z.string().trim().min(1).max(32).default("#2563eb"),
});
export type CreateProjectInput = z.infer<typeof CreateProjectSchema>;

export const CreateTaskSchema = z.object({
  projectId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).max(300),
  bucket: BucketSchema.default("ready"),
  type: TaskTypeSchema.default("feature"),
  priority: PrioritySchema.default("P2"),
  urgency: UrgencySchema.default("normal"),
  sortOrder: z.number().int().default(0),
  epic: z.string().trim().min(1).nullable().optional(),
  tags: z.array(z.string().trim().min(1)).default([]),
  dependsOn: z.array(z.string().trim().min(1)).default([]),
  externalRefs: z.array(ExternalRefSchema).default([]),
  nextAction: z
    .string()
    .nullable()
    .optional()
    .transform((v) => v ?? ""),
  detailMd: z
    .string()
    .nullable()
    .optional()
    .transform((v) => v ?? ""),
});
export type CreateTaskInput = z.infer<typeof CreateTaskSchema>;

const PatchStrings = z.array(z.string().trim().min(1)).optional();

export const IncrementalTaskSchema = z.object({
  addTags: PatchStrings,
  removeTags: PatchStrings,
  addDependsOn: PatchStrings,
  removeDependsOn: PatchStrings,
  addExternalRefs: z.array(ExternalRefSchema).optional(),
  removeExternalRefs: PatchStrings,
});
export type IncrementalTaskInput = z.infer<typeof IncrementalTaskSchema>;

export const TaskEditSchema = z.object({
  ...IncrementalTaskSchema.shape,
  projectId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).max(300).optional(),
  bucket: BucketSchema.optional(),
  type: TaskTypeSchema.optional(),
  priority: PrioritySchema.optional(),
  urgency: UrgencySchema.optional(),
  sortOrder: z.number().int().optional(),
  epic: z.string().trim().min(1).nullable().optional(),
  tags: PatchStrings,
  dependsOn: PatchStrings,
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
  note: z.string().trim().min(1).optional(),
  expectedUpdatedAt: z.string().trim().min(1).optional(),
});

export function validateTaskListPatch(
  patch: z.infer<typeof TaskEditSchema>,
  ctx: z.RefinementCtx,
): void {
  for (const [field, add, remove] of [
    ["tags", "addTags", "removeTags"],
    ["dependsOn", "addDependsOn", "removeDependsOn"],
    ["externalRefs", "addExternalRefs", "removeExternalRefs"],
  ] as const) {
    if (patch[field] !== undefined && (patch[add] !== undefined || patch[remove] !== undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: `${field} cannot be combined with ${add} or ${remove}`,
      });
    }
  }
}

export const UpdateTaskSchema = TaskEditSchema.extend({
  archived: z.boolean().optional(),
}).superRefine(validateTaskListPatch);
export type UpdateTaskInput = z.infer<typeof UpdateTaskSchema>;

export const CreateNoteSchema = z.object({
  content: z.string().trim().min(1),
});

export const CreateViewSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(80),
  icon: z.string().trim().min(1).max(40).default("layers"),
  filters: z.record(z.unknown()).default({}),
  layout: z.string().trim().min(1).max(32).default("table"),
});
export type CreateViewInput = z.infer<typeof CreateViewSchema>;

export interface ExportSnapshot {
  version: 1;
  exportedAt: string;
  projects: Project[];
  tasks: Task[];
  notes: TaskNote[];
  views: SavedView[];
  settings: AppSettings;
}

export const MAX_IMPORT_PROJECTS = 200;
export const MAX_IMPORT_TASKS = 5000;
export const MAX_IMPORT_NOTES = 20_000;
export const MAX_IMPORT_VIEWS = 200;

export const ImportSnapshotSchema = z.object({
  version: z.literal(1).default(1),
  mode: z.enum(["replace", "merge"]).optional(),
  exportedAt: z.string().optional(),
  projects: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        name: z.string().trim().min(1),
        prefix: z.string().trim().min(1),
        color: z.string().trim().default("#2563eb"),
        nextSeq: z.number().int().min(1).default(1),
        createdAt: z.string().optional(),
      }),
    )
    .max(MAX_IMPORT_PROJECTS, `Cannot import more than ${MAX_IMPORT_PROJECTS} projects`)
    .default([]),
  tasks: z
    .array(
      z.object({
        id: z.string().trim().min(1).optional(),
        code: z.string().trim().min(1),
        projectId: z.string().trim().min(1),
        title: z.string().trim().min(1),
        bucket: BucketSchema.default("ready"),
        type: TaskTypeSchema.default("feature"),
        priority: PrioritySchema.default("P2"),
        urgency: UrgencySchema.default("normal"),
        sortOrder: z.number().int().default(0),
        epic: z.string().nullable().optional(),
        tags: z.array(z.string()).default([]),
        dependsOn: z.array(z.string()).default([]),
        externalRefs: z.array(ExternalRefSchema).default([]),
        nextAction: z
          .string()
          .nullable()
          .optional()
          .transform((v) => v ?? ""),
        detailMd: z
          .string()
          .nullable()
          .optional()
          .transform((v) => v ?? ""),
        createdAt: z.string().optional(),
        updatedAt: z.string().optional(),
        completedAt: z.string().nullable().optional(),
        archivedAt: z.string().nullable().optional(),
      }),
    )
    .max(MAX_IMPORT_TASKS, `Cannot import more than ${MAX_IMPORT_TASKS} tasks`)
    .default([]),
  notes: z
    .array(
      z.object({
        id: z.string().trim().min(1).optional(),
        taskCode: z.string().trim().min(1),
        content: z.string().trim().min(1),
        createdAt: z.string().optional(),
      }),
    )
    .max(MAX_IMPORT_NOTES, `Cannot import more than ${MAX_IMPORT_NOTES} notes`)
    .default([]),
  views: z
    .array(
      z.object({
        id: z.string().trim().min(1).optional(),
        name: z.string().trim().min(1),
        icon: z.string().trim().default("layers"),
        filters: z.record(z.unknown()).default({}),
        layout: z.string().trim().default("table"),
        createdAt: z.string().optional(),
      }),
    )
    .max(MAX_IMPORT_VIEWS, `Cannot import more than ${MAX_IMPORT_VIEWS} views`)
    .default([]),
  settings: z
    .object({
      autoArchiveDays: z.number().int().min(0).max(3650).default(0),
    })
    .optional(),
});
export type ImportSnapshotInput = z.infer<typeof ImportSnapshotSchema>;
