import { eq } from "drizzle-orm";
import { ADMIN_USER_ID, hashPassword, type PasswordCryptoOptions } from "../core/auth.js";
import { disambiguateProjectPrefix } from "../core/logic.js";
import {
  projects,
  savedViews,
  settings,
  taskNotes,
  tasks,
  users,
  type SlateDb,
} from "./schema.js";

export interface SqlStatement {
  sql: string;
  args?: readonly unknown[];
}

export interface SqlExecutor {
  execute(sql: string, args?: readonly unknown[]): Promise<void>;
  query<T = Record<string, unknown>>(
    sql: string,
    args?: readonly unknown[],
  ): Promise<T[]>;
  batch(statements: readonly SqlStatement[]): Promise<void>;
}

export interface InitialAuthSeed {
  username?: string;
  password?: string;
  seedDemo?: boolean;
  pbkdf2Iterations?: number;
  passwordPepper?: string;
}

const INITIALIZED_SETTING_KEY = "initialized";

const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    color TEXT NOT NULL,
    next_seq INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY NOT NULL,
    code TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    bucket TEXT NOT NULL,
    type TEXT NOT NULL,
    priority TEXT NOT NULL,
    urgency TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    epic TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    depends_on_json TEXT NOT NULL DEFAULT '[]',
    external_refs_json TEXT NOT NULL DEFAULT '[]',
    next_action TEXT NOT NULL DEFAULT '',
    detail_md TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    archived_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_project_id ON tasks(project_id)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_bucket ON tasks(bucket)`,
  `CREATE TABLE IF NOT EXISTS task_notes (
    id TEXT PRIMARY KEY NOT NULL,
    task_code TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_task_notes_task_code ON task_notes(task_code)`,
  `CREATE TABLE IF NOT EXISTS task_attachments (
    id TEXT PRIMARY KEY NOT NULL,
    task_code TEXT NOT NULL,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    storage_key TEXT NOT NULL UNIQUE,
    storage_driver TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_task_attachments_task_code ON task_attachments(task_code)`,
  `CREATE TABLE IF NOT EXISTS saved_views (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'layers',
    filters_json TEXT NOT NULL DEFAULT '{}',
    layout TEXT NOT NULL DEFAULT 'table',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY NOT NULL,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    key_prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    last_used_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  )`,
];

const initializedByKey = new WeakMap<object, Promise<void>>();

async function ensureUniqueProjectPrefixIndex(executor: SqlExecutor): Promise<void> {
  const existingIndex = await executor.query<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_projects_prefix'",
  );
  if (existingIndex.length > 0) {
    return;
  }

  const rows = await executor.query<{ id: string; prefix: string }>(
    "SELECT id, prefix FROM projects ORDER BY created_at ASC, id ASC",
  );
  const reserved = new Set<string>(
    rows.map((r) => r.prefix.trim().toUpperCase() || "PRJ"),
  );
  const assigned = new Set<string>();
  const updates: SqlStatement[] = [];
  for (const row of rows) {
    const normalized = row.prefix.trim().toUpperCase() || "PRJ";
    let nextPrefix: string;
    if (!assigned.has(normalized)) {
      nextPrefix = normalized;
    } else {
      nextPrefix = disambiguateProjectPrefix(normalized, reserved);
      reserved.add(nextPrefix);
    }
    assigned.add(nextPrefix);
    if (nextPrefix !== row.prefix) {
      updates.push({
        sql: "UPDATE projects SET prefix = ? WHERE id = ?",
        args: [nextPrefix, row.id],
      });
    }
  }
  if (updates.length > 0) {
    await executor.batch(updates);
  }
  await executor.execute(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_prefix ON projects(prefix)",
  );
}

export async function ensureSchema(
  executor: SqlExecutor,
  db?: SlateDb,
  cacheKey?: object,
  initialAuth?: InitialAuthSeed,
): Promise<void> {
  const key = cacheKey ?? (db as object | undefined) ?? executor;
  const existing = initializedByKey.get(key);
  if (existing) {
    return existing;
  }

  const initPromise = (async () => {
    await executor.batch(SCHEMA_STATEMENTS.map((sql) => ({ sql })));
    const taskColumns = await executor.query<{ name: string }>(
      "PRAGMA table_info(tasks)",
    );
    if (!taskColumns.some((col) => col.name === "archived_at")) {
      await executor.execute("ALTER TABLE tasks ADD COLUMN archived_at TEXT");
    }
    await executor.execute(
      "CREATE INDEX IF NOT EXISTS idx_tasks_archived_at ON tasks(archived_at)",
    );
    await ensureUniqueProjectPrefixIndex(executor);
    if (db) {
      await seedDemoDataIfEmpty(db, initialAuth?.seedDemo !== false);
      await seedInitialUserIfEmpty(db, initialAuth);
    }
  })().catch((err) => {
    initializedByKey.delete(key);
    throw err;
  });

  initializedByKey.set(key, initPromise);
  return initPromise;
}

async function seedInitialUserIfEmpty(
  db: SlateDb,
  initialAuth?: InitialAuthSeed,
): Promise<void> {
  const username = initialAuth?.username?.trim();
  const password = initialAuth?.password;
  if (!username || !password) {
    return;
  }

  const existingUsers = await db.select({ id: users.id }).from(users).limit(1);
  if (existingUsers.length > 0) {
    return;
  }

  const cryptoOpts: PasswordCryptoOptions = {
    iterations: initialAuth?.pbkdf2Iterations,
    pepper: initialAuth?.passwordPepper,
  };
  const passwordHash = await hashPassword(password, cryptoOpts);
  await db
    .insert(users)
    .values({
      id: ADMIN_USER_ID,
      username,
      passwordHash,
      createdAt: new Date().toISOString(),
    })
    .onConflictDoNothing();
}

async function markInitialized(db: SlateDb): Promise<void> {
  await db
    .insert(settings)
    .values({ key: INITIALIZED_SETTING_KEY, value: "1" })
    .onConflictDoNothing();
}

async function seedDemoDataIfEmpty(db: SlateDb, seedDemo = true): Promise<void> {
  const initRows = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, INITIALIZED_SETTING_KEY))
    .limit(1);
  if (initRows[0]?.value === "1") {
    return;
  }

  const existingProjects = await db.select({ id: projects.id }).from(projects).limit(1);
  if (existingProjects.length > 0) {
    await markInitialized(db);
    return;
  }

  if (!seedDemo) {
    await markInitialized(db);
    return;
  }

  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000).toISOString();

  await db
    .insert(projects)
    .values([
      {
        id: "product",
        name: "核心产品",
        prefix: "APP",
        color: "#0EA5E9",
        nextSeq: 7,
        createdAt: hoursAgo(240),
      },
      {
        id: "personal",
        name: "个人事务",
        prefix: "ME",
        color: "#059669",
        nextSeq: 4,
        createdAt: hoursAgo(240),
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(tasks)
    .values([
      {
        id: "task-app-001",
        code: "APP-001",
        projectId: "product",
        title: "完成跨端增量同步协议设计",
        bucket: "done",
        type: "feature",
        priority: "P0",
        urgency: "urgent",
        sortOrder: 0,
        epic: "同步引擎 v2",
        tagsJson: JSON.stringify(["backend", "sync", "protocol"]),
        dependsOnJson: JSON.stringify([]),
        externalRefsJson: JSON.stringify([
          { label: "设计文档", url: "https://example.com/docs/sync-v2" },
        ]),
        nextAction: "已合入主干，归档协议变更记录",
        detailMd:
          "## 背景\n梳理多端断线重连后的增量拉取游标格式，避免全量回放造成流量与渲染抖动。\n\n## 结论\n采用单调递增的 `seq` 游标配合按分片回补，已完成联调验收。",
        createdAt: hoursAgo(168),
        updatedAt: hoursAgo(48),
        completedAt: hoursAgo(48),
      },
      {
        id: "task-app-002",
        code: "APP-002",
        projectId: "product",
        title: "修复多端重连时离线事件重复投递",
        bucket: "in_progress",
        type: "bug",
        priority: "P0",
        urgency: "urgent",
        sortOrder: 0,
        epic: "同步引擎 v2",
        tagsJson: JSON.stringify(["backend", "sync", "stability"]),
        dependsOnJson: JSON.stringify(["APP-001"]),
        externalRefsJson: JSON.stringify([
          { label: "PR #42", url: "https://example.com/pr/42" },
        ]),
        nextAction: "在回补窗口增加幂等 eventId 去重集合并补充弱网单测",
        detailMd:
          "## 现象\n客户端休眠唤醒触发重连时，实时推送与增量拉取并发到达，导致末尾记录短暂重复。\n\n## 排查进展\n已定位到 `mergeIncomingFrame` 未校验服务端确认前的临时 `clientEventId`。",
        createdAt: hoursAgo(96),
        updatedAt: hoursAgo(6),
        completedAt: null,
      },
      {
        id: "task-app-003",
        code: "APP-003",
        projectId: "product",
        title: "实现离线队列与本地草稿自动恢复",
        bucket: "ready",
        type: "feature",
        priority: "P1",
        urgency: "soon",
        sortOrder: 0,
        epic: "同步引擎 v2",
        tagsJson: JSON.stringify(["client", "sync", "ux"]),
        dependsOnJson: JSON.stringify([]),
        externalRefsJson: JSON.stringify([]),
        nextAction: "基于本地 SQLite 封装待发送队列并在网络恢复事件中按序重试",
        detailMd:
          "## 目标\n弱网环境下输入的长文本与附件不丢失，切回在线状态后自动静默续传或提示一键重发。",
        createdAt: hoursAgo(72),
        updatedAt: hoursAgo(12),
        completedAt: null,
      },
      {
        id: "task-app-004",
        code: "APP-004",
        projectId: "product",
        title: "接入同步压测脚本与延迟告警指标",
        bucket: "ready",
        type: "feature",
        priority: "P1",
        urgency: "normal",
        sortOrder: 1,
        epic: "同步引擎 v2",
        tagsJson: JSON.stringify(["observability", "sync"]),
        dependsOnJson: JSON.stringify(["APP-002"]),
        externalRefsJson: JSON.stringify([]),
        nextAction: "待 APP-002 合入后在预发环境跑 500 并发重连基准",
        detailMd:
          "## 验证指标\n- 重连后首屏 P95 延迟低于 600ms\n- 重复事件率为 0\n- 服务端内存峰值波动在 15% 以内",
        createdAt: hoursAgo(60),
        updatedAt: hoursAgo(18),
        completedAt: null,
      },
      {
        id: "task-app-005",
        code: "APP-005",
        projectId: "product",
        title: "确定离线附件的最大缓存体积与清理策略",
        bucket: "needs_decision",
        type: "decision",
        priority: "P1",
        urgency: "soon",
        sortOrder: 0,
        epic: "客户端体验",
        tagsJson: JSON.stringify(["client", "storage"]),
        dependsOnJson: JSON.stringify([]),
        externalRefsJson: JSON.stringify([]),
        nextAction: "确认默认上限（500MB 或 1GB）以及是否提供手动清理入口",
        detailMd:
          "## 待决选项\n1. 固定 500MB LRU 自动淘汰，无额外设置项\n2. 默认 1GB，支持在设置页查看占用并一键清理缓存",
        createdAt: hoursAgo(48),
        updatedAt: hoursAgo(8),
        completedAt: null,
      },
      {
        id: "task-app-006",
        code: "APP-006",
        projectId: "product",
        title: "跟进上游渲染引擎键盘弹起抖动问题",
        bucket: "watch",
        type: "debt",
        priority: "P2",
        urgency: "urgent",
        sortOrder: 0,
        epic: "客户端体验",
        tagsJson: JSON.stringify(["client", "upstream"]),
        dependsOnJson: JSON.stringify(["等待上游稳定补丁发布"]),
        externalRefsJson: JSON.stringify([]),
        nextAction: "等待上游补丁发布后在真机复测",
        detailMd:
          "## 当前状态\n已在本地规避大部分闪烁，剩余低概率高度跳动依赖上游修复，暂不投入定制补丁。",
        createdAt: hoursAgo(84),
        updatedAt: hoursAgo(24),
        completedAt: null,
      },
      {
        id: "task-me-001",
        code: "ME-001",
        projectId: "personal",
        title: "搭建「计划妥当」双端部署流水线并接入 AI 日报",
        bucket: "ready",
        type: "feature",
        priority: "P1",
        urgency: "normal",
        sortOrder: 0,
        epic: "效率基建",
        tagsJson: JSON.stringify(["automation", "mcp"]),
        dependsOnJson: JSON.stringify([]),
        externalRefsJson: JSON.stringify([]),
        nextAction: "配置定时拉取 /mcp get_digest 或 wlp digest 生成每日待办摘要",
        detailMd:
          "## 方案\n通过 Streamable HTTP MCP 或 wlp CLI 接入工作流，每天上午自动汇总高优任务、阻塞项和待拍板清单。",
        createdAt: hoursAgo(50),
        updatedAt: hoursAgo(10),
        completedAt: null,
      },
      {
        id: "task-me-002",
        code: "ME-002",
        projectId: "personal",
        title: "整理季度技术复盘与常用排障脚本",
        bucket: "in_progress",
        type: "debt",
        priority: "P2",
        urgency: "soon",
        sortOrder: 1,
        epic: "效率基建",
        tagsJson: JSON.stringify(["docs", "ops"]),
        dependsOnJson: JSON.stringify([]),
        externalRefsJson: JSON.stringify([]),
        nextAction: "补齐近两个月内存排查的火焰图结论与脚本参数说明",
        detailMd:
          "## 清单\n- 汇总性能剖析命令\n- 归档数据库慢查询模板\n- 输出可复用的排查手册",
        createdAt: hoursAgo(40),
        updatedAt: hoursAgo(5),
        completedAt: null,
      },
      {
        id: "task-me-003",
        code: "ME-003",
        projectId: "personal",
        title: "评估本地知识库全文检索方案",
        bucket: "watch",
        type: "feature",
        priority: "P3",
        urgency: "none",
        sortOrder: 2,
        epic: null,
        tagsJson: JSON.stringify(["research"]),
        dependsOnJson: JSON.stringify([]),
        externalRefsJson: JSON.stringify([]),
        nextAction: "空闲时对比 SQLite FTS5 中文分词器在轻量容器中的部署成本",
        detailMd:
          "## 备忘\n优先考察零外部服务依赖的纯 SQLite 方案，方便在单机和边缘环境中保持一致。",
        createdAt: hoursAgo(30),
        updatedAt: hoursAgo(30),
        completedAt: null,
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(taskNotes)
    .values([
      {
        id: "note-001",
        taskCode: "APP-002",
        content: "本地复现完成：断网 15 秒后恢复，服务端补发窗口与实时流存在约 120ms 重叠。",
        createdAt: hoursAgo(20),
      },
      {
        id: "note-002",
        taskCode: "APP-002",
        content: "已补充客户端幂等去重逻辑，正在跑多端并发回归用例。",
        createdAt: hoursAgo(6),
      },
      {
        id: "note-003",
        taskCode: "APP-005",
        content: "初步测算重度使用 30 天缓存约 380MB，倾向默认 1GB 加一键清理。",
        createdAt: hoursAgo(8),
      },
      {
        id: "note-004",
        taskCode: "ME-001",
        content: "已确认 Cloudflare D1 与 Docker SQLite 共用同一套 MCP 与 CLI 端点。",
        createdAt: hoursAgo(10),
      },
    ])
    .onConflictDoNothing();

  await db
    .insert(savedViews)
    .values([
      {
        id: "view-q1-focus",
        name: "高优冲刺",
        icon: "flame",
        filtersJson: JSON.stringify({
          quadrant: ["Q1"],
          bucket: ["in_progress", "ready"],
        }),
        layout: "table",
        createdAt: hoursAgo(200),
      },
      {
        id: "view-decisions",
        name: "待拍板",
        icon: "help-circle",
        filtersJson: JSON.stringify({
          bucket: ["needs_decision"],
        }),
        layout: "board",
        createdAt: hoursAgo(199),
      },
      {
        id: "view-matrix",
        name: "四象限全景",
        icon: "grid",
        filtersJson: JSON.stringify({}),
        layout: "matrix",
        createdAt: hoursAgo(198),
      },
    ])
    .onConflictDoNothing();

  await markInitialized(db);
}
