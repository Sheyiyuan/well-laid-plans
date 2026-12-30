package schema

import "strings"

var (
	Buckets       = []string{"in_progress", "ready", "watch", "needs_decision", "done"}
	Priorities    = []string{"P0", "P1", "P2", "P3"}
	Urgencies     = []string{"urgent", "soon", "normal", "none"}
	Quadrants     = []string{"Q1", "Q2", "Q3", "Q4"}
	TaskTypes     = []string{"feature", "bug", "debt", "decision"}
	ArchivedModes = []string{"exclude", "only", "include"}
	APIMethods    = []string{"GET", "POST", "PATCH", "PUT"}
)

// ParamSpec describes a single positional argument or flag.
type ParamSpec struct {
	Name        string   `json:"name"`
	Flag        string   `json:"flag,omitempty"`
	Positional  bool     `json:"positional,omitempty"`
	Type        string   `json:"type"`
	Required    bool     `json:"required"`
	Repeatable  bool     `json:"repeatable,omitempty"`
	Enum        []string `json:"enum,omitempty"`
	Default     any      `json:"default,omitempty"`
	Description string   `json:"description"`
}

// CommandSchema describes an introspectable CLI command.
type CommandSchema struct {
	Command        string      `json:"command"`
	CLI            string      `json:"cli"`
	Risk           string      `json:"risk"`
	Summary        string      `json:"summary"`
	Endpoint       string      `json:"endpoint,omitempty"`
	SupportsDryRun bool        `json:"supportsDryRun"`
	Params         []ParamSpec `json:"params"`
	Examples       []string    `json:"examples"`
}

// CommandSummary is the compact listing entry returned by `wlp schema`.
type CommandSummary struct {
	Command        string `json:"command"`
	CLI            string `json:"cli"`
	Risk           string `json:"risk"`
	SupportsDryRun bool   `json:"supportsDryRun"`
	Summary        string `json:"summary"`
}

const taskPatchEndpoint = "PATCH /api/tasks/:code (legacy servers may also need POST /api/tasks/:code/notes for --note)"

var taskPatchParams = []ParamSpec{
	{Name: "add-tag", Flag: "--add-tag", Type: "string[]", Repeatable: true, Description: "Add tags (comma-separated or repeated, alias --add-tags)"},
	{Name: "rm-tag", Flag: "--rm-tag", Type: "string[]", Repeatable: true, Description: "Remove tags (comma-separated or repeated, alias --rm-tags)"},
	{Name: "add-depends", Flag: "--add-depends", Type: "string[]", Repeatable: true, Description: "Add dependencies (comma-separated or repeated, alias --add-depends-on)"},
	{Name: "rm-depends", Flag: "--rm-depends", Type: "string[]", Repeatable: true, Description: "Remove dependencies (comma-separated or repeated, alias --rm-depends-on)"},
	{Name: "add-ref", Flag: "--add-ref", Type: "string", Repeatable: true, Description: "Add one label or label=url per flag (commas preserved, alias --add-refs)"},
	{Name: "rm-ref", Flag: "--rm-ref", Type: "string", Repeatable: true, Description: "Remove one reference by label or URL per flag (commas preserved, alias --rm-refs)"},
	{Name: "note", Flag: "--note", Type: "string", Description: "Append a non-empty progress note with the update (pass '-' for stdin)"},
	{Name: "expected-updated-at", Flag: "--expected-updated-at", Type: "string", Description: "Reject the update and note if task.updatedAt has changed"},
}

