import { useCallback, useSyncExternalStore } from "react";
import type { Bucket, Quadrant, TaskType, Urgency } from "./types";

export type Locale = "zh-CN" | "en";

export const LOCALE_STORAGE_KEY = "wlp.locale";

const zhMessages = {
  // Brand & App
  "brand.name": "计划妥当",

  // Common actions & states
  "common.cancel": "取消",
  "common.delete": "删除",
  "common.create": "创建",
  "common.save": "保存",
  "common.saved": "已保存",
  "common.add": "添加",
  "common.close": "关闭",
  "common.clear": "清除",
  "common.restore": "恢复",
  "common.archive": "归档",
  "common.archived": "已归档",
  "common.permanentDelete": "永久删除",
  "common.operationFailed": "操作失败",
  "common.justNow": "刚刚",
  "common.dismissNotification": "关闭提示",

  // Buckets
  "bucket.in_progress": "进行中",
  "bucket.ready": "就绪",
  "bucket.watch": "阻塞",
  "bucket.needs_decision": "待决策",
  "bucket.done": "已完成",

  // Urgencies
  "urgency.urgent": "紧急",
  "urgency.soon": "近期",
  "urgency.normal": "常规",
  "urgency.none": "无期限",

  // Task Types
  "type.feature": "需求",
  "type.bug": "缺陷",
  "type.debt": "工程债",
  "type.decision": "决策",

  // Quadrants
  "quadrant.Q1": "重要 · 紧急",
  "quadrant.Q2": "重要 · 不紧急",
  "quadrant.Q3": "不重要 · 紧急",
  "quadrant.Q4": "不重要 · 不紧急",

  // TopBar
  "topBar.toggleSidebar": "切换侧栏",
  "topBar.viewMatrix": "概览",
  "topBar.viewTable": "数据表",
  "topBar.searchPlaceholder": "搜索",
  "topBar.clearSearch": "清除搜索",
  "topBar.refresh": "刷新",
  "topBar.refreshTooltip": "刷新 (R)",
  "topBar.newTask": "新建",

  // Sidebar
  "sidebar.navigation": "导航侧栏",
  "sidebar.manageProjects": "管理项目",
  "sidebar.closeSidebar": "关闭侧栏",
  "sidebar.newProject": "新建项目",
  "sidebar.projects": "项目",
  "sidebar.allProjects": "全部",
  "sidebar.status": "状态",
  "sidebar.epics": "系列",
  "sidebar.groupByEpic": "按系列分组",
  "sidebar.tags": "标签",
  "sidebar.archive": "归档",
  "sidebar.settings": "设置",
  "sidebar.logout": "退出登录",
  "sidebar.deleteProjectTitle": "删除项目 {name}",
  "sidebar.deleteProjectDetail": "将同时永久删除 {count} 条需求",
  "sidebar.deleteProjectAria": "删除 {name}",

  // MatrixView & StatusDock
  "matrix.axisImportance": "重要度",
  "matrix.axisUrgency": "紧急度",
  "matrix.statusDock": "状态停靠栏",
  "matrix.moreTasksAria": "查看该单元格其余 {count} 条需求",
  "matrix.cellListTitle": "{priority} · {urgency}",

  // TableView
  "table.code": "编号",
  "table.title": "标题",
  "table.status": "状态",
  "table.priority": "优先级",
  "table.urgency": "紧急度",
  "table.nextAction": "下一步",
  "table.updated": "更新",
  "table.noEpic": "未归属系列",
  "table.blockedBy": "阻塞于 {deps}",
  "table.blockedFallback": "存在未解决依赖",
  "table.depSeparator": "、",
  "table.sortBy": "按{column}排序",

  // TaskDetailSheet
  "detail.taskFallbackTitle": "需求详情",
  "detail.selectProjectAria": "切换所属项目",
  "detail.titlePlaceholder": "标题",
  "detail.epic": "系列",
  "detail.tags": "标签",
  "detail.addTagPlaceholder": "+ 标签",
  "detail.removeTagAria": "移除标签 {tag}",
  "detail.dependencies": "依赖",
  "detail.addDependency": "依赖",
  "detail.removeDepAria": "移除依赖 {dep}",
  "detail.depCancelledTooltip": "前置已取消",
  "detail.depSearchPlaceholder": "搜需求编号/标题，或输入外部依赖回车",
  "detail.addExternalDep": "添加外部依赖「{name}」",
  "detail.externalRefs": "外链",
  "detail.addLink": "链接",
  "detail.removeRefAria": "移除外链 {label}",
  "detail.refLabelPlaceholder": "标识（如 PR #42 / 设计稿）",
  "detail.refUrlPlaceholder": "https://...",
  "detail.invalidUrlError": "链接仅支持 http://、https:// 或 mailto: 协议",
  "detail.nextAction": "下一步",
  "detail.nextActionPlaceholder": "下一步动作",
  "detail.description": "详情",
  "detail.tabEdit": "编辑",
  "detail.tabPreview": "预览",
  "detail.loadingDetailAria": "加载详情中",
  "detail.detailNotLoaded": "详情暂未加载",
  "detail.notes": "进展动态",
  "detail.noteInputPlaceholder": "记录进展",
  "detail.sendNoteAria": "发送进展",
  "detail.deleteNoteTitle": "删除进展记录",
  "detail.deleteNoteAria": "删除进展",
  "detail.deleteTaskTitle": "删除需求 {code}",
  "detail.deleteTaskDetail": "删除后无法恢复",
  "detail.conflictBanner": "该需求已被其他端更新，为避免覆盖请先加载最新内容",
  "detail.reloadLatest": "加载最新内容",
  "detail.reloading": "加载中...",
  "detail.loadError": "加载需求详情失败",
  "detail.addNoteError": "添加进展失败",
  "detail.deleteNoteError": "删除进展失败",
  "detail.markdown": "Markdown",
  "image.preview": "图片预览",
  "image.bytes": "{size} B",
  "image.kilobytes": "{size} KB",
  "image.megabytes": "{size} MB",
  "image.open": "预览 {name}",
  "image.download": "下载图片",
  "image.upload": "上传图片",
  "image.uploading": "正在上传图片",
  "image.attach": "附加图片",
  "image.remove": "移除待发送的图片",
  "image.unsupported": "请选择 PNG、JPEG、WebP 或 GIF 图片",
  "image.tooLarge": "图片大小不能超过 {size}",
  "image.uploadError": "图片上传失败",
  "image.attachments": "附件",
  "image.copyMarkdown": "复制 Markdown",
  "image.copied": "已复制图片 Markdown",
  "image.copyFailed": "无法复制图片 Markdown",
  "image.delete": "删除附件",
  "image.deleteTitle": "删除附件「{name}」？",
  "image.deleteDetail": "此操作无法撤销，详情和进展中的图片链接将失效。",
  "image.deleteError": "删除附件失败",

  // CreateTaskDialog
  "createTask.title": "新建需求",
  "createTask.titlePlaceholder": "标题",
  "createTask.noProjectsHint": "当前还没有项目，请先在左侧边栏新建一个项目后再创建需求。",
  "createTask.noProjects": "暂无项目",
  "createTask.projectPlaceholder": "项目",
  "createTask.epicPlaceholder": "系列",
  "createTask.tagsPlaceholder": "标签（空格或逗号分隔）",
  "createTask.nextActionPlaceholder": "下一步",
  "createTask.detailPlaceholder": "详情（Markdown）",
  "createTask.createError": "创建需求失败",

  // CreateProjectDialog
  "createProject.title": "新建项目",
  "createProject.namePlaceholder": "项目名称",
  "createProject.prefixPlaceholder": "前缀（可选）",
  "createProject.createError": "创建项目失败",

  // ArchiveDialog
  "archive.title": "归档",
  "archive.searchPlaceholder": "搜索已归档需求",
  "archive.clearSearch": "清除搜索",
  "archive.cancelled": "已取消",
  "archive.restoreAria": "恢复 {code}",
  "archive.deleteAria": "永久删除 {code}",
  "archive.loadError": "加载归档列表失败",
  "archive.restoreError": "恢复需求失败",
  "archive.deleteError": "删除需求失败",

  // SettingsDialog
  "settings.title": "设置",
  "settings.tabGeneral": "通用",
  "settings.tabKeys": "API Keys",
  "settings.tabPassword": "密码",
  "settings.tabStorage": "存储",
  "storage.active": "当前存储",
  "storage.limit": "单张上限 {size}",
  "storage.inactive": "未配置",
  "storage.managed": "存储由服务器环境变量管理。你可以测试连接，但无法在此修改配置。",
  "storage.driver": "存储方式",
  "storage.auto": "自动选择",
  "storage.r2": "R2",
  "storage.local": "本地存储",
  "storage.s3": "S3",
  "storage.webdav": "WebDAV",
  "storage.endpoint": "端点 URL",
  "storage.region": "区域",
  "storage.bucket": "存储桶",
  "storage.accessKeyId": "访问密钥 ID",
  "storage.secretAccessKey": "访问密钥（Secret Access Key）",
  "storage.prefix": "前缀（可选）",
  "storage.forcePathStyle": "使用路径式访问",
  "storage.webdavUrl": "WebDAV 地址",
  "storage.username": "用户名",
  "storage.password": "密码",
  "storage.basePath": "根路径（可选）",
  "storage.savedSecret": "已保存，留空则保留",
  "storage.test": "测试连接",
  "storage.testing": "正在测试连接",
  "storage.testSuccess": "连接成功",
  "storage.testError": "连接失败",
  "storage.saving": "正在保存",
  "storage.invalidUrl": "请输入不含凭据、查询参数或片段的 HTTP 或 HTTPS 地址",
  "storage.missingS3": "请填写区域、存储桶和访问密钥",
  "storage.loading": "正在加载存储配置",
  "settings.appearance": "外观",
  "settings.appearanceGroupAria": "外观主题",
  "settings.language": "语言",
  "settings.languageGroupAria": "界面语言",
  "settings.autoArchive": "自动归档",
  "settings.autoArchivePrefix": "已完成超过",
  "settings.autoArchiveSuffix": "天后自动归档",
  "settings.autoArchiveNever": "永不",
  "settings.data": "数据",
  "settings.exportSnapshot": "导出快照",
  "settings.importSnapshot": "导入快照",
  "settings.snapshotSummary": "项目 {projects} · 需求 {tasks} · 进展 {notes}",
  "settings.importMerge": "合并导入",
  "settings.importReplace": "覆盖导入",
  "settings.importReplaceTitle": "覆盖导入",
  "settings.importReplaceDetail": "将清空当前全部项目与需求，并替换为快照内容；导入前会自动下载一份当前数据备份",
  "settings.importReplaceConfirm": "覆盖",
  "settings.importInvalidFormat": "文件格式不正确",
  "settings.importSuccess": "已导入 项目 {projects} · 需求 {tasks}",
  "settings.importError": "导入失败",
  "settings.loadSettingsError": "加载设置失败",
  "settings.refreshSettingsError": "刷新设置失败",
  "settings.saveSettingsError": "保存设置失败",
  "settings.exportError": "导出快照失败",
  "settings.loadKeysError": "加载 API Keys 失败",
  "settings.createKeyPlaceholder": "如 Cursor MCP / 巡检脚本",
  "settings.generate": "生成",
  "settings.createKeyError": "生成 API Key 失败",
  "settings.copied": "已复制",
  "settings.copyKey": "复制 Key",
  "settings.copyMcp": "复制 MCP JSON",
  "settings.copyCli": "复制 CLI 命令",
  "settings.copyFailed": "复制失败，请手动复制",
  "settings.keyNeverUsed": "未使用",
  "settings.revokeKeyTitle": "吊销 API Key「{name}」",
  "settings.revokeKeyDetail": "使用该 Key 的客户端将立即失效",
  "settings.revokeConfirm": "吊销",
  "settings.revokeKeyAria": "吊销 {name}",
  "settings.revokeKeyError": "吊销 API Key 失败",
  "settings.currentPasswordPlaceholder": "当前密码",
  "settings.newPasswordPlaceholder": "新密码（至少 6 位）",
  "settings.confirmNewPasswordPlaceholder": "确认新密码",
  "settings.passwordTooShort": "新密码至少 6 位",
  "settings.passwordMismatch": "两次新密码不一致",
  "settings.sessionExpired": "会话已过期，请重新登录",
  "settings.passwordUpdated": "密码已更新",
  "settings.passwordUpdateError": "更新失败",
  "settings.updatePassword": "更新密码",

  // AuthGate
  "auth.setupSubtitle": "初始化管理员账号",
  "auth.usernamePlaceholder": "用户名",
  "auth.passwordPlaceholder": "密码",
  "auth.confirmPasswordPlaceholder": "确认密码",
  "auth.passwordTooShort": "密码至少 6 位",
  "auth.passwordMismatch": "两次密码不一致",
  "auth.authFailed": "认证失败",
  "auth.setupSubmit": "创建并进入",
  "auth.loginSubmit": "登录",

  // Workspace toasts
  "workspace.loadProjectsError": "加载项目失败",
  "workspace.loadArchivedCountError": "加载归档计数失败",
  "workspace.loadTasksError": "加载需求失败",
  "workspace.deleteProjectError": "删除项目失败",
  "workspace.saveTaskError": "保存需求失败",
  "workspace.archiveTaskError": "归档失败",
  "workspace.restoreTaskError": "恢复失败",
  "workspace.deleteTaskError": "删除需求失败",
  "workspace.logoutError": "退出登录失败",
  "workspace.conflictToast": "该需求已被其他端更新，请先加载最新内容",

  // ErrorBoundary
  "errorBoundary.title": "页面发生异常",
  "errorBoundary.description": "当前视图未能正常渲染，刷新页面即可恢复。",
  "errorBoundary.reload": "刷新页面",
} as const;

