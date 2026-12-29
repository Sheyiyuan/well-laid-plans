<p align="center">
  <img src="assets/logo.svg" width="84" height="84" alt="计划妥当 Logo" />
</p>

<h1 align="center">计划妥当 (Well-Laid Plans)</h1>

<p align="center">
  <a href="https://github.com/Sheyiyuan/well-laid-plans/actions/workflows/ci.yml">
    <img src="https://github.com/Sheyiyuan/well-laid-plans/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/Sheyiyuan/well-laid-plans/releases">
    <img src="https://img.shields.io/github/v/release/Sheyiyuan/well-laid-plans?display_name=tag&label=Release" alt="Release" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License" />
  </a>
</p>

<p align="center">
  轻量、开源、AI 友好的自部署个人需求与排期面板。<br />
  一套 SQLite 代码同时适配 <strong>Docker (VPS)</strong> 与 <strong>Cloudflare Workers + D1</strong>，原生内置 <strong>Streamable HTTP MCP</strong>、零依赖 Go CLI（<code>wlp</code>）、四套主题与中英双语界面。
</p>

<p align="center">
  <a href="docs/deployment.md"><strong>人类部署手册</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="docs/ai-guide.md"><strong>AI 接入与部署指南</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="skills/well-laid-plans/SKILL.md"><strong>Agent Skill</strong></a>
</p>

<br />

<p align="center">
  <img src="assets/screenshots/overview-matrix.png" alt="四象限概览与底部状态停靠栏" width="100%" />
</p>
<p align="center">
  <strong>四象限概览</strong> — 优先级与紧急度直角坐标落点，形状表达状态、颜色区分类型，拖拽即可调整排期或流转状态。
</p>

<br />

<p align="center">
  <img src="assets/screenshots/table-detail.png" alt="数据表与右侧任务详情抽屉" width="100%" />
</p>
<p align="center">
  <strong>数据表与详情抽屉</strong> — 平面列表支持列排序与 URL 深链，结构化抽屉支持切换所属项目、前置依赖、外链、Markdown 说明、进展动态与并发编辑冲突检测。
</p>

<br />

<p align="center">
  <img src="assets/screenshots/mobile-overview.png" alt="移动端响应式四象限、侧栏抽屉与任务详情" width="100%" />
</p>
<p align="center">
  <strong>跨设备响应式、PWA 与多主题双语</strong> — 桌面与手机共享同一份数据，支持桌面/移动端独立 PWA 安装（状态栏与窗口标题栏随主题自动变色），内置 <code>Pure Light</code> / <code>Parchment</code> / <code>Tokyo Night</code> / <code>One Dark Pro</code> 四套主题与中英双语（首次访问自动跟随浏览器语言，可在设置中随时切换）。
</p>

---

## 快速部署

### Docker Compose（VPS / NAS）

支持直接使用预构建多架构镜像（`linux/amd64`、`linux/arm64`）或本地源码构建：

```bash
# 方式 1：使用预构建 GHCR 镜像（推荐，在 docker-compose.yml 中启用 image 行后执行）
# image: ghcr.io/sheyiyuan/well-laid-plans:latest
docker compose pull && docker compose up -d

# 方式 2：从本地源码构建
docker compose up -d --build
```

Linux 宿主机首次启动前建议执行 `mkdir -p data && chown -R 1000:1000 data`（容器以非 root 用户 `node` 运行）。完整生产配置、反向代理模板（Nginx / Caddy / Cloudflare Tunnel）与运维排障见 [人类部署手册](docs/deployment.md)。

默认数据持久化至 `./data/well-laid-plans.db`（WAL 模式）。常用环境变量：

| 变量 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `PORT` | 监听端口 | `18609` |
| `DATABASE_URL` | SQLite 文件路径 | `file:/data/well-laid-plans.db` |
| `WLP_USERNAME` / `WLP_PASSWORD` | 首次启动预置管理员账号（留空则由首次访问网页初始化） | 空 |
| `WLP_PASSWORD_PEPPER` | 服务端密码椒（公网部署建议设置） | 空 |
| `WLP_TRUST_PROXY` | 位于 HTTPS 反向代理后设为 `1`，确保 Cookie `Secure` 与同源 CSRF 校验生效 | `0` |
| `WLP_ALLOWED_ORIGINS` | 跨域携凭据 Origin 白名单（逗号分隔，同源部署留空） | 空 |
| `WLP_SEED_DEMO` | 设为 `0` 时首次启动不注入演示数据 | `1` |
| `WLP_AUTH_DISABLED` | 设为 `1` 关闭鉴权（仅限可信纯本机环境） | `0` |

### Cloudflare Workers + D1

```bash
# 1. 创建 D1 并执行迁移（将生成的 database_id 填入 wrangler.jsonc）
pnpm exec wrangler d1 create well-laid-plans-db
pnpm exec wrangler d1 migrations apply well-laid-plans-db --remote

# 2. 配置密钥（可选同时预置 WLP_USERNAME / WLP_PASSWORD）
pnpm exec wrangler secret put WLP_PASSWORD_PEPPER

# 3. 构建并一体部署 Static Assets + Worker
pnpm cf:deploy
```