var registry = []CommandSchema{
	{
		Command:        "login.add",
		CLI:            "wlp login add",
		Risk:           "write",
		Summary:        "Verify connectivity/auth via /api/auth/status and save a server instance login to local config",
		Endpoint:       "GET /api/auth/status",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "url", Flag: "--url", Type: "string", Required: true, Description: "Well-Laid Plans server base URL (auto-strips trailing /mcp or /api)"},
			{Name: "key", Flag: "--key", Type: "string", Required: true, Description: "API key for Bearer authentication"},
			{Name: "name", Flag: "--name", Type: "string", Required: false, Description: "Instance login name (defaults to host[:port] derived from --url)"},
			{Name: "default", Flag: "--default", Type: "boolean", Required: false, Default: false, Description: "Set this instance as the default login (automatic when config is empty)"},
			{Name: "no-verify", Flag: "--no-verify", Type: "boolean", Required: false, Default: false, Description: "Skip live server connectivity/auth verification before saving"},
		},
		Examples: []string{
			"wlp login add --url https://plan.example.com --key wlp_xxx",
			"wlp login add --url http://127.0.0.1:18609 --key wlp_xxx --name local --default",
			"wlp login add --url https://plan.example.com --key wlp_xxx --no-verify",
		},
	},
	{
		Command:        "login.list",
		CLI:            "wlp login list",
		Risk:           "read",
		Summary:        "List all saved server logins and mark the default instance (aliases: logins, ls)",
		SupportsDryRun: false,
		Params:         []ParamSpec{},
		Examples: []string{
			"wlp login list",
			"wlp logins ls --json",
		},
	},
	{
		Command:        "login.default",
		CLI:            "wlp login default <name>",
		Risk:           "write",
		Summary:        "Switch the default active server login in ~/.config/wlp/config.json (alias: use)",
		SupportsDryRun: false,
		Params: []ParamSpec{
			{Name: "name", Positional: true, Type: "string", Required: true, Description: "Existing login name to set as default"},
		},
		Examples: []string{
			"wlp login default work",
			"wlp login use plan.example.com",
		},
	},
	{
		Command:        "login.delete",
		CLI:            "wlp login delete <name>",
		Risk:           "write",
		Summary:        "Remove a saved local login entry (falls back default to first remaining login alphabetically; alias: rm)",
		SupportsDryRun: false,
		Params: []ParamSpec{
			{Name: "name", Positional: true, Type: "string", Required: true, Description: "Existing login name to delete from local config"},
		},
		Examples: []string{
			"wlp login delete staging",
			"wlp login rm local",
		},
	},
	{
		Command:        "login.status",
		CLI:            "wlp login status",
		Risk:           "read",
		Summary:        "Show active login, effective URL/key provenance (flag/env/file), and live connectivity",
		Endpoint:       "GET /api/health, GET /api/auth/status",
		SupportsDryRun: true,
		Params:         []ParamSpec{},
		Examples: []string{
			"wlp login status",
			"wlp login status -l work --json",
		},
	},
	{
		Command:        "config.init",
		CLI:            "wlp config init",
		Risk:           "write",
		Summary:        "Verify connectivity/auth via /api/auth/status and save server URL and API key to local config profile",
		Endpoint:       "GET /api/auth/status",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "url", Flag: "--url", Type: "string", Required: true, Description: "Well-Laid Plans server base URL (e.g. https://plans.example.com)"},
			{Name: "key", Flag: "--key", Type: "string", Required: true, Description: "API key for Bearer authentication"},
			{Name: "profile", Flag: "--profile", Type: "string", Required: false, Default: "default", Description: "Profile name to save and activate"},
			{Name: "no-verify", Flag: "--no-verify", Type: "boolean", Required: false, Default: false, Description: "Skip live server connectivity/auth verification before saving"},
		},
		Examples: []string{
			"wlp config init --url http://localhost:18609 --key wlp_xxx",
			"wlp config init --url https://plans.example.com --key wlp_xxx --profile prod",
		},
	},
	{
		Command:        "config.status",
		CLI:            "wlp config status",
		Risk:           "read",
		Summary:        "Show active profile, effective URL/key provenance (flag/env/file), and live connectivity",
		Endpoint:       "GET /api/health, GET /api/auth/status",
		SupportsDryRun: true,
		Params:         []ParamSpec{},
		Examples: []string{
			"wlp config status",
			"wlp config status --json",
		},
	},
	{
		Command:        "config.use",
		CLI:            "wlp config use <profile>",
		Risk:           "write",
		Summary:        "Switch default active profile in ~/.config/wlp/config.json",
		SupportsDryRun: false,
		Params: []ParamSpec{
			{Name: "profile", Positional: true, Type: "string", Required: true, Description: "Existing profile name to activate"},
		},
		Examples: []string{
			"wlp config use prod",
		},
	},
	{
		Command:        "digest",
		CLI:            "wlp digest",
		Risk:           "read",
		Summary:        "Get task summary counts by bucket and active quadrant, blocked count, and recommended next task",
		Endpoint:       "GET /api/digest",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "project", Flag: "--project", Type: "string", Required: false, Description: "Filter by project ID (comma-separated)"},
			{Name: "tag", Flag: "--tag", Type: "string", Required: false, Repeatable: true, Description: "Filter by tag(s) (AND intersection; comma-separated or repeatable)"},
			{Name: "type", Flag: "--type", Type: "string", Required: false, Enum: TaskTypes, Description: "Filter by task type (comma-separated)"},
			{Name: "epic", Flag: "--epic", Type: "string", Required: false, Description: "Filter by epic name (comma-separated)"},
			{Name: "q", Flag: "--q", Type: "string", Required: false, Description: "Full-text search keyword"},
		},
		Examples: []string{
			"wlp digest",
			"wlp digest --project mobile --json",
			"wlp digest --tag ios,auth --type bug",
		},
	},
	{
		Command:        "project.list",
		CLI:            "wlp project list",
		Risk:           "read",
		Summary:        "List all projects with IDs, code prefixes, colors, and active/total task counts",
		Endpoint:       "GET /api/projects",
		SupportsDryRun: true,
		Params:         []ParamSpec{},
		Examples: []string{
			"wlp project list",
			"wlp project list --json",
		},
	},
	{
		Command:        "project.add",
		CLI:            "wlp project add",
		Risk:           "write",
		Summary:        "Create a new project (prefix auto-derived from name if omitted)",
		Endpoint:       "POST /api/projects",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "name", Flag: "--name", Type: "string", Required: true, Description: "Project display name (1-80 chars)"},
			{Name: "prefix", Flag: "--prefix", Type: "string", Required: false, Description: "Task code prefix (e.g. EC, max 12 chars)"},
			{Name: "color", Flag: "--color", Type: "string", Required: false, Default: "#2563eb", Description: "Hex color code"},
			{Name: "id", Flag: "--id", Type: "string", Required: false, Description: "Optional custom project ID (alphanumeric with - or _)"},
		},
		Examples: []string{
			"wlp project add --name \"Mobile App\" --prefix MOB --color \"#0ea5e9\"",
			"wlp project add --name \"Backend\" --dry-run",
		},
	},
	{
		Command:        "task.list",
		CLI:            "wlp task list",
		Risk:           "read",
		Summary:        "Filter tasks by code or other fields, compact by default",
		Endpoint:       "GET /api/tasks",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "codes", Flag: "--codes", Type: "string[]", Required: false, Repeatable: true, Description: "Filter by task codes (comma-separated or repeated, alias --code)"},
			{Name: "project", Flag: "--project", Type: "string", Required: false, Description: "Filter by project ID (comma-separated)"},
			{Name: "bucket", Flag: "--bucket", Type: "string", Required: false, Enum: Buckets, Description: "Filter by workflow bucket (comma-separated)"},
			{Name: "tag", Flag: "--tag", Type: "string", Required: false, Repeatable: true, Description: "Filter by tag(s) (AND intersection; comma-separated or repeatable)"},
			{Name: "type", Flag: "--type", Type: "string", Required: false, Enum: TaskTypes, Description: "Filter by task type (comma-separated)"},
			{Name: "quadrant", Flag: "--quadrant", Type: "string", Required: false, Enum: Quadrants, Description: "Filter by urgency/importance quadrant (comma-separated)"},
			{Name: "priority", Flag: "--priority", Type: "string", Required: false, Enum: Priorities, Description: "Filter by importance priority (comma-separated)"},
			{Name: "urgency", Flag: "--urgency", Type: "string", Required: false, Enum: Urgencies, Description: "Filter by time urgency (comma-separated)"},
			{Name: "epic", Flag: "--epic", Type: "string", Required: false, Description: "Filter by epic name (comma-separated)"},
			{Name: "q", Flag: "--q", Type: "string", Required: false, Description: "Full-text search keyword"},
			{Name: "unblocked", Flag: "--unblocked", Type: "boolean", Required: false, Default: false, Description: "Only include tasks that are not blocked by dependencies"},
			{Name: "archived", Flag: "--archived", Type: "string", Required: false, Enum: ArchivedModes, Default: "exclude", Description: "Archive filter mode"},
			{Name: "updated-since", Flag: "--updated-since", Type: "string", Required: false, Description: "Only tasks updated at or after ISO-8601 timestamp"},
			{Name: "limit", Flag: "--limit", Type: "integer", Required: false, Description: "Limit number of returned tasks (server-side pagination)"},
			{Name: "offset", Flag: "--offset", Type: "integer", Required: false, Default: 0, Description: "Number of matched tasks to skip for pagination"},
			{Name: "full", Flag: "--full", Type: "boolean", Required: false, Default: false, Description: "Include detailMd without requesting notes"},
			{Name: "include-detail", Flag: "--include-detail", Type: "boolean", Required: false, Default: false, Description: "Include detailMd and notes on each task (disables compact mode)"},
		},
		Examples: []string{
			"wlp task list --bucket ready --unblocked",
			"wlp task list --codes T-024,T-028 --include-detail",
			"wlp task list --priority P0,P1 --quadrant Q1 --limit 20 --offset 0 --json",
			"wlp task list --archived only",
		},
	},
	{
		Command:        "task.get",
		CLI:            "wlp task get <code1> [code2 ...]",
		Risk:           "read",
		Summary:        "Fetch task details, notes and available attachments for one task or an ordered batch",
		Endpoint:       "GET /api/tasks/:code, GET /api/tasks/batch?codes=... (2-30 codes), POST /api/tasks/batch (over 30 codes)",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "code", Positional: true, Type: "string", Required: true, Repeatable: true, Description: "Space- or comma-separated task codes, deduplicated case-insensitively. Batches return items and notFound."},
		},
		Examples: []string{
			"wlp task get T-001",
			"wlp task get T-001 T-002",
			"wlp task get T-001,T-002 --json",
		},
	},
	{
		Command:        "task.add",
		CLI:            "wlp task add",
		Risk:           "write",
		Summary:        "Create a new task (supports reading detailMd from stdin via --detail -)",
		Endpoint:       "POST /api/tasks",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "title", Flag: "--title", Type: "string", Required: true, Description: "Task title (1-300 chars)"},
			{Name: "project", Flag: "--project", Type: "string", Required: false, Description: "Project ID from 'wlp project list'"},
			{Name: "bucket", Flag: "--bucket", Type: "string", Required: false, Enum: Buckets, Default: "ready", Description: "Initial workflow bucket (watch = blocked)"},
			{Name: "type", Flag: "--type", Type: "string", Required: false, Enum: TaskTypes, Default: "feature", Description: "Task classification"},
			{Name: "priority", Flag: "--priority", Type: "string", Required: false, Enum: Priorities, Default: "P2", Description: "Importance level (P0/P1 = important)"},
			{Name: "urgency", Flag: "--urgency", Type: "string", Required: false, Enum: Urgencies, Default: "normal", Description: "Time sensitivity (urgent/soon = urgent)"},
			{Name: "epic", Flag: "--epic", Type: "string", Required: false, Description: "Epic grouping name"},
			{Name: "tags", Flag: "--tags", Type: "string[]", Required: false, Repeatable: true, Description: "Comma-separated tags (e.g. ios,auth)"},
			{Name: "depends", Flag: "--depends", Type: "string[]", Required: false, Repeatable: true, Description: "Comma-separated dependencies: task codes (T-001) or external blocker text"},
			{Name: "ref", Flag: "--ref", Type: "string", Required: false, Repeatable: true, Description: "External reference in label=url format (repeatable)"},
			{Name: "next", Flag: "--next", Type: "string", Required: false, Description: "Immediate concrete next action"},
			{Name: "detail", Flag: "--detail", Type: "string", Required: false, Description: "Markdown detail body; pass '-' to read from stdin"},
			{Name: "sort-order", Flag: "--sort-order", Type: "integer", Required: false, Description: "Manual sort order integer"},
		},
		Examples: []string{
			"wlp task add --title \"Fix login timeout\" --type bug --priority P1 --urgency urgent --tags auth,mobile",
			"wlp task add --title \"Ship v2 API\" --bucket watch --depends \"T-001,Waiting for product sign-off\" --ref \"PRD=https://example.com/prd\"",
			"cat spec.md | wlp task add --title \"Design sync engine\" --detail -",
		},
	},
	{
		Command:        "task.edit",
		CLI:            "wlp task edit <code>",
		Risk:           "write",
		Summary:        "Update selected fields, add or remove list items, or append a note",
		Endpoint:       taskPatchEndpoint,
		SupportsDryRun: true,
		Params: append([]ParamSpec{
			{Name: "code", Positional: true, Type: "string", Required: true, Description: "Task code to update (e.g. T-001)"},
			{Name: "title", Flag: "--title", Type: "string", Required: false, Description: "Updated task title"},
			{Name: "project", Flag: "--project", Type: "string", Required: false, Description: "Move task to another project ID"},
			{Name: "bucket", Flag: "--bucket", Type: "string", Required: false, Enum: Buckets, Description: "Updated workflow bucket"},
			{Name: "type", Flag: "--type", Type: "string", Required: false, Enum: TaskTypes, Description: "Updated task type"},
			{Name: "priority", Flag: "--priority", Type: "string", Required: false, Enum: Priorities, Description: "Updated importance priority"},
			{Name: "urgency", Flag: "--urgency", Type: "string", Required: false, Enum: Urgencies, Description: "Updated time urgency"},
			{Name: "epic", Flag: "--epic", Type: "string", Required: false, Description: "Updated epic name (pass \"\" to clear)"},
			{Name: "tags", Flag: "--tags", Type: "string[]", Required: false, Repeatable: true, Description: "Replace tags (CSV, \"\" clears). Incompatible with --add-tag and --rm-tag"},
			{Name: "depends", Flag: "--depends", Type: "string[]", Required: false, Repeatable: true, Description: "Replace dependencies (CSV, \"\" clears). Incompatible with --add-depends and --rm-depends"},
			{Name: "ref", Flag: "--ref", Type: "string", Required: false, Repeatable: true, Description: "Replace references (repeat label=url, \"\" clears). Incompatible with --add-ref and --rm-ref"},
			{Name: "next", Flag: "--next", Type: "string", Required: false, Description: "Updated nextAction"},
			{Name: "detail", Flag: "--detail", Type: "string", Required: false, Description: "Replace detailMd (pass '-' for stdin unless using --note -)"},
			{Name: "sort-order", Flag: "--sort-order", Type: "integer", Required: false, Description: "Updated sortOrder integer"},
		}, taskPatchParams...),
		Examples: []string{
			"wlp task edit T-001 --priority P0 --urgency urgent",
			"wlp task edit T-001 --add-tag cli,docs --rm-tag triage --note \"Scope confirmed\"",
			"wlp task edit T-001 --add-depends T-002 --rm-depends T-003 --add-ref PRD=https://example.com/spec --rm-ref Draft",
			"wlp task edit T-001 --note - < progress.txt",
			"wlp task edit T-001 --depends \"\" --bucket ready",
			"wlp task edit T-001 --detail - < updated.md",
			"wlp task edit T-001 --next \"Verify fix\" --expected-updated-at 2026-01-01T00:00:00.000Z",
		},
	},
	{
		Command:        "task.move",
		CLI:            "wlp task move <code>",
		Risk:           "write",
		Summary:        "Move a task, optionally updating lists and next action or appending a note in the same PATCH",
		Endpoint:       taskPatchEndpoint,
		SupportsDryRun: true,
		Params: append([]ParamSpec{
			{Name: "code", Positional: true, Type: "string", Required: true, Description: "Task code (e.g. T-001)"},
			{Name: "bucket", Flag: "--bucket", Type: "string", Required: true, Enum: Buckets, Description: "Target workflow bucket"},
			{Name: "next", Flag: "--next", Type: "string", Required: false, Description: "Updated nextAction"},
		}, taskPatchParams...),
		Examples: []string{
			"wlp task move T-001 --bucket in_progress --next \"Implement retry middleware\"",
			"wlp task move T-001 --bucket watch --add-depends T-002 --add-tag blocked",
			"wlp task move T-001 --bucket done --add-ref MR=https://example.com/mr/42 --rm-tag blocked --rm-depends T-002 --note \"Verified on staging\"",
		},
	},
	{
		Command:        "task.note",
		CLI:            "wlp task note <code> <content|->",
		Risk:           "write",
		Summary:        "Append a timestamped progress note to a task (preferred over rewriting detailMd)",
		Endpoint:       "POST /api/tasks/:code/notes",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "code", Positional: true, Type: "string", Required: true, Description: "Task code (e.g. T-001)"},
			{Name: "content", Positional: true, Type: "string", Required: true, Description: "Note content; pass '-' to read from stdin"},
		},
		Examples: []string{
			"wlp task note T-001 \"Confirmed root cause in auth middleware\"",
			"printf 'Repro steps verified\\n' | wlp task note T-001 -",
		},
	},
	{
		Command:        "task.attach",
		CLI:            "wlp task attach <code> <file>",
		Risk:           "write",
		Summary:        "Upload a task image with automatic compression and an optional note",
		Endpoint:       "POST /api/tasks/:code/attachments",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "code", Positional: true, Type: "string", Required: true, Description: "Task code (e.g. T-001)"},
			{Name: "file", Positional: true, Type: "string", Required: true, Description: "Local PNG, JPEG, WebP or GIF file up to 20 MiB"},
			{Name: "note", Flag: "--note", Type: "string", Description: "Append a note with the image in the same request (pass '-' for stdin)"},
			{Name: "filename", Flag: "--filename", Type: "string", Description: "Override the upload name before format conversion"},
			{Name: "original", Flag: "--original", Type: "boolean", Default: false, Description: "Preserve the original image bytes and dimensions"},
		},
		Examples: []string{
			"wlp task attach T-001 screenshot.png --note \"Reproduced on mobile\"",
			"wlp task attach T-001 capture.jpg --filename before.jpg --original --dry-run",
		},
	},
	{
		Command:        "task.archive",
		CLI:            "wlp task archive <code>",
		Risk:           "write",
		Summary:        "Archive a task (archiving an unfinished task marks it as cancelled; no permanent delete)",
		Endpoint:       "PATCH /api/tasks/:code",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "code", Positional: true, Type: "string", Required: true, Description: "Task code (e.g. T-001)"},
		},
		Examples: []string{
			"wlp task archive T-001",
			"wlp task archive T-001 --dry-run",
		},
	},
	{
		Command:        "task.restore",
		CLI:            "wlp task restore <code>",
		Risk:           "write",
		Summary:        "Restore a previously archived task back to active views",
		Endpoint:       "PATCH /api/tasks/:code",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "code", Positional: true, Type: "string", Required: true, Description: "Task code (e.g. T-001)"},
		},
		Examples: []string{
			"wlp task restore T-001",
		},
	},
	{
		Command:        "attachment.list",
		CLI:            "wlp attachment list <code>",
		Risk:           "read",
		Summary:        "List image attachments on a task",
		Endpoint:       "GET /api/tasks/:code/attachments",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "code", Positional: true, Type: "string", Required: true, Description: "Task code (e.g. T-001)"},
		},
		Examples: []string{"wlp attachment list T-001"},
	},
	{
		Command:        "attachment.download",
		CLI:            "wlp attachment download <id> [-o <path> | --out <path>]",
		Risk:           "read",
		Summary:        "Download an attachment to a local file",
		Endpoint:       "GET /api/attachments/:id",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "id", Positional: true, Type: "string", Required: true, Description: "Attachment ID from 'wlp attachment list <code>'"},
			{Name: "out", Flag: "--out", Type: "string", Description: "Output path (alias -o). Defaults to a new file in the current directory."},
		},
		Examples: []string{"wlp attachment download att_123", "wlp attachment download att_123 -o screenshot.webp"},
	},
	{
		Command:        "api",
		CLI:            "wlp api <METHOD> <PATH>",
		Risk:           "write",
		Summary:        "Raw REST API escape hatch (GET/POST/PATCH/PUT only; DELETE is disabled by guardrail)",
		Endpoint:       "<METHOD> <PATH>",
		SupportsDryRun: true,
		Params: []ParamSpec{
			{Name: "method", Positional: true, Type: "string", Required: true, Enum: APIMethods, Description: "HTTP method (DELETE is forbidden)"},
			{Name: "path", Positional: true, Type: "string", Required: true, Description: "API path starting with /api/ (e.g. /api/views)"},
			{Name: "params", Flag: "--params", Type: "string", Required: false, Repeatable: true, Description: "Query parameter as k=v (repeatable, supports comma-separated values like bucket=ready,in_progress and '&'-separated pairs)"},
			{Name: "data", Flag: "--data", Type: "string", Required: false, Description: "JSON request body; pass '-' to read from stdin"},
		},
		Examples: []string{
			"wlp api GET /api/views",
			"wlp api GET /api/tasks --params bucket=ready,in_progress --params compact=1",
			"wlp api POST /api/views --data '{\"name\":\"Urgent Bugs\",\"filters\":{\"type\":[\"bug\"]}}' --dry-run",
		},
	},
	{
		Command:        "schema",
		CLI:            "wlp schema [command]",
		Risk:           "read",
		Summary:        "Introspect available commands or inspect structured JSON schema for one command",
		SupportsDryRun: false,
		Params: []ParamSpec{
			{Name: "command", Positional: true, Type: "string", Required: false, Description: "Command key (e.g. task.add, task.list, digest)"},
		},
		Examples: []string{
			"wlp schema",
			"wlp schema task.add",
			"wlp schema task.list --json",
		},
	},
	{
		Command:        "version",
		CLI:            "wlp version",
		Risk:           "read",
		Summary:        "Display CLI version and build metadata",
		SupportsDryRun: false,
		Params:         []ParamSpec{},
		Examples: []string{
			"wlp version",
		},
	},
}

