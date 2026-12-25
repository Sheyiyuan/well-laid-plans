---
name: well-laid-plans
description: Operate Well-Laid Plans (计划妥当) personal requirement and roadmap board via the agent-native `wlp` CLI: inspect board digest, triage and query tasks, update status/dependencies, append progress notes, and archive completed or cancelled items. Use whenever the user asks to check, triage, schedule, add, update, move, note, or review tasks/epics/projects in Well-Laid Plans.
---

# Well-Laid Plans (`wlp` CLI)

`wlp` is an agent-native CLI for Well-Laid Plans. Non-TTY stdout automatically emits a compact JSON envelope (`{"ok":true,"data":...}` or `{"ok":false,"error":{"type","message","hint"}}`). Exit codes: `0` ok, `2` usage/argument error, `3` unconfigured or 401/403 auth error, `4` API/network error.

## 1. Environment Check & Multi-Instance Logins

Always verify connectivity before mutating state:

```bash
wlp login status --json
wlp login list --json
```

If `configured` is `false` or commands exit with code `3`:
- Add one or more server instances (verifies connectivity and auth before persisting with `0600` perms at `~/.config/wlp/config.json`; pass `--no-verify` for offline setup; trailing `/mcp` or `/api` in `--url` is stripped automatically; `--name` defaults to `host[:port]` when omitted):
  ```bash
  wlp login add --url https://<your-host> --key <api_key> [--name <name>] [--default] [--no-verify]
  ```
- Manage multiple instances (Gitea CLI style; `logins` is an alias for `login`):
  ```bash
  wlp login list                       # List saved instances (* marks default; alias: ls)
  wlp login default <name>             # Switch default instance (alias: use)
  wlp login delete <name>              # Remove local instance entry (alias: rm)
  wlp -l <name> digest                 # Target a specific instance for one command (--login / --profile)
  wlp task list -l <name> --bucket ready
  ```
- Or provide CI/ephemeral credentials via environment variables (`WLP_URL`, `WLP_API_KEY`, optional `WLP_PROFILE`) or per-command flags (`--url`, `--key`, `-l`/`--login`).
- Precedence: `--url`/`--key` flags > explicit `-l`/`--login` flag > `WLP_URL`/`WLP_API_KEY` env > default login in `~/.config/wlp/config.json`.
- Legacy aliases `wlp config init`, `wlp config status`, `wlp config use`, and `--profile` remain supported.

For exact flags and enums on any command, introspect directly instead of guessing:

```bash
wlp schema
wlp schema login.add
wlp schema task.add
```

## 2. Progressive Query Strategy

Minimize token usage by reading top-down:

1. **Discover or create projects**: `wlp project list` to learn valid `projectId` values, or `wlp project add --name "<name>" [--prefix <P>] [--color <#hex>]` to create one.
2. **Board overview first**: `wlp digest [--project <id>]` gives bucket counts, active quadrant counts, blocked count, and the top recommended unblocked `ready` task summary.
3. **Filtered compact list**: `wlp task list` sends `compact=1` by default (omits `detailMd`). Narrow and paginate with `--project`, `--bucket`, `--quadrant`, `--priority`, `--unblocked`, `--tag`, `--epic`, `--q`, `--limit N`, `--offset N`.
4. **Full detail only on target items**: `wlp task get <code>` fetches `detailMd` and timestamped `notes`.

## 3. Domain Semantics Reference

### Five Workflow Buckets (`--bucket`)

| Bucket | Meaning | When to Use |
| --- | --- | --- |
| `in_progress` | Active work | Currently being executed; keep WIP small |
| `ready` | Ready to start | Scoped and actionable; `digest` recommends highest-ranked unblocked `ready` task |
| `watch` | Blocked / Waiting | Blocked on another task or external dependency recorded in `dependsOn` |
| `needs_decision` | Pending decision | Requires product/owner call before execution |
| `done` | Completed | Finished work; still visible until archived |

### Priority, Urgency, and Quadrant Mapping

- **Priority (`--priority`)**: `P0` (highest) to `P3` (lowest). `P0` and `P1` count as **important**.
- **Urgency (`--urgency`)**: `urgent`, `soon`, `normal`, `none`. `urgent` and `soon` count as **urgent**.
- **Task Type (`--type`)**: `feature`, `bug`, `debt`, `decision`.
- **Quadrants (derived automatically)**:
  - `Q1`: Important (`P0`/`P1`) + Urgent (`urgent`/`soon`) -> Do now
  - `Q2`: Important (`P0`/`P1`) + Not urgent (`normal`/`none`) -> Schedule
  - `Q3`: Not important (`P2`/`P3`) + Urgent (`urgent`/`soon`) -> Contain / delegate
  - `Q4`: Not important (`P2`/`P3`) + Not urgent (`normal`/`none`) -> Defer / backlog

### Dependencies (`--depends`)