export type MessageKey = keyof typeof zhMessages;

const enMessages: Record<MessageKey, string> = {
  // Brand & App
  "brand.name": "Well-Laid Plans",

  // Common actions & states
  "common.cancel": "Cancel",
  "common.delete": "Delete",
  "common.create": "Create",
  "common.save": "Save",
  "common.saved": "Saved",
  "common.add": "Add",
  "common.close": "Close",
  "common.clear": "Clear",
  "common.restore": "Restore",
  "common.archive": "Archive",
  "common.archived": "Archived",
  "common.permanentDelete": "Delete permanently",
  "common.operationFailed": "Operation failed",
  "common.justNow": "Just now",
  "common.dismissNotification": "Dismiss notification",

  // Buckets
  "bucket.in_progress": "In Progress",
  "bucket.ready": "Ready",
  "bucket.watch": "Blocked",
  "bucket.needs_decision": "Decision",
  "bucket.done": "Done",

  // Urgencies
  "urgency.urgent": "Urgent",
  "urgency.soon": "Soon",
  "urgency.normal": "Normal",
  "urgency.none": "None",

  // Task Types
  "type.feature": "Feature",
  "type.bug": "Bug",
  "type.debt": "Debt",
  "type.decision": "Decision",

  // Quadrants
  "quadrant.Q1": "Important · Urgent",
  "quadrant.Q2": "Important · Not Urgent",
  "quadrant.Q3": "Not Important · Urgent",
  "quadrant.Q4": "Not Important · Not Urgent",

  // TopBar
  "topBar.toggleSidebar": "Toggle sidebar",
  "topBar.viewMatrix": "Overview",
  "topBar.viewTable": "Table",
  "topBar.searchPlaceholder": "Search",
  "topBar.clearSearch": "Clear search",
  "topBar.refresh": "Refresh",
  "topBar.refreshTooltip": "Refresh (R)",
  "topBar.newTask": "New",

  // Sidebar
  "sidebar.navigation": "Navigation sidebar",
  "sidebar.manageProjects": "Manage projects",
  "sidebar.closeSidebar": "Close sidebar",
  "sidebar.newProject": "New project",
  "sidebar.projects": "Projects",
  "sidebar.allProjects": "All",
  "sidebar.status": "Status",
  "sidebar.epics": "Epics",
  "sidebar.groupByEpic": "Group by epic",
  "sidebar.tags": "Tags",
  "sidebar.archive": "Archive",
  "sidebar.settings": "Settings",
  "sidebar.logout": "Sign out",
  "sidebar.deleteProjectTitle": "Delete project {name}",
  "sidebar.deleteProjectDetail": "This will permanently delete {count} tasks.",
  "sidebar.deleteProjectAria": "Delete {name}",

  // MatrixView & StatusDock
  "matrix.axisImportance": "Importance",
  "matrix.axisUrgency": "Urgency",
  "matrix.statusDock": "Status dock",
  "matrix.moreTasksAria": "View {count} more tasks in this cell",
  "matrix.cellListTitle": "{priority} · {urgency}",

  // TableView
  "table.code": "Code",
  "table.title": "Title",
  "table.status": "Status",
  "table.priority": "Priority",
  "table.urgency": "Urgency",
  "table.nextAction": "Next action",
  "table.updated": "Updated",
  "table.noEpic": "No epic",
  "table.blockedBy": "Blocked by {deps}",
  "table.blockedFallback": "Unresolved dependencies",
  "table.depSeparator": ", ",
  "table.sortBy": "Sort by {column}",

  // TaskDetailSheet
  "detail.taskFallbackTitle": "Task details",
  "detail.selectProjectAria": "Change project",
  "detail.titlePlaceholder": "Title",
  "detail.epic": "Epic",
  "detail.tags": "Tags",
  "detail.addTagPlaceholder": "+ Tag",
  "detail.removeTagAria": "Remove tag {tag}",
  "detail.dependencies": "Depends on",
  "detail.addDependency": "Add",
  "detail.removeDepAria": "Remove dependency {dep}",
  "detail.depCancelledTooltip": "Dependency cancelled",
  "detail.depSearchPlaceholder": "Search task code/title, or enter external blocker",
  "detail.addExternalDep": "Add external blocker \"{name}\"",
  "detail.externalRefs": "Links",
  "detail.addLink": "Link",
  "detail.removeRefAria": "Remove link {label}",
  "detail.refLabelPlaceholder": "Label (e.g. PR #42 / Spec)",
  "detail.refUrlPlaceholder": "https://...",
  "detail.invalidUrlError": "Only http://, https://, or mailto: URLs are supported",
  "detail.nextAction": "Next action",
  "detail.nextActionPlaceholder": "Next concrete step",
  "detail.description": "Details",
  "detail.tabEdit": "Edit",
  "detail.tabPreview": "Preview",
  "detail.loadingDetailAria": "Loading details",
  "detail.detailNotLoaded": "Details not loaded",
  "detail.notes": "Progress notes",
  "detail.noteInputPlaceholder": "Add a progress note",
  "detail.sendNoteAria": "Send note",
  "detail.deleteNoteTitle": "Delete progress note",
  "detail.deleteNoteAria": "Delete note",
  "detail.deleteTaskTitle": "Delete task {code}",
  "detail.deleteTaskDetail": "This action cannot be undone.",
  "detail.conflictBanner": "Updated by another client. Reload latest before saving to avoid overwriting.",
  "detail.reloadLatest": "Reload latest",
  "detail.reloading": "Reloading...",
  "detail.loadError": "Failed to load task details",
  "detail.addNoteError": "Failed to add note",
  "detail.deleteNoteError": "Failed to delete note",
  "detail.markdown": "Markdown",
  "image.preview": "Image preview",
  "image.bytes": "{size} B",
  "image.kilobytes": "{size} KB",
  "image.megabytes": "{size} MB",
  "image.open": "Preview {name}",
  "image.download": "Download image",
  "image.upload": "Upload image",
  "image.uploading": "Uploading image",
  "image.attach": "Attach image",
  "image.remove": "Remove pending image",
  "image.unsupported": "Choose a PNG, JPEG, WebP or GIF image",
  "image.tooLarge": "Image exceeds the {size} limit",
  "image.uploadError": "Failed to upload image",
  "image.attachments": "Attachments",
  "image.copyMarkdown": "Copy Markdown",
  "image.copied": "Image Markdown copied",
  "image.copyFailed": "Could not copy image Markdown",
  "image.delete": "Delete attachment",
  "image.deleteTitle": "Delete “{name}”?",
  "image.deleteDetail": "This cannot be undone. Links to this image in details and notes will stop working.",
  "image.deleteError": "Failed to delete attachment",

  // CreateTaskDialog
  "createTask.title": "New task",
  "createTask.titlePlaceholder": "Title",
  "createTask.noProjectsHint": "No projects yet. Create a project in the sidebar first.",
  "createTask.noProjects": "No projects",
  "createTask.projectPlaceholder": "Project",
  "createTask.epicPlaceholder": "Epic",
  "createTask.tagsPlaceholder": "Tags (space or comma separated)",
  "createTask.nextActionPlaceholder": "Next action",
  "createTask.detailPlaceholder": "Details (Markdown)",
  "createTask.createError": "Failed to create task",

  // CreateProjectDialog
  "createProject.title": "New project",
  "createProject.namePlaceholder": "Project name",
  "createProject.prefixPlaceholder": "Prefix (opt.)",
  "createProject.createError": "Failed to create project",

  // ArchiveDialog
  "archive.title": "Archive",
  "archive.searchPlaceholder": "Search archived tasks",
  "archive.clearSearch": "Clear search",
  "archive.cancelled": "Cancelled",
  "archive.restoreAria": "Restore {code}",
  "archive.deleteAria": "Delete {code} permanently",
  "archive.loadError": "Failed to load archived tasks",
  "archive.restoreError": "Failed to restore task",
  "archive.deleteError": "Failed to delete task",

  // SettingsDialog
  "settings.title": "Settings",
  "settings.tabGeneral": "General",
  "settings.tabKeys": "API Keys",
  "settings.tabPassword": "Password",
  "settings.tabStorage": "Storage",
  "storage.active": "Active storage",
  "storage.limit": "{size} per image",
  "storage.inactive": "Not configured",
  "storage.managed": "Server environment variables control storage. You can still test the connection here.",
  "storage.driver": "Storage driver",
  "storage.auto": "Automatic",
  "storage.r2": "R2",
  "storage.local": "Local",
  "storage.s3": "S3",
  "storage.webdav": "WebDAV",
  "storage.endpoint": "Endpoint URL",
  "storage.region": "Region",
  "storage.bucket": "Bucket",
  "storage.accessKeyId": "Access Key ID",
  "storage.secretAccessKey": "Secret Access Key",
  "storage.prefix": "Prefix (optional)",
  "storage.forcePathStyle": "Use path-style addressing",
  "storage.webdavUrl": "WebDAV URL",
  "storage.username": "Username",
  "storage.password": "Password",
  "storage.basePath": "Base path (optional)",
  "storage.savedSecret": "Saved (leave blank to keep)",
  "storage.test": "Test Connection",
  "storage.testing": "Testing connection",
  "storage.testSuccess": "Connection successful",
  "storage.testError": "Connection failed",
  "storage.saving": "Saving",
  "storage.invalidUrl": "Use an HTTP or HTTPS URL without credentials, a query or a fragment.",
  "storage.missingS3": "Enter the region, bucket and access keys.",
  "storage.loading": "Loading storage settings",
  "settings.appearance": "Appearance",
  "settings.appearanceGroupAria": "Appearance theme",
  "settings.language": "Language",
  "settings.languageGroupAria": "Interface language",
  "settings.autoArchive": "Auto-archive",
  "settings.autoArchivePrefix": "Archive completed tasks after",
  "settings.autoArchiveSuffix": "days",
  "settings.autoArchiveNever": "Never",
  "settings.data": "Data",
  "settings.exportSnapshot": "Export snapshot",
  "settings.importSnapshot": "Import snapshot",
  "settings.snapshotSummary": "{projects} projects · {tasks} tasks · {notes} notes",
  "settings.importMerge": "Merge import",
  "settings.importReplace": "Replace import",
  "settings.importReplaceTitle": "Replace all data",
  "settings.importReplaceDetail": "All current projects and tasks will be cleared and replaced. A backup snapshot will be downloaded automatically first.",
  "settings.importReplaceConfirm": "Replace",
  "settings.importInvalidFormat": "Invalid snapshot file format",
  "settings.importSuccess": "Imported {projects} projects · {tasks} tasks",
  "settings.importError": "Import failed",
  "settings.loadSettingsError": "Failed to load settings",
  "settings.refreshSettingsError": "Failed to refresh settings",
  "settings.saveSettingsError": "Failed to save settings",
  "settings.exportError": "Failed to export snapshot",
  "settings.loadKeysError": "Failed to load API keys",
  "settings.createKeyPlaceholder": "e.g. Cursor MCP / CI script",
  "settings.generate": "Generate",
  "settings.createKeyError": "Failed to generate API key",
  "settings.copied": "Copied",
  "settings.copyKey": "Copy Key",
  "settings.copyMcp": "Copy MCP JSON",
  "settings.copyCli": "Copy CLI Command",
  "settings.copyFailed": "Copy failed, please copy manually",
  "settings.keyNeverUsed": "Never used",
  "settings.revokeKeyTitle": "Revoke API Key \"{name}\"",
  "settings.revokeKeyDetail": "Clients using this key will lose access immediately.",
  "settings.revokeConfirm": "Revoke",
  "settings.revokeKeyAria": "Revoke {name}",
  "settings.revokeKeyError": "Failed to revoke API key",
  "settings.currentPasswordPlaceholder": "Current password",
  "settings.newPasswordPlaceholder": "New password (min 6 chars)",
  "settings.confirmNewPasswordPlaceholder": "Confirm new password",
  "settings.passwordTooShort": "New password must be at least 6 characters",
  "settings.passwordMismatch": "New passwords do not match",
  "settings.sessionExpired": "Session expired, please sign in again",
  "settings.passwordUpdated": "Password updated",
  "settings.passwordUpdateError": "Failed to update password",
  "settings.updatePassword": "Update password",

  // AuthGate
  "auth.setupSubtitle": "Initialize admin account",
  "auth.usernamePlaceholder": "Username",
  "auth.passwordPlaceholder": "Password",
  "auth.confirmPasswordPlaceholder": "Confirm password",
  "auth.passwordTooShort": "Password must be at least 6 characters",
  "auth.passwordMismatch": "Passwords do not match",
  "auth.authFailed": "Authentication failed",
  "auth.setupSubmit": "Create & continue",
  "auth.loginSubmit": "Sign in",

  // Workspace toasts
  "workspace.loadProjectsError": "Failed to load projects",
  "workspace.loadArchivedCountError": "Failed to load archive count",
  "workspace.loadTasksError": "Failed to load tasks",
  "workspace.deleteProjectError": "Failed to delete project",
  "workspace.saveTaskError": "Failed to save task",
  "workspace.archiveTaskError": "Failed to archive task",
  "workspace.restoreTaskError": "Failed to restore task",
  "workspace.deleteTaskError": "Failed to delete task",
  "workspace.logoutError": "Failed to sign out",
  "workspace.conflictToast": "This task was updated elsewhere. Reload latest before saving.",

  // ErrorBoundary
  "errorBoundary.title": "Something went wrong",
  "errorBoundary.description": "This view failed to render. Reload the page to recover.",
  "errorBoundary.reload": "Reload page",
};

