# 人类部署与运维手册（Deployment & Operations Guide）

本文面向自部署与日常维护 Well-Laid Plans（计划妥当）的管理员，涵盖 Docker Compose、反向代理与 HTTPS、Cloudflare Workers + D1 以及备份、升级与故障排查。

如需让 AI 代理自动完成部署或接入看板，请参阅 [AI 接入与部署指南](./ai-guide.md)。

---

## 1. 部署方式 A：Docker Compose（VPS / NAS）

容器以非 root 用户 `node`（UID `1000` / GID `1000`）运行，默认监听 `18609` 端口，数据库持久化到容器内 `/data/well-laid-plans.db`（SQLite WAL 模式）。

### 方式 A1：使用预构建 GHCR 镜像（推荐）

官方 Release 流程会为每次版本发布构建多架构镜像（`linux/amd64`、`linux/arm64`），发布在 GitHub Container Registry：

```text
ghcr.io/sheyiyuan/well-laid-plans:latest
```

也可锁定具体版本标签（如 `:0.2.0` 或 `:0.2`）。创建部署目录并准备 `docker-compose.yml`：

```bash
mkdir -p well-laid-plans/data
cd well-laid-plans
# 容器内以 UID 1000 (node) 写入 /data，Linux 宿主机建议预先调整目录属主
chown -R 1000:1000 data
```

`docker-compose.yml` 示例：

```yaml
services:
  well-laid-plans:
    image: ghcr.io/sheyiyuan/well-laid-plans:latest
    container_name: well-laid-plans
    restart: unless-stopped
    ports:
      - "127.0.0.1:${WLP_PORT:-18609}:18609"
    environment:
      PORT: "18609"
      DATABASE_URL: "file:/data/well-laid-plans.db"
      WLP_TRUST_PROXY: "1"
      WLP_PASSWORD_PEPPER: "replace-with-openssl-rand-hex-32"
      # 首次启动自动预置管理员账号（可选；留空则在首次访问 Web UI 时创建）
      # WLP_USERNAME: "admin"
      # WLP_PASSWORD: "replace-with-strong-password"
      # 首次启动不写入演示数据时设为 0
      # WLP_SEED_DEMO: "0"
    volumes:
      - ./data:/data
    healthcheck:
      test:
        [
          "CMD",
          "node",
          "-e",
          "fetch('http://127.0.0.1:18609/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))",
        ]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 10s
```

生成服务端密码椒（`WLP_PASSWORD_PEPPER`）并启动：

```bash
openssl rand -hex 32
docker compose pull
docker compose up -d
```

> 提示：若使用反向代理暴露公网 HTTPS，建议按上例将端口绑定到 `127.0.0.1:18609:18609`，避免绕过反向代理直接访问容器。

### 方式 A2：从源码本地构建

克隆仓库后直接使用仓库自带的 `docker-compose.yml`：

```bash
git clone https://github.com/Sheyiyuan/well-laid-plans.git
cd well-laid-plans
mkdir -p data && chown -R 1000:1000 data
docker compose up -d --build
```

### 环境变量参考

| 变量 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `PORT` | HTTP 服务监听端口 | `18609` |
| `HOST` | Node 服务绑定地址 | `0.0.0.0` |
| `DATABASE_URL` | SQLite 数据库 URI（容器内默认 `/data/well-laid-plans.db`） | `file:./data/well-laid-plans.db` |
| `WLP_USERNAME` | 首次启动（用户表为空时）预置管理员用户名 | 空 |
| `WLP_PASSWORD` | 首次启动预置管理员密码（至少 6 位，需与 `WLP_USERNAME` 同时设置） | 空 |
| `WLP_PASSWORD_PEPPER` | 服务端密码 HMAC 椒；公网部署强烈建议设置为随机 32 字节 hex，**修改或丢失会导致已有密码失效** | 空 |
| `WLP_PBKDF2_ITERATIONS` | PBKDF2 迭代次数，服务端自动钳位至 `10000`–`100000` | `50000` |
| `WLP_TRUST_PROXY` | 设为 `1` 时信任反向代理的 `X-Forwarded-Proto`、`X-Forwarded-Host`、`X-Forwarded-For`、`X-Real-IP` 与 `CF-Connecting-IP` | Node: `0` / Workers: `1` |
| `WLP_ALLOWED_ORIGINS` | 跨域携带凭据的 Origin 白名单（逗号分隔，如 `https://plans.example.com`）；前后端同源部署时保持为空 | 空 |
| `WLP_SEED_DEMO` | 首次初始化空数据库时是否注入演示数据，设为 `0` 关闭 | `1` |
| `WLP_TOKEN` | 可选静态 Bearer Token（供脚本或 MCP 使用，无法访问仅限浏览器会话的高危管理路由） | 空 |
| `WLP_AUTH_DISABLED` | 设为 `1` 关闭鉴权。**严禁在公网或不可信局域网开启** | `0` |

