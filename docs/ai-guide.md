# AI Agent Deployment & Operations Playbook

This document is written for AI coding and operations agents. Follow the procedures below deterministically without guessing flags, endpoints, or security boundaries.

Repository: `Sheyiyuan/well-laid-plans`

---

## Mode A: Deploying the Server for a Human

### 1. Runtime Selection Decision Tree

- **VPS / NAS / Self-hosted Linux machine with Docker** -> Use **Docker Compose** with the prebuilt multi-arch GHCR image (`ghcr.io/sheyiyuan/well-laid-plans:latest`, supports `linux/amd64` and `linux/arm64`) or local `docker compose up -d --build`.
- **Serverless / Cloudflare account without a VPS** -> Use **Cloudflare Workers + D1** (`wrangler` + `pnpm cf:deploy`).
- **Local-only evaluation** -> `pnpm install --frozen-lockfile --config.strict-dep-builds=false && pnpm --dir web install --frozen-lockfile --config.strict-dep-builds=false && pnpm dev`.

### 2. Non-Interactive Bootstrap Configuration

| Variable | Purpose | Recommended Value |
| :--- | :--- | :--- |
| `WLP_USERNAME` | Initial admin username (applied only when `users` table is empty) | Human-specified username |
| `WLP_PASSWORD` | Initial admin password (min 6 chars, paired with `WLP_USERNAME`) | Strong random secret or human-specified |
| `WLP_PASSWORD_PEPPER` | Server-side HMAC pepper for password hashing | Output of `openssl rand -hex 32` |
| `WLP_TRUST_PROXY` | Trust `X-Forwarded-Proto` / `X-Forwarded-Host` / `X-Forwarded-For` | `"1"` behind TLS reverse proxy; `"0"` direct HTTP |
| `WLP_SEED_DEMO` | Seed demo tasks on empty database | `"0"` for clean production board, `"1"` for demo |
| `WLP_ALLOWED_ORIGINS` | Comma-separated CORS credential allowlist | Leave empty for same-origin deployments |
| `WLP_AUTH_DISABLED` | Disable all authentication | **NEVER set `"1"` on any public or shared network** |

Security rules for agents:
1. Never commit `.env` files, `WLP_PASSWORD`, `WLP_PASSWORD_PEPPER`, or API keys to Git.
2. Never enable `WLP_AUTH_DISABLED=1` when exposing the service beyond `127.0.0.1`.
3. On Linux Docker hosts, ensure the mounted `./data` directory is writable by UID `1000` (`node`): `mkdir -p data && chown -R 1000:1000 data`.

### 3. Execution Recipes

#### Option A1: Docker Compose (GHCR Prebuilt Image)

Create `docker-compose.yml` using `image: ghcr.io/sheyiyuan/well-laid-plans:latest` (bound to `127.0.0.1:18609:18609` if behind a reverse proxy), mount `./data:/data`, set `WLP_PASSWORD_PEPPER` and `WLP_TRUST_PROXY` as appropriate, then run:

```bash
mkdir -p data && chown -R 1000:1000 data
docker compose pull
docker compose up -d
```

#### Option A2: Cloudflare Workers + D1

```bash
pnpm install --frozen-lockfile --config.strict-dep-builds=false
pnpm --dir web install --frozen-lockfile --config.strict-dep-builds=false
pnpm exec wrangler d1 create well-laid-plans-db
# Update d1_databases[0].database_id in wrangler.jsonc with the returned ID
pnpm exec wrangler d1 migrations apply well-laid-plans-db --remote
printf '%s' "$WLP_PASSWORD_PEPPER" | pnpm exec wrangler secret put WLP_PASSWORD_PEPPER
pnpm cf:deploy
```

### 4. Mandatory Post-Deploy Verification Checklist

Run both checks against the deployed base URL (`$BASE_URL`):

1. **Health & DB probe**:
   ```bash
   curl -fsS "$BASE_URL/api/health"
   ```
   Expected: HTTP `200` and JSON `{"ok":true,"runtime":"node"}` (or `"cloudflare-workers"`).
2. **Auth state check**:
   ```bash
   curl -fsS "$BASE_URL/api/auth/status"
   ```
   Expected: HTTP `200` with `"authDisabled":false`.
   - If `WLP_USERNAME` + `WLP_PASSWORD` were configured, verify `"setupRequired":false`.
   - If not pre-seeded, verify `"setupRequired":true` and inform the human to open `$BASE_URL` in a browser to complete initial admin setup.
3. **Reverse proxy check**: If `$BASE_URL` uses HTTPS via Nginx/Caddy/Cloudflare Tunnel, confirm `WLP_TRUST_PROXY=1` is set and the proxy forwards `Host`, `X-Forwarded-Proto`, and `X-Forwarded-Host`.

### 5. Failure Diagnosis Table