const DICTIONARIES: Record<Locale, Record<MessageKey, string>> = {
  "zh-CN": zhMessages,
  en: enMessages,
};

export function isLocale(value: unknown): value is Locale {
  return value === "zh-CN" || value === "en";
}

export function detectDefaultLocale(): Locale {
  if (typeof navigator === "undefined") return "zh-CN";
  const primary =
    (Array.isArray(navigator.languages) && navigator.languages[0]) ||
    navigator.language ||
    "";
  if (!primary) return "zh-CN";
  return /^zh/i.test(primary) ? "zh-CN" : "en";
}

const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

function applyLocaleToDocument(locale: Locale) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.lang = locale;
  root.dataset.locale = locale;
  document.title = DICTIONARIES[locale]["brand.name"];
}

export function getLocale(): Locale {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.locale;
    if (isLocale(attr)) return attr;
  }
  try {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isLocale(stored)) return stored;
  } catch {
    // ignore storage errors
  }
  return detectDefaultLocale();
}

export function setLocale(locale: Locale): void {
  const next: Locale = isLocale(locale) ? locale : detectDefaultLocale();
  applyLocaleToDocument(next);
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, next);
  } catch {
    // ignore storage errors
  }
  notifyListeners();
}

function handleLocaleStorage(e: StorageEvent) {
  if (e.key !== LOCALE_STORAGE_KEY) return;
  const next: Locale = isLocale(e.newValue)
    ? e.newValue
    : detectDefaultLocale();
  applyLocaleToDocument(next);
  notifyListeners();
}