---

## 2. 反向代理与 HTTPS 配置模板

公网部署务必通过 HTTPS 提供服务，并在容器环境变量中设置：

- `WLP_TRUST_PROXY=1`：使服务端正确识别外部 `https://` 协议（为登录 Cookie 附加 `Secure` 属性）并校验同源 CSRF。
- `WLP_PASSWORD_PEPPER=<随机密钥>`：为密码哈希增加服务端密钥层。
- `WLP_ALLOWED_ORIGINS`：前后端由同一域名提供服务时**无需填写**；仅在前端与 API 分离部署时填入精确的完整 Origin（不含末尾斜杠）。

### Nginx

```nginx
server {
    listen 80;
    server_name plans.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name plans.example.com;

    ssl_certificate     /etc/letsencrypt/live/plans.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/plans.example.com/privkey.pem;

    # 覆盖 /api/import 的 16MB 快照上传上限
    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:18609;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_read_timeout 60s;
    }
}
```

### Caddy

Caddy 会自动申请并续期 Let's Encrypt 证书，并默认传递 `X-Forwarded-Proto` 与 `X-Forwarded-For`：

```caddyfile
plans.example.com {
    reverse_proxy 127.0.0.1:18609
}
```

### Cloudflare Tunnel（`cloudflared`）

若服务器无公网 IP，可通过 Cloudflare Zero Trust Tunnel 暴露本机 `127.0.0.1:18609`：

1. 在容器环境变量中设置 `WLP_TRUST_PROXY=1`。
2. 在 Cloudflare Zero Trust 控制台创建 Public Hostname（如 `plans.example.com`），Service 指向 `http://127.0.0.1:18609`。
3. Cloudflare 边缘节点会自动终止 TLS 并透传 `CF-Connecting-IP` 与 `X-Forwarded-Proto: https`。

---

## 3. 部署方式 B：Cloudflare Workers + D1

单次 `pnpm cf:deploy` 即可将前端静态资源（Static Assets）与后端 API / MCP 一体化部署至 Cloudflare Workers + D1，免费套餐即可稳定运行个人看板。

### 部署步骤

```bash
# 1. 安装依赖并登录 Cloudflare
pnpm install --frozen-lockfile --config.strict-dep-builds=false
pnpm --dir web install --frozen-lockfile --config.strict-dep-builds=false
pnpm exec wrangler login

# 2. 创建 D1 数据库
pnpm exec wrangler d1 create well-laid-plans-db
```

将命令输出中的 `database_id` 填入项目根目录的 `wrangler.jsonc`：

```jsonc
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "well-laid-plans-db",
    "database_id": "<填入上一步生成的 database_id>",
    "migrations_dir": "src/db/migrations"
  }
]
```

执行远程数据库迁移、写入密钥并部署：

```bash
# 3. 执行 D1 远程迁移
pnpm exec wrangler d1 migrations apply well-laid-plans-db --remote

# 4. 配置服务端密钥（推荐）
pnpm exec wrangler secret put WLP_PASSWORD_PEPPER
# 如需非交互式预置管理员账号，也可继续配置：
# pnpm exec wrangler secret put WLP_USERNAME
# pnpm exec wrangler secret put WLP_PASSWORD

# 5. 如需首次启动跳过演示数据，可在 wrangler.jsonc 的 vars 中设置 "WLP_SEED_DEMO": "0"

# 6. 构建前端并部署 Worker + Static Assets
pnpm cf:deploy
```

### Cloudflare 安全加固建议

- Workers 运行时默认开启代理信任（仅当显式设置 `WLP_TRUST_PROXY="0"` 时关闭），可直接使用 `CF-Connecting-IP` 与 HTTPS 协议判断。
- Workers 的内存级登录限流会随 Isolate 回收重置。公网自定义域名部署时，建议在 Cloudflare Dashboard → **Security → WAF → Rate limiting rules** 添加一条边缘限流规则：
  - 匹配条件：`Hostname equals plans.example.com` 且 `URI Path equals /api/auth/login` 且 `Request Method equals POST`
  - 阈值建议：同一 IP 每 10 分钟最多 20 次请求，触发后执行 `Block`。

---

## 4. 日常运维（Day-2 Operations）

### 升级与回滚

**Docker（GHCR 镜像）：**

