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

export type StorageDriver = "r2" | "s3" | "webdav" | "local";
export type StorageDriverMode = "auto" | StorageDriver;

export interface StorageStatus {
  enabled: boolean;
  driver: StorageDriver | null;
  maxBytes: number;
}

export interface SanitizedStorageConfig {
  driver: StorageDriverMode;
  effectiveDriver: StorageDriver | null;
  enabled: boolean;
  managedByEnv: boolean;
  availableBuiltins: StorageDriver[];
  maxBytes: number;
  s3: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    hasSecretAccessKey: boolean;
    prefix: string;
    forcePathStyle: boolean;
  } | null;
  webdav: {
    url: string;
    username: string;
    hasPassword: boolean;
    basePath: string;
  } | null;
}

export interface StorageConfigInput {
  driver: StorageDriverMode;
  s3?: Omit<NonNullable<SanitizedStorageConfig["s3"]>, "hasSecretAccessKey"> & {
    secretAccessKey?: string;
    clearSecret?: boolean;
  };
  webdav?: Omit<NonNullable<SanitizedStorageConfig["webdav"]>, "hasPassword"> & {
    password?: string;
    clearPassword?: boolean;
  };
}

export interface TaskAttachment {
  id: string;
  taskCode: string;
  filename: string;
  contentType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  sizeBytes: number;
  storageDriver: StorageDriver;
  url: string;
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

export interface WorkspaceProbe {
  revision: string;
  activeTaskCount: number;
  archivedCount: number;
  projectCount: number;
  maxActiveTaskUpdatedAt: string;
  activeUpdatedChecksum?: string;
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
  expectedUpdatedAt?: string;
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