function subscribe(listener: () => void): () => void {
  const wasEmpty = listeners.size === 0;
  listeners.add(listener);
  if (wasEmpty && typeof window !== "undefined") {
    window.addEventListener("storage", handleLocaleStorage);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("storage", handleLocaleStorage);
    }
  };
}

export function translate(
  locale: Locale,
  key: MessageKey,
  params?: Record<string, string | number>
): string {
  const template = DICTIONARIES[locale][key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name)
      ? String(params[name])
      : match
  );
}

export function t(
  key: MessageKey,
  params?: Record<string, string | number>
): string {
  return translate(getLocale(), key, params);
}

export function formatFileSize(bytes: number, locale: Locale = getLocale()): string {
  const index = bytes >= 1024 ** 2 ? 2 : bytes >= 1024 ? 1 : 0;
  const units = ["image.bytes", "image.kilobytes", "image.megabytes"] as const;
  const size = (bytes / 1024 ** index).toLocaleString(locale, { maximumFractionDigits: 1 });
  return translate(locale, units[index], { size });
}

export function formatRelativeTime(
  iso?: string,
  locale: Locale = getLocale()
): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return translate(locale, "common.justNow");
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}

export function getBucketLabel(bucket: Bucket, locale: Locale = getLocale()): string {
  return translate(locale, `bucket.${bucket}`);
}

export function getUrgencyLabel(urgency: Urgency, locale: Locale = getLocale()): string {
  return translate(locale, `urgency.${urgency}`);
}

export function getTaskTypeLabel(type: TaskType, locale: Locale = getLocale()): string {
  return translate(locale, `type.${type}`);
}

export function getQuadrantLabel(quadrant: Quadrant, locale: Locale = getLocale()): string {
  return translate(locale, `quadrant.${quadrant}`);
}

export function useLocale(): [Locale, (locale: Locale) => void] {
  const locale = useSyncExternalStore<Locale>(
    subscribe,
    getLocale,
    () => "zh-CN"
  );
  const update = useCallback((next: Locale) => {
    setLocale(next);
  }, []);
  return [locale, update];
}

export function useI18n() {
  const [locale, updateLocale] = useLocale();
  const boundT = useCallback(
    (key: MessageKey, params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale]
  );
  const boundRelativeTime = useCallback(
    (iso?: string) => formatRelativeTime(iso, locale),
    [locale]
  );
  return {
    locale,
    setLocale: updateLocale,
    t: boundT,
    formatRelativeTime: boundRelativeTime,
  };
}