```bash
# 1. 升级前先备份数据库
sqlite3 ./data/well-laid-plans.db ".backup './data/backup-pre-upgrade-$(date +%F).db'"

# 2. 拉取新镜像并重建容器
docker compose pull
docker compose up -d

# 如需回滚，将 docker-compose.yml 中的镜像标签改回旧版本（如 :0.1.0）后执行：
docker compose up -d
```

**Cloudflare Workers：**

```bash
# 重新部署最新版本
git pull && pnpm cf:deploy

# 如需快速回滚到上一个 Worker 版本
pnpm exec wrangler deployments list
pnpm exec wrangler rollback
```

### SQLite 在线热备（Docker / Node）

由于 SQLite 启用了 WAL 模式，直接 `cp` 单个 `.db` 文件可能遗漏 `-wal` 中的最新提交。请使用 SQLite 内置 `.backup` 命令执行一致性热备：

```bash
sqlite3 ./data/well-laid-plans.db ".backup './backup-$(date +%F).db'"
```

恢复备份步骤：

1. 停止容器：`docker compose down`
2. 清理旧的 `-wal` 与 `-shm` 文件，并将备份文件覆盖为 `./data/well-laid-plans.db`，确认属主为 `1000:1000`。
3. 确保新环境的 `WLP_PASSWORD_PEPPER` 与备份时完全一致（否则需重置密码），再执行 `docker compose up -d`。

### 跨运行时迁移（Docker SQLite 与 Cloudflare D1 互迁）

在 Web UI 侧栏底部进入 **设置 → 通用**：

1. 在源实例点击 **导出 JSON 快照**（请求 `GET /api/export`，需浏览器登录会话）。
2. 在目标实例完成管理员初始化并登录后，点击 **导入 JSON 快照**（支持替换导入，后端会在事务内完成全量引用校验与原子写入）。

> 说明：JSON 快照仅包含项目、需求、进展动态、视图与工作区设置，**不包含**账号密码、登录会话与 API Key。迁移后请在目标实例重新创建 API Key 并更新 `wlp` / MCP 客户端配置。

### 健康检查与监控

服务端提供无需鉴权的健康检查接口：

```bash
curl -fsS https://plans.example.com/api/health
```

- 正常返回 HTTP `200`：`{"ok":true,"runtime":"node"}` 或 `{"ok":true,"runtime":"cloudflare-workers"}`。
- 数据库探测失败（`SELECT 1` 异常）返回 HTTP `503`：`{"ok":false,"runtime":"...","error":"Database unavailable"}`。

可接入 Uptime Kuma、Prometheus Blackbox Exporter 或云厂商监控，探测 `GET /api/health` 状态码 `200`。

### 常见故障排查

| 现象 | 常见原因 | 解决方案 |
| :--- | :--- | :--- |
| 登录后任何写操作返回 `403 Cross-origin request blocked` | 位于 HTTPS 反向代理后未设置 `WLP_TRUST_PROXY=1`，或反代未透传 `X-Forwarded-Proto` / `Host` | 在容器环境变量设置 `WLP_TRUST_PROXY=1`，并在反代中补齐 `X-Forwarded-Proto`、`Host`、`X-Forwarded-Host` |
| 登录接口返回 `200`，但刷新页面立即退回登录页 | 通过纯 HTTP（非 `localhost`）访问且上游误传了 `X-Forwarded-Proto: https`，导致浏览器拒绝存储 `Secure` Cookie | 启用正规 HTTPS，或在纯内网 HTTP 环境确保 `WLP_TRUST_PROXY=0` |
| 容器启动失败并报 `EACCES` / `SQLITE_CANTOPEN` | 宿主机挂载的 `./data` 目录属主为 `root`，容器内 `node`（UID 1000）无写权限 | 宿主机执行 `chown -R 1000:1000 ./data` 后重启容器 |
| 忘记管理员密码 | 无法通过旧密码登录修改 | Docker 环境停服后执行 `sqlite3 ./data/well-laid-plans.db "DELETE FROM sessions; DELETE FROM users;"`，重启后通过首次初始化页面（或 `WLP_USERNAME`/`WLP_PASSWORD`）重建管理员；D1 环境用 `wrangler d1 execute well-laid-plans-db --remote --command "DELETE FROM sessions; DELETE FROM users;"` 清空用户表后重新初始化 |
| API Key 调用某些接口返回 `403 Session authentication required` | 触发了仅限人类浏览器会话的高危接口（如管理 API Key、导入导出、修改密码或永久删除） | 此为安全设计边界，请直接在浏览器 Web UI 完成该操作 |