// List returns compact summaries for all introspectable commands.
func List() []CommandSummary {
	out := make([]CommandSummary, len(registry))
	for i, c := range registry {
		out[i] = CommandSummary{
			Command:        c.Command,
			CLI:            c.CLI,
			Risk:           c.Risk,
			SupportsDryRun: c.SupportsDryRun,
			Summary:        c.Summary,
		}
	}
	return out
}

// Lookup finds a CommandSchema by canonical key ("task.add"), space ("task add"), or hyphen ("task-add").
func Lookup(name string) (*CommandSchema, bool) {
	norm := normalizeKey(name)
	for i := range registry {
		if registry[i].Command == norm {
			copySpec := registry[i]
			return &copySpec, true
		}
	}
	return nil, false
}

// Names returns all canonical command keys.
func Names() []string {
	out := make([]string, len(registry))
	for i, c := range registry {
		out[i] = c.Command
	}
	return out
}

func normalizeKey(s string) string {
	s = strings.TrimSpace(strings.ToLower(s))
	s = strings.TrimPrefix(s, "wlp ")
	s = strings.ReplaceAll(s, " ", ".")
	s = strings.ReplaceAll(s, "-", ".")
	for strings.Contains(s, "..") {
		s = strings.ReplaceAll(s, "..", ".")
	}
	if strings.HasPrefix(s, "logins.") {
		s = "login." + strings.TrimPrefix(s, "logins.")
	}
	if strings.HasPrefix(s, "attachments.") {
		s = "attachment." + strings.TrimPrefix(s, "attachments.")
	}
	switch s {
	case "login.ls":
		return "login.list"
	case "login.use":
		return "login.default"
	case "login.rm":
		return "login.delete"
	}
	return s
}