### 本地开发

环境要求：Node.js 22+、`pnpm`（编译 CLI 需 Go 1.22+）。

```bash
pnpm install && pnpm --dir web install
pnpm dev
```

---

## AI 接入

登录后在侧栏底部 **设置 → API Keys** 创建 `wlp_...` 密钥。高危管理操作与永久删除仅限浏览器会话执行，AI 无法触发删库。

### Streamable HTTP MCP

```json
{
  "mcpServers": {
    "well-laid-plans": {
      "url": "https://your-domain.example/mcp",
      "headers": {
        "Authorization": "Bearer wlp_your_api_key"
      }
    }
  }
}
```

内置 9 个渐进式工具：`list_projects`、`create_project`、`get_digest`、`query_tasks`、`get_task`、`upsert_task`、`move_task`、`append_note`、`archive_task`（支持 MCP 2025-03-26 工具 `annotations`、紧凑 JSON 输出与可选 `expectedUpdatedAt` 乐观锁防并发覆盖）。

### Go CLI（`wlp`）与 Agent Skill

`cli/` 基于纯 Go 标准库构建，零第三方依赖，支持多实例管理、服务端分页、乐观锁（`--expected-updated-at`）、`--dry-run`、结构自省与非 TTY 自动 JSON 输出。

**Arch Linux（AUR，含 `wlp` 二进制与配套 `SKILL.md`）：**

```bash
yay -S well-laid-plans-cli-bin
# 配套 Skill 安装在 /usr/share/well-laid-plans/skills/well-laid-plans/SKILL.md
```

**一键安装预编译二进制（自动校验 SHA-256）：**

```bash
# Linux / macOS
curl -fsSL https://raw.githubusercontent.com/Sheyiyuan/well-laid-plans/main/scripts/install.sh | sh

# 可选：指定版本或安装目录
WLP_VERSION=v0.1.0 WLP_INSTALL_DIR="$HOME/.local/bin" \
  sh -c "$(curl -fsSL https://raw.githubusercontent.com/Sheyiyuan/well-laid-plans/main/scripts/install.sh)"
```

```powershell
# Windows (PowerShell 5.1+ / 7+)
irm https://raw.githubusercontent.com/Sheyiyuan/well-laid-plans/main/scripts/install.ps1 | iex

# 可选：指定版本或安装目录
$env:WLP_VERSION="v0.1.0"; $env:WLP_INSTALL_DIR="$env:LOCALAPPDATA\Programs\wlp"
irm https://raw.githubusercontent.com/Sheyiyuan/well-laid-plans/main/scripts/install.ps1 | iex
```

**源码编译与常用命令：**

```bash
cd cli && make build          # 编译本机单二进制（交叉编译执行 ./build.sh）

# 管理多个部署实例（可省略 --name 自动按域名命名）
wlp login add --url https://your-domain.example --key wlp_your_api_key
wlp login list
wlp login default your-domain.example

# 临时指定实例或查看帮助
wlp digest -l your-domain.example
wlp schema task.add
```

配套 Agent Skill 位于 [skills/well-laid-plans/SKILL.md](skills/well-laid-plans/SKILL.md)，可直接接入各类支持 Skills 的 Agent。

---

## 给 AI 的提示词（Prompt for AI）

可直接将以下提示词发送给你的 Coding / Ops Agent，让其按仓库规范完成部署或接入。

**1. 让 AI 帮你部署服务端：**

```text
请先阅读仓库中的 docs/ai-guide.md（Mode A），按其中的安全规范和校验清单，帮我在当前环境部署 Well-Laid Plans（计划妥当）服务端（优先使用 Docker Compose + GHCR 预构建镜像，若无 Docker 则改为 Cloudflare Workers + D1）。部署完成后验证 /api/health 与 /api/auth/status，并将访问地址与初始化指引汇报给我。
```

**2. 让 AI 安装 `wlp` / 接入 MCP 并管理你的任务看板：**

```text
请先阅读 docs/ai-guide.md（Mode B）与 skills/well-laid-plans/SKILL.md，按规范在本机安装 wlp CLI（或为我生成 Streamable HTTP MCP 配置），连接到我的计划妥当实例（地址：<你的实例 URL>，API Key：<你的 wlp_ 密钥>），验证连通性后执行一次 wlp digest 汇总当前看板状态。
```

---

## 备份与迁移

- **应用内快照**：设置 → 通用 → 导出 / 导入 JSON 快照，支持在 Docker SQLite 与 Cloudflare D1 之间无损迁移（仅迁移项目、需求、进展与设置，不包含账号密码、登录会话与 API Key）。
- **SQLite 热备**：（保留同环境下的完整数据与凭据，跨机恢复时保持 `WLP_PASSWORD_PEPPER` 一致即可）
  ```bash
  sqlite3 ./data/well-laid-plans.db ".backup './backup-$(date +%F).db'"
  ```

## License

[MIT](./LICENSE)
