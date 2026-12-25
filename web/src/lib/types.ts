export type Bucket =
  | "in_progress"
  | "ready"
  | "watch"
  | "needs_decision"
  | "done";

export type Priority = "P0" | "P1" | "P2" | "P3";

export type Urgency = "urgent" | "soon" | "normal" | "none";

export type Quadrant = "Q1" | "Q2" | "Q3" | "Q4";

export type TaskType = "feature" | "bug" | "debt" | "decision";

export type ViewMode = "matrix" | "table";

export interface Project {
  id: string;
  name: string;
  color?: string;
  prefix?: string;
  createdAt?: string;
  taskCount?: number;
  activeTaskCount?: number;
}

export interface ExternalRef {
  label: string;
  url?: string;
  type?: string;
}

export interface Task {
  id?: string;
  code: string;
  projectId: string;
  title: string;
  detailMd?: string | null;
  description?: string | null;
  bucket: Bucket;
  priority: Priority;
  urgency: Urgency;
  quadrant?: Quadrant;
  type: TaskType;
  tags: string[];
  epic?: string | null;
  nextAction?: string | null;
  dependsOn: string[];
  externalRefs: ExternalRef[];
  isBlocked?: boolean;
  cancelledDeps?: string[];
  archivedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  sortOrder?: number;
}

export interface TaskNote {
  id: string;
  taskCode?: string;
  content: string;
  createdAt: string;
}

export interface EpicInfo {
  name: string;
  total: number;
  done: number;
}

export interface Digest {
  total: number;
  counts: Record<Bucket, number>;
  quadrants: Record<Quadrant, number>;
  recommended: Task | null;
  blockedCount: number;
  updatedAt: string;
}

export interface FilterState {
  projectId?: string;
  bucket?: Bucket;
  tags: string[];
  type?: TaskType;
  quadrant?: Quadrant;
  priority?: Priority;
  urgency?: Urgency;
  epic?: string;
  q?: string;
  unblockedOnly?: boolean;
  archived?: "exclude" | "only" | "include";
}

export interface SavedViewPayload {
  projectId?: string;
  bucket?: Bucket;
  tag?: string;
  tags?: string[];
  type?: TaskType;
  quadrant?: Quadrant;
  priority?: Priority;
  urgency?: Urgency;
  epic?: string;
  q?: string;
  unblockedOnly?: boolean;
  archived?: "exclude" | "only" | "include";
}

export interface SavedView {
  id: string;
  name: string;
  viewMode?: ViewMode;
  layout?: ViewMode;
  filters?: SavedViewPayload;
  filter?: SavedViewPayload;
  createdAt?: string;
}

export interface TasksResponse {
  tasks: Task[];
  total?: number;
  hasMore?: boolean;
  tags: Array<string | { name: string; count: number }>;
  epics: Array<string | EpicInfo>;
}

export interface CreateTaskInput {
  projectId: string;
  title: string;
  type?: TaskType;
  bucket?: Bucket;
  priority?: Priority;
  urgency?: Urgency;
  tags?: string[];
  epic?: string | null;
  nextAction?: string;
  detailMd?: string;
  description?: string | null;
  dependsOn?: string[];
  externalRefs?: ExternalRef[];
}

export interface UpdateTaskInput {
  projectId?: string;
  title?: string;
  type?: TaskType;
  bucket?: Bucket;
  priority?: Priority;
  urgency?: Urgency;
  tags?: string[];
  epic?: string | null;
  nextAction?: string;
  detailMd?: string;
  description?: string | null;
  dependsOn?: string[];
  externalRefs?: ExternalRef[];
  sortOrder?: number;
  archived?: boolean;
}

export interface AppSettings {
  autoArchiveDays: number;
}

export interface AuthStatus {
  setupRequired: boolean;
  authenticated: boolean;
  authDisabled: boolean;
  username?: string;
  authMethod?: string;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
  lastUsedAt?: string | null;
  createdAt: string;
}