| Symptom | Root Cause | Fix |
| :--- | :--- | :--- |
| `403 Cross-origin request blocked` on Web UI mutations | Behind HTTPS reverse proxy without `WLP_TRUST_PROXY=1` or missing `X-Forwarded-Proto` / `X-Forwarded-Host` | Set `WLP_TRUST_PROXY=1` and pass `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto` from proxy |
| `403 Cross-site request blocked` | Cross-site browser mutation not in `WLP_ALLOWED_ORIGINS` | Serve Web UI and API same-origin, or add exact origin to `WLP_ALLOWED_ORIGINS` |
| `415 Content-Type must be application/json` | Session-authenticated mutation sent without `application/json` | Set `Content-Type: application/json` |
| `503 {"ok":false,"error":"Database unavailable"}` | SQLite/D1 file unreadable, missing migration, or volume permission failure | Check `chown 1000:1000 ./data` (Docker) or run `wrangler d1 migrations apply ... --remote` (D1) |
| `EACCES` on container startup | `./data` owned by `root` while container runs as `USER node` (UID 1000) | Run `chown -R 1000:1000 ./data` on host and restart container |
| Login succeeds (`200`) but session drops immediately | Browser on plain HTTP rejecting `Secure` cookie | Serve over HTTPS, or set `WLP_TRUST_PROXY=0` on plain local HTTP |

---

## Mode B: Installing `wlp` & Connecting to an Existing Instance

### 1. Install `wlp` CLI

- **Linux / macOS**:
  ```sh
  curl -fsSL https://raw.githubusercontent.com/Sheyiyuan/well-laid-plans/main/scripts/install.sh | sh
  ```
  Optional overrides: `WLP_VERSION=v0.2.0`, `WLP_INSTALL_DIR=$HOME/.local/bin`.
- **Windows (PowerShell 5.1+ / 7+)**:
  ```powershell
  irm https://raw.githubusercontent.com/Sheyiyuan/well-laid-plans/main/scripts/install.ps1 | iex
  ```
  Optional overrides: `$env:WLP_VERSION`, `$env:WLP_INSTALL_DIR`.
- **From local source checkout (Go 1.22+)**:
  ```bash
  cd cli && make build
  # Output binary: cli/bin/wlp
  ```

Verify installation:

```bash
wlp version
```

### 2. Choose Integration Channel: Streamable HTTP MCP vs. `wlp` CLI

- **Use Streamable HTTP MCP (`/mcp`)** when the agent host natively supports remote MCP servers and has no shell tool or prefers structured tool calling.
- **Use `wlp` CLI** when the agent operates in a shell environment (supports multi-instance profiles, `--dry-run`, `wlp schema` self-introspection, stdin Markdown via `-`, and compact auto-JSON envelopes in non-TTY stdout).

#### Streamable HTTP MCP Config Template

The human must create an API key (`wlp_...`) in the Web UI under **Settings -> API Keys**.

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

Exposed MCP tools (9):
`list_projects`, `create_project`, `get_digest`, `query_tasks`, `get_task`, `upsert_task`, `move_task`, `append_note`, `archive_task`.

#### `wlp` CLI Quick Setup

```bash
# Persist an instance login (verifies connectivity & auth; writes ~/.config/wlp/config.json with mode 0600)
wlp login add --url https://your-domain.example --key wlp_your_api_key

# Verify status and introspect exact command schemas
wlp login status --json
wlp schema
wlp digest
```

CLI exit codes: `0` success, `2` usage/argument error, `3` unconfigured or `401`/`403` auth error, `4` API/network error.

### 3. Strict Human-vs-AI Permission Boundaries

API keys (`wlp_...`) and `WLP_TOKEN` are intentionally restricted from destructive and administrative endpoints. The following routes **require a human browser `session`** and will always return HTTP `403` (`Session authentication required`) for API keys:

- `/api/keys` and `/api/keys/:id` (create/list/revoke API keys)
- `/api/auth/password` (change account password)
- `/api/export` and `/api/import` (full workspace snapshot export/replace-import)
- `PATCH /api/settings` (workspace settings)
- `DELETE /api/projects/:id` (delete project)
- `DELETE /api/tasks/:code` (permanently delete archived task)
- `DELETE /api/tasks/:code/notes/:noteId` (delete progress note)
- `DELETE /api/views/:id` (delete saved view)

Rules for agents:
- Never attempt to permanently delete tasks, projects, or notes via MCP, `wlp`, or raw HTTP calls.
- To cancel or hide completed/obsolete work, use **archive** (`archive_task` / `wlp task archive <code>`) and **restore** (`wlp task restore <code>`).
- If a human explicitly requests a session-only action, instruct them to perform it in the Web UI.

### 4. Optimistic Concurrency Protocol

To avoid overwriting concurrent edits made by the human or another agent:

1. Read the current task (`get_task` / `wlp task get <code>`) and capture its `updatedAt` timestamp.
2. Pass `expectedUpdatedAt` (MCP) / `--expected-updated-at <iso>` (CLI) / `If-Match: W/"<iso>"` (REST) on `edit` or `move` mutations.
3. If the server returns HTTP `409` with `code: "CONFLICT_STALE_TASK"`, inspect `currentTask` in the error payload (or re-read with `wlp task get`), merge your intended diff onto the latest state, and retry with the fresh `updatedAt`.

### 5. Full Day-to-Day CLI Reference

For progressive querying, bucket/quadrant semantics, dependency syntax, stdin Markdown input, and workflow examples, read:

- `skills/well-laid-plans/SKILL.md`