Each entry in `dependsOn` is either:
- **Internal task code** (e.g. `T-017`): blocks the task until `T-017` reaches `done`. If `T-017` is archived without completion, it appears in `cancelledDeps` and no longer blocks.
- **External blocker free text** (e.g. `Waiting for product sign-off`): blocks until explicitly removed from `dependsOn`.

When a task is blocked, set `--bucket watch` and record concrete blockers in `--depends`.

### Archive vs. Delete Guardrail

- **Archive is separate from status**: `wlp task archive <code>` hides a task from default queries (`--archived exclude`).
- **Cancelling work**: Archiving an incomplete task (`bucket != done`) represents **cancelled** work. Use `wlp task restore <code>` to bring it back.
- **No permanent delete**: Permanent deletion is intentionally forbidden in `wlp` (including `wlp api DELETE`). Only a human can permanently delete items in the web UI.

### Editing Tasks & Optimistic Concurrency (`wlp task edit` / `wlp task move`)

- `wlp task edit <code>` sends only the flags you explicitly pass.
- **Important — list flags replace rather than append**: Passing `--tags`, `--depends`, or `--ref` **replaces the entire list** on the task (passing `""` clears it). If you want to add or remove a single tag, dependency, or reference without losing existing ones, run `wlp task get <code>` first and pass the full desired list.
- **Optimistic concurrency (`--expected-updated-at <iso>`)**: Both `wlp task edit` and `wlp task move` accept an optional `--expected-updated-at` timestamp (the `updatedAt` value obtained from `wlp task get`, `wlp task list`, or the previous mutation response — `task move --note` and `task note` also advance and return the latest `updatedAt` / `taskUpdatedAt`). When supplied, the server rejects stale concurrent writes with HTTP `409` (`error.type == "conflict"`, `error.details.code == "CONFLICT_STALE_TASK"`, and `error.details.currentTask` containing the latest server state; for `task move`, no note is appended on conflict). On a `conflict` error, re-read via `wlp task get <code>`, merge your changes with the latest state, and retry with the updated `updatedAt`.

### Progress Notes vs. Detail Markdown

- **Prefer `wlp task note <code> <content>`** for incremental updates, investigation logs, PR/MR links, and status changes. Notes are append-only and timestamped.
- Reserve `detailMd` (`--detail`) for structured specifications, acceptance criteria, or background context. Avoid rewriting long `detailMd` just to record a status update.

## 4. Common Workflows

### Batch Triage Into the Pool

```bash
# 1. Check project IDs and existing items to avoid duplicates
wlp project list
wlp task list --project mobile --q "login"

# 2. Preview write payload before creating
wlp task add --project mobile --title "Fix token refresh race" \
  --type bug --priority P1 --urgency urgent --bucket ready \
  --tags auth,mobile --next "Reproduce with parallel 401 responses" --dry-run

# 3. Create task (with external dependency and reference link)
wlp task add --project mobile --title "Support passkey login" \
  --type feature --priority P1 --urgency normal --bucket watch \
  --depends "T-012,Waiting for backend WebAuthn endpoint" \
  --ref "PRD=https://example.com/prd" \
  --next "Follow up with backend owner"
```

### Daily Inspection & Advancement

```bash
# Inspect overview and top unblocked work
wlp digest
wlp task list --bucket in_progress,ready --unblocked --limit 20

# Inspect blocked tasks to check if blockers cleared
wlp task list --bucket watch

# Move task forward with updated nextAction and progress note in one command
wlp task move T-012 --bucket in_progress --next "Write unit tests for token cache" \
  --note "Root cause confirmed; patch branch created"

# Complete and optionally archive
wlp task move T-012 --bucket done --note "Merged in MR #108 and verified"
wlp task archive T-012
```

### Writing Long Markdown Safely via Stdin

Use `-` to avoid shell escaping bugs on multi-line Markdown or notes:

```bash
wlp task add --project core --title "Sync architecture proposal" --detail - <<'EOF'
## Goal
Design offline-first sync with conflict detection.

## Acceptance Criteria
- Deterministic merge on task notes
- Zero data loss on reconnect
EOF

wlp task note T-015 - <<'EOF'
Verified on staging:
- Latency p95 dropped from 420ms to 85ms
- No regressions in auth tests
EOF
```

### Safe Dry-Run & Escape Hatch

Every API command supports `--dry-run` (prints `method`, `url`, `query`, `body` with `Authorization` redacted without sending traffic); local-only commands (`login default`, `login delete`, `login list`, `config use`, `schema`, `version`) reject `--dry-run` with exit code `2`:

```bash
wlp task edit T-015 --depends "" --bucket ready --dry-run
wlp api GET /api/tasks --params bucket=ready,in_progress --params compact=1 --dry-run
wlp api POST /api/views --data '{"name":"Q1 Bugs","filters":{"quadrant":["Q1"],"type":["bug"]}}' --dry-run
```
