# Well-Laid Plans (`计划妥当`) Repository Guide

This document defines the architecture, design constraints, and verification gates for contributors and AI coding agents working in this repository.

## Repository Map

- `src/`: Dual-runtime backend (Hono + Drizzle ORM + SQLite).
  - `src/db/schema.ts`, `src/db/migrations/0000_init.sql`, `src/db/init.ts`: Shared SQLite schema, D1 migration SQL, and idempotent runtime schema initializer.
  - `src/core/types.ts`, `src/core/logic.ts`, `src/core/service.ts`, `src/core/auth.ts`: Zod contracts, pure domain rules, transactional service layer, and WebCrypto PBKDF2/Session/API-Key auth.
  - `src/app.ts`, `src/mcp.ts`: REST API routes and Streamable HTTP MCP (JSON-RPC 2.0) server.
  - `src/entry-cf.ts`: Cloudflare Workers + D1 + Static Assets entrypoint.
  - `src/entry-node.ts`: Node 22 / Docker (`@libsql/client`) entrypoint.
- `web/`: React 19 + TypeScript + Tailwind CSS v4 + shadcn/ui (Radix) + `lucide-react` frontend, built to `dist/web`.
  - `web/src/lib/theme.ts`, `web/src/index.css`: 4-theme semantic CSS variable system (`Pure Light`, `Parchment`, `Tokyo Night`, `One Dark Pro`) with zero-FOUC boot script.
  - `web/src/lib/i18n.ts`: Zero-dependency strongly typed `zh-CN` / `en` i18n (browser-language auto-detect + `localStorage` persistence).
  - `web/src/hooks/useWorkspace.ts`, `web/src/components/{matrix,detail,settings}/`: Workspace state/URL deep-link sync and modularized UI components.
- `cli/`: Zero-dependency Go agent-native CLI (`wlp`), built with `CGO_ENABLED=0`.
- `skills/well-laid-plans/SKILL.md`: User-facing companion Agent Skill for operating `wlp`.
- `scripts/`: Cross-platform CLI install scripts (`install.sh` for Linux/macOS, `install.ps1` for Windows PowerShell) with SHA-256 verification.
- `docs/`: Human deployment/operations manual (`docs/deployment.md`) and AI deployment/integration playbook (`docs/ai-guide.md`).
- `.github/workflows/`: GitHub Actions CI (`ci.yml`) and tag release pipeline (`release.yml` for 6-platform `wlp` archives + GHCR multi-arch Docker image).
- `tests/`: Automated backend, security, transaction, and MCP regression tests (`node:test`).
- `assets/logo.svg`, `assets/app-icon.svg`: Master vector brand logo (synced with `web/public/favicon.svg`) and PWA app icon source (exported to `web/public/{apple-touch-icon,icon-192,icon-512,icon-maskable-512}.png`).

## Architectural Invariants

1. **Strict Dual-Runtime Compatibility (Cloudflare Workers + Node 22)**
   - Every file under `src/` **except** `src/entry-node.ts` MUST rely exclusively on Web Standards APIs (`fetch`, `Request`, `Response`, `URL`, `crypto.subtle`, `crypto.getRandomValues`, `crypto.randomUUID`).
   - Do NOT import `node:*` modules, `@libsql/client`, `@hono/node-server`, or read `process.env` outside `src/entry-node.ts`. Pass runtime configuration via Hono environment/runtime resolver.
   - Keep PBKDF2 default iterations compatible with Cloudflare Workers Free Plan CPU budget (`50_000`, clamped to `<= 100_000`).

2. **Database & Data Integrity**
   - `src/db/schema.ts`, `src/db/migrations/0000_init.sql`, and `src/db/init.ts` MUST stay aligned whenever columns or tables change.
   - Multi-statement destructive writes (such as snapshot import) MUST validate references in memory first and execute atomically via `SqlExecutor.batch`.
   - Sequence allocation (`projects.next_seq`) MUST remain atomic (`UPDATE ... RETURNING`), and `projects.prefix` MUST stay unique (auto-disambiguated when omitted; `409 Conflict` on explicit collision).
   - Never expose permanent task/project deletion via MCP or `wlp` CLI; permanent deletion is reserved for human-confirmed actions in the Web UI, and unarchived tasks cannot be deleted.
   - Task mutations support opt-in optimistic concurrency (`expectedUpdatedAt` / `If-Match` + `ETag`), returning `409` (`CONFLICT_STALE_TASK`) with `currentTask` on stale writes.

3. **Security Boundaries**
   - Never reflect arbitrary `Origin` headers with `Access-Control-Allow-Credentials: true`; cross-origin access is opt-in via `WLP_ALLOWED_ORIGINS`. Cookie-authenticated mutations MUST enforce same-origin/allowlist `Origin` or `Sec-Fetch-Site` and `Content-Type: application/json` CSRF checks, and invalid non-empty `Authorization` headers MUST fail closed (`401`) without falling back to cookies.
   - Administrative and destructive endpoints (`/api/keys`, `/api/auth/password`, `/api/import`, `/api/export`, `DELETE /api/projects/:id`, `DELETE /api/tasks/:code`, `DELETE /api/tasks/:code/notes/:noteId`, `DELETE /api/views/:id`, `PATCH /api/settings`) MUST require a browser `session` (never `api_key` or `env_token`).
   - Validate all external reference URLs on both backend and frontend to permit only `http:`, `https:`, and `mailto:` protocols.

4. **Frontend UI, Themes & i18n Standard**
   - Follow Apple Web flat-minimal aesthetics across all 4 built-in themes (`Pure Light`, `Parchment`, `Tokyo Night`, `One Dark Pro`): restrained semantic accents, `1px` hairlines, no nested rounded card clutter. Always use semantic theme classes/variables (`bg-surface`, `text-fg`, `border-line`, `--wlp-*`) and NEVER hardcode light-only colors (`bg-white`, `*-neutral-*`, `#1D1D1F`, etc.) in components.
   - Keep all visible Web UI copy localized in `web/src/lib/i18n.ts` (`zh-CN` and `en` dictionaries stay strictly parity-checked by TypeScript); theme display names remain English in all locales.
   - **Zero emoji anywhere** in code, UI copy, seed data, CLI output, or documentation. Use `lucide-react` icons in Web UI.
   - **Zero layout or font-weight jitter**: never swap `font-weight` on hover/active states, never inject hover-only buttons that shift flex width, keep dialogs fixed-size with internal scrolling, and reserve fixed height for inline feedback lines.
   - All destructive UI actions (delete project, revoke API key, delete note, permanently delete archived task, replace-import) MUST go through the unified `ConfirmDialog` (`useConfirm`).

5. **API / MCP / CLI Contract Sync**
   - When adding or changing domain enums, task/project fields, or REST routes, keep these four surfaces aligned in the same change:
     1. `src/core/types.ts` & `src/app.ts`
     2. `src/mcp.ts`
     3. `cli/internal/schema/schema.go` & `cli/internal/commands/`
     4. `skills/well-laid-plans/SKILL.md`

## Verification Gates

Run the relevant checks before committing:

```bash
# TypeScript typecheck (backend + web)
pnpm typecheck

# Backend & MCP automated regression suite
pnpm test

# Production build (web + node server)
pnpm build

# Verify Cloudflare Workers bundle has zero Node leaks
pnpm exec wrangler deploy --dry-run --outdir /tmp/wlp-cf-check && rm -rf /tmp/wlp-cf-check

# Go CLI unit tests & static build
cd cli && CGO_ENABLED=0 go test -v ./... && make build
```
