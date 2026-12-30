import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import type { AttachmentMimeType, StorageDriver } from "../core/types.js";

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    color: text("color").notNull(),
    nextSeq: integer("next_seq").notNull().default(1),
    createdAt: text("created_at").notNull(),
  },
  (table) => [uniqueIndex("idx_projects_prefix").on(table.prefix)],
);

export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull().unique(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    bucket: text("bucket").notNull(),
    type: text("type").notNull(),
    priority: text("priority").notNull(),
    urgency: text("urgency").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    epic: text("epic"),
    tagsJson: text("tags_json").notNull().default("[]"),
    dependsOnJson: text("depends_on_json").notNull().default("[]"),
    externalRefsJson: text("external_refs_json").notNull().default("[]"),
    nextAction: text("next_action").notNull().default(""),
    detailMd: text("detail_md").notNull().default(""),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    completedAt: text("completed_at"),
    archivedAt: text("archived_at"),
  },
  (table) => [
    index("idx_tasks_project_id").on(table.projectId),
    index("idx_tasks_bucket").on(table.bucket),
    index("idx_tasks_archived_at").on(table.archivedAt),
  ],
);

export const taskNotes = sqliteTable(
  "task_notes",
  {
    id: text("id").primaryKey(),
    taskCode: text("task_code").notNull(),
    content: text("content").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_task_notes_task_code").on(table.taskCode)],
);

export const taskAttachments = sqliteTable(
  "task_attachments",
  {
    id: text("id").primaryKey().notNull(),
    taskCode: text("task_code").notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").$type<AttachmentMimeType>().notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    storageDriver: text("storage_driver").$type<StorageDriver>().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_task_attachments_task_code").on(table.taskCode)],
);

export const savedViews = sqliteTable("saved_views", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  icon: text("icon").notNull().default("layers"),
  filtersJson: text("filters_json").notNull().default("{}"),
  layout: text("layout").notNull().default("table"),
  createdAt: text("created_at").notNull(),
});

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: text("created_at").notNull(),
});

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_sessions_user_id").on(table.userId),
    index("idx_sessions_expires_at").on(table.expiresAt),
  ],
);

export const apiKeys = sqliteTable("api_keys", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  lastUsedAt: text("last_used_at"),
  createdAt: text("created_at").notNull(),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const schema = {
  projects,
  tasks,
  taskNotes,
  taskAttachments,
  savedViews,
  users,
  sessions,
  apiKeys,
  settings,
};

export type SlateSchema = typeof schema;
export type SlateDb = BaseSQLiteDatabase<"async", unknown, SlateSchema>;

export type ProjectRow = typeof projects.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type TaskNoteRow = typeof taskNotes.$inferSelect;
export type TaskAttachmentRow = typeof taskAttachments.$inferSelect;
export type SavedViewRow = typeof savedViews.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type ApiKeyRow = typeof apiKeys.$inferSelect;
export type SettingRow = typeof settings.$inferSelect;
