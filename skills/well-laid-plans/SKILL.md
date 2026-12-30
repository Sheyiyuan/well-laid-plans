---
name: well-laid-plans
description: Use the agent-native `wlp` CLI when a user asks to manage tasks, epics or projects in Well-Laid Plans (计划妥当). Inspect the board digest, triage and schedule tasks, update status and dependencies, append progress notes, upload or download image attachments, and archive completed or cancelled items.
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
3. **Filter and paginate.** `wlp task list` sends `compact=1` by default and omits `detailMd` and `notes`. Narrow the list with `--codes`, `--project`, `--bucket`, `--quadrant`, `--priority`, `--unblocked`, `--tag`, `--epic`, `--q`, `--limit N` and `--offset N`.
4. **Fetch details for the selected tasks.** Use `get` for specific codes in request order. Use `list` to combine codes with other filters or pagination.

```bash
wlp task get T-001
wlp task get T-001 T-002
wlp task get T-001,T-002
wlp task list --codes T-024,T-028 --include-detail
```

- `get` ignores duplicate codes regardless of case and keeps the first occurrence. One distinct code returns `data.task`, `data.notes` and, when present, `data.attachments`. Multiple codes return ordered `data.items` entries with `task` and `notes`. Check `data.notFound` even on success. Missing codes in a batch do not cause an error.
- Batch reads use GET for 2–30 codes and POST for larger batches. Both are read-only.
- `list --codes` (alias `--code`) accepts repeated flags and comma-separated codes. `--full` requests Markdown details. `--include-detail` requests both Markdown and notes on each task in `data.tasks` and prints them in a terminal.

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

When a task becomes blocked, use `wlp task move T-001 --bucket watch --add-depends T-017` to record the blocker while keeping existing dependencies.

### Archive vs. Delete Guardrail

- **Archive is separate from status**: `wlp task archive <code>` hides a task from default queries (`--archived exclude`).
- **Cancelling work**: Archiving an incomplete task (`bucket != done`) represents **cancelled** work. Use `wlp task restore <code>` to bring it back.
- **No permanent delete**: Permanent deletion is intentionally forbidden in `wlp` (including `wlp api DELETE`). Only a human can permanently delete items in the web UI.

### Editing Tasks & Optimistic Concurrency (`wlp task edit` / `wlp task move`)

`task edit` sends only the fields you specify. Both `edit` and `move` can add and remove items while preserving the rest of each list.

| List | Add | Remove | Replace on `edit` |
| --- | --- | --- | --- |
| Tags | `--add-tag` | `--rm-tag` | `--tags` |
| Dependencies | `--add-depends` | `--rm-depends` | `--depends` |
| References | `--add-ref "label=url"` | `--rm-ref "label"` or `--rm-ref "url"` | `--ref` |

- Repeat any incremental flag. Tags and dependencies also accept comma-separated values. Pass each reference separately so commas in labels and URLs stay intact. The aliases are `--add-tags`, `--rm-tags`, `--add-depends-on`, `--rm-depends-on`, `--add-refs` and `--rm-refs`.
- **Choose one mode per list.** You can add and remove items in one command. A replacement flag conflicts with either incremental flag in the same row. Pass `""` to a replacement flag to clear the entire list. Incremental values must be non-empty.
- **List changes are idempotent.** Adding an existing item or removing a missing item leaves that list unchanged. Notes are append-only. Check the latest notes before retrying a command whose result is uncertain.
- **Guard concurrent edits.** Pass `--expected-updated-at <iso>` with the latest `task.updatedAt` from a read or update. A standalone `task note` returns `taskUpdatedAt`. A stale edit or move returns HTTP `409` with `error.type == "conflict"`, `error.details.code == "CONFLICT_STALE_TASK"` and `error.details.currentTask`. No note is appended on conflict. Review the latest task, merge your changes and retry with its timestamp.

### Progress Notes vs. Detail Markdown

- **Prefer `wlp task note <code> <content>`** for incremental updates, investigation logs, PR/MR links, and status changes. Notes are append-only and timestamped.
- Use `--note` with `edit` or `move` to append a note in the same PATCH. A note alone is a valid edit. The result includes `data.task` with its latest `updatedAt` and `data.note`. Pass `--note -` for stdin. Only one of `--detail` and `--note` can read stdin at a time.
- `--dry-run` previews one PATCH. Updated servers apply the task changes and note atomically. If an older server succeeds without returning the note, the CLI posts it separately. If that second request fails, the task may already have changed.
- Reserve `detailMd` (`--detail`) for structured specifications, acceptance criteria, or background context. Avoid rewriting long `detailMd` just to record a status update.

### Image Attachments

With shell access, prefer `wlp task attach` over sending base64 images through MCP. The CLI reads the local file, compresses it when useful and uploads binary data in one multipart request. This keeps image data out of the conversation and avoids the extra size and token cost of base64.

```text
wlp task attach <code> <file> [--note "<text>" | --note -] [--filename <name>] [--original]
wlp attachment list <code>
wlp attachment download <id> [-o <path> | --out <path>]
```

```bash
wlp task attach T-015 screenshot.png --note "Login still times out" --dry-run
wlp task attach T-015 screenshot.png --note "Login still times out"
wlp attachment list T-015
wlp attachment download att_123 -o login.webp
```

- Use a local PNG, JPEG, WebP or GIF up to 20 MiB before compression. `--dry-run` previews the final filename, compression stats and optional note without sending the file. `--filename` changes the upload name. Conversion updates its extension.
- `--note` appends the text and embedded image atomically with the upload. Use `--note -` to read stdin. The result includes `data.attachment`, `data.compression`, reusable `data.markdown` and any appended `data.note`. Check the list before retrying an uncertain upload to avoid duplicates.
- The CLI tries `cwebp` at quality 85, scaling the longest edge down to 2560 pixels if needed. It preserves animated GIFs, animated WebP and WebP files up to 150 KiB. Only smaller results replace the original. Use `--original` to preserve exact bytes.
- If `cwebp` is missing or fails, the built-in encoder converts opaque images to JPEG and transparent images to PNG. This fallback preserves WebP and skips decoding images above 67,108,864 pixels to limit memory use.
- The installers check for `cwebp` and download a verified copy when missing. Set `WLP_SKIP_CWEBP=1` or pass `-SkipCwebp` in PowerShell to skip that step.
- Use the attachment ID from `list` to download. With no output path the CLI creates a new file in the current directory using the suggested basename. An explicit `--out` path can overwrite a file. `--dry-run` skips both the request and the file write. Only a human can permanently delete attachments in the web UI.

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
wlp task get T-012 T-017

# Record the decision and remove the resolved dependency
wlp task edit T-012 --rm-depends T-017 --add-tag review --note "API approved"

# Move task forward with updated nextAction and progress note in one command
wlp task move T-012 --bucket in_progress --next "Write unit tests for token cache" \
  --note "Root cause confirmed; patch branch created"

# Complete and optionally archive
wlp task move T-012 --bucket done --add-ref "MR=https://example.com/mr/108" \
  --rm-tag review --note "Merged in MR #108 and verified"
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
